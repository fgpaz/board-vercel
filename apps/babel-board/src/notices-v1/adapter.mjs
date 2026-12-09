// The notices v1 HTTP boundary (#14538, open front #14661): two POST operations that hand an
// already-authorized batch to the transport and settle what the consumer accepted. It is not
// mounted by src/server.mjs yet, and it never talks to Board's queue itself: it receives an
// injected authenticator and a Board port, and refuses to mount when either is missing.
//
// What this boundary owns: the exact request shape and its limits, the verified principal's
// identity (never a header), the serialized page cap, and no storage of content or receipts.
// What Board owns and this file does not: the queue and admission, lease and receipt lifecycle,
// order and retries, which destinations the principal may serve, duplicate and expiry policy.

import {
  NOTICES_V1_CONFIRM,
  NOTICES_V1_ERRORS,
  NOTICES_V1_LIMITS as LIMITS,
  NOTICES_V1_MOUNT,
  NOTICES_V1_PULL,
  noticesV1Descriptor,
} from './descriptor.mjs'

/** The boundary refuses to exist without its two dependencies: there is no half-open mount. */
export class NoticesV1Closed extends Error {
  constructor(message) {
    super(message)
    this.name = 'NoticesV1Closed'
    this.code = 'notices_v1_closed'
  }
}

/** A port's refusal of the verified principal: answered as 403, never as an empty success. */
export class NoticesV1Denied extends Error {
  constructor(message = 'the principal has no notices capability') {
    super(message)
    this.name = 'NoticesV1Denied'
    this.code = 'not_authorized'
  }
}

/** A port that cannot answer at all: answered as 503, never as an empty page or a verdict. */
export class NoticesV1Unavailable extends Error {
  constructor(message = 'the board port cannot answer') {
    super(message)
    this.name = 'NoticesV1Unavailable'
    this.code = 'board_unavailable'
  }
}

const utf8Bytes = (text) => Buffer.byteLength(text, 'utf8')
const wellFormed = (text) => typeof text.isWellFormed === 'function' ? text.isWellFormed() : !/[\uD800-\uDFFF]/.test(text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))

/** An opaque token: non-empty, well-formed, within its byte bound, without a NUL. */
function opaque(value, maxBytes) {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0') && wellFormed(value) && utf8Bytes(value) <= maxBytes
}

/** The request bodies have one exact shape: a selector of another actor or destination is invalid. */
function exact(value, keys) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const present = Object.keys(value)
  return present.length === keys.length && keys.every((key) => Object.hasOwn(value, key)) ? value : null
}

const within = (value, { min, max }) => Number.isInteger(value) && value >= min && (max === undefined || value <= max)

const PULL_KEYS = Object.freeze(['wait_ms', 'limit'])
const CONFIRM_KEYS = Object.freeze(['delivery_id', 'receipt'])

function pullInput(body) {
  const value = exact(body, PULL_KEYS)
  if (!value || !within(value.wait_ms, LIMITS.wait_ms) || !within(value.limit, LIMITS.limit)) return null
  return { waitMs: value.wait_ms, limit: value.limit }
}

function confirmInput(body) {
  const value = exact(body, CONFIRM_KEYS)
  if (!value || !opaque(value.delivery_id, LIMITS.delivery_id_bytes) || !opaque(value.receipt, LIMITS.receipt_bytes)) return null
  return { deliveryId: value.delivery_id, receipt: value.receipt }
}

const ITEM_KEYS = Object.freeze(['delivery_id', 'destination', 'content', 'receipt', 'deliver_within_ms'])

/** One item the port answered, validated: a malformed item closes the whole page. */
function itemOf(raw) {
  const item = exact(raw, ITEM_KEYS)
  if (!item) return null
  if (!opaque(item.delivery_id, LIMITS.delivery_id_bytes)) return null
  if (!opaque(item.destination, LIMITS.destination_bytes)) return null
  if (typeof item.content !== 'string' || !wellFormed(item.content) || utf8Bytes(item.content) > LIMITS.content_bytes) return null
  if (!opaque(item.receipt, LIMITS.receipt_bytes)) return null
  if (!within(item.deliver_within_ms, LIMITS.deliver_within_ms)) return null
  return {
    delivery_id: item.delivery_id,
    destination: item.destination,
    content: item.content,
    receipt: item.receipt,
    deliver_within_ms: item.deliver_within_ms,
  }
}

/** The port's page, validated: its own shape, at most `limit` items, no repeated delivery. */
function pageOf(answer, limit) {
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) return null
  if (Object.keys(answer).length !== 1 || !Array.isArray(answer.items)) return null
  if (answer.items.length > limit) return null
  const items = []
  const seen = new Set()
  for (const raw of answer.items) {
    const item = itemOf(raw)
    if (!item || seen.has(item.delivery_id)) return null
    seen.add(item.delivery_id)
    items.push(item)
  }
  return items
}

/** Keeps delivery order and drops from the tail until the serialized page fits: never a truncation. */
function fitPage(items) {
  const page = [...items]
  while (page.length > 0 && utf8Bytes(`${JSON.stringify({ items: page })}\n`) > LIMITS.page_bytes) page.pop()
  return page
}

const json = (status, body, headers = {}) => new Response(`${JSON.stringify(body)}\n`, {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
})

const fail = (code, headers = {}) => {
  const error = NOTICES_V1_ERRORS[code]
  return json(error.status, { error: { code, message: error.message } }, headers)
}

/** The wrapper's mount convention: the origin path, or the same path under the one mount. */
function mountRelative(pathname) {
  if (pathname === NOTICES_V1_MOUNT) return '/'
  return pathname.startsWith(`${NOTICES_V1_MOUNT}/`) ? pathname.slice(NOTICES_V1_MOUNT.length) : pathname
}

/** Reads the body up to the declared cap; a larger body is refused before any parsing. */
async function readText(request) {
  const reader = request.body?.getReader()
  if (!reader) return { text: '' }
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > LIMITS.request_bytes) {
      await reader.cancel().catch(() => {})
      return { tooLarge: true }
    }
    chunks.push(value)
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) }
  } catch {
    return { invalidEncoding: true }
  }
}

/** A parsed body, or the refusal the route answers: never a partially read body. */
async function bodyOf(request) {
  const read = await readText(request)
  if (read.tooLarge) return { refusal: 'body_too_large' }
  if (read.invalidEncoding) return { refusal: 'invalid_request' }
  try {
    return { value: JSON.parse(read.text) }
  } catch {
    return { refusal: 'invalid_request' }
  }
}

/**
 * Builds the boundary over a verified-identity authenticator and a Board notices port.
 * Both are required: without either, this throws and no route exists.
 *
 * `authenticate({ headers })` resolves the transport identity the server itself verified (the
 * Access verifier in production, a synthetic table in the bank) to `{ principal }` or null. It is
 * the only source of who is calling: no header, body or query is read as an actor.
 *
 * `board.pull({ principal, limit, waitMs, receivedAt, signal })` answers
 * `{ items: [{ delivery_id, destination, content, receipt, deliver_within_ms }] }` with what Board
 * already assigned to that principal and an authorized destination, in delivery order. Empties are
 * success; the port owns any waiting and the budget (`receivedAt` is the server clock when the pull
 * arrived). `board.confirm({ principal, deliveryId, receipt })` answers
 * `{ delivery_id, status: 'confirmed' | 'not_current' }` and owns durability: a repeat of an
 * already-confirmed receipt for the same delivery and principal is `confirmed`. Both throw
 * `NoticesV1Denied` or `NoticesV1Unavailable` to refuse the principal or to say they cannot answer.
 */
export function createNoticesV1({ authenticate, board } = {}) {
  if (typeof authenticate !== 'function')
    throw new NoticesV1Closed('authenticate is required: the boundary never reads an identity from headers')
  if (!board || typeof board.pull !== 'function' || typeof board.confirm !== 'function')
    throw new NoticesV1Closed('board must implement pull and confirm: no route is mounted without the port')
  const descriptor = noticesV1Descriptor()

  const portFailure = (error) => {
    if (error instanceof NoticesV1Denied) return fail('not_authorized')
    if (error instanceof NoticesV1Unavailable) return fail('board_unavailable')
    process.stderr.write(`[board] notices v1: a dependency failed (${error?.code ?? error?.name ?? 'error'})\n`)
    return fail('internal_error')
  }

  const identityOf = async (request) => {
    let found
    try {
      found = await authenticate({ headers: request.headers })
    } catch (error) {
      throw new NoticesV1Unavailable(`authenticator failed (${error?.code ?? error?.name ?? 'error'})`)
    }
    if (!found) return null
    if (typeof found.principal !== 'string' || !opaque(found.principal, 180))
      throw new NoticesV1Unavailable('authenticate returned no usable principal')
    // Only the principal crosses into the port: an authenticator's extra fields are not authority.
    return { principal: found.principal }
  }

  async function pull(request, identity, receivedAt) {
    const body = await bodyOf(request)
    if (body.refusal) return fail(body.refusal)
    const input = pullInput(body.value)
    if (!input) return fail('invalid_request')
    let answer
    try {
      answer = await board.pull({ principal: identity.principal, limit: input.limit, waitMs: input.waitMs, receivedAt, signal: request.signal })
    } catch (error) {
      return portFailure(error)
    }
    const items = pageOf(answer, input.limit)
    if (!items) return fail('board_malformed')
    return json(200, { items: fitPage(items) })
  }

  async function confirm(request, identity) {
    const body = await bodyOf(request)
    if (body.refusal) return fail(body.refusal)
    const input = confirmInput(body.value)
    if (!input) return fail('invalid_request')
    let answer
    try {
      answer = await board.confirm({ principal: identity.principal, deliveryId: input.deliveryId, receipt: input.receipt })
    } catch (error) {
      return portFailure(error)
    }
    if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) return fail('board_malformed')
    const keys = Object.keys(answer)
    if (keys.length !== 2 || !Object.hasOwn(answer, 'delivery_id') || !Object.hasOwn(answer, 'status')) return fail('board_malformed')
    // Another ID, an unknown status or a malformed verdict never counts as success.
    if (answer.delivery_id !== input.deliveryId) return fail('board_malformed')
    if (answer.status !== 'confirmed' && answer.status !== 'not_current') return fail('board_malformed')
    return json(200, { delivery_id: input.deliveryId, status: answer.status })
  }

  /** A Request in, a Response for these two paths or null so the caller's mount answers. */
  async function handle(request) {
    const receivedAt = Date.now()
    const path = mountRelative(new URL(request.url).pathname)
    const operation = path === NOTICES_V1_PULL ? 'pull' : path === NOTICES_V1_CONFIRM ? 'confirm' : null
    if (!operation) return null
    if (request.method !== 'POST') return fail('method_not_allowed', { allow: 'POST' })
    let identity
    try {
      identity = await identityOf(request)
    } catch (error) {
      return portFailure(error)
    }
    if (!identity) return fail('unauthorized')
    return operation === 'pull' ? pull(request, identity, receivedAt) : confirm(request, identity)
  }

  return Object.freeze({ descriptor, handle })
}
