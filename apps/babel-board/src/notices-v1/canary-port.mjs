// Durable notices v1 port for one canary message (#14661). It is a Board port in the shape the
// existing adapter already requires (`pull` and `confirm`), fixed by construction: one exact Board
// message ID, one explicit canary channel, one exact destination, one verified principal, one
// injected `readMessage(id)`. There is no page scan, no channel subscription, no watcher, no
// fallback and no second message: a pull reads that one message again by ID and a confirm does the
// same before it accepts the receipt.
//
// The message must carry the agreed canary marker and exactly the labels this port was composed
// with; anything else is refused, never delivered and never confirmed:
//   message.id            === messageId            (a positive integer, Board's own ID)
//   message.channel       === channel              (the canary channel, set by configuration)
//   message.deleted       !== true
//   message.labels.to     === destination          (explicit, no root-coordinator resolution)
//   message.labels.kind   === 'note'               (exactly this kind)
//   message.labels.canary === 'notices-v1'         (the explicit marker, see CANARY_MARKER)
//
// Delivery state comes from the Board-owned store in ./delivery-store.mjs: the delivery ID is
// derived from the message ID and destination, only the content digest and the receipt digest are
// kept, and a confirmation is durable and idempotent for the same delivery, principal and receipt.
// No body, receipt value, actor or channel is stored here.
import { randomBytes } from 'node:crypto'
import { NoticesV1Denied, NoticesV1Unavailable } from './adapter.mjs'
import { deliveryIdOf, digestOf } from './delivery-store.mjs'

/** The only kind a canary notice may carry. */
export const CANARY_KIND = 'note'

/**
 * The explicit canary marker: one label, exact key and value, on the canary message. It is fixed
 * here, not overridable per request or per composition, so a message that lacks it is never
 * treated as a canary notice. Fields: `labels.canary = "notices-v1"`.
 */
export const CANARY_MARKER = Object.freeze({ key: 'canary', value: 'notices-v1' })

const TEXT_MAX = 8192
const RECEIPT_MAX = 1024

const utf8Bytes = (text) => Buffer.byteLength(text, 'utf8')
const receipt = () => randomBytes(32).toString('base64url')

const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0
const nonEmpty = (value) => typeof value === 'string' && value.length > 0 && !value.includes('\0')

/**
 * The single Board message this port may ever deliver, or null when it is not exactly the canary
 * message: wrong ID, channel, deletion, `to`, kind or marker, or a body outside the content bound.
 */
// Board 0.89 returns a thread even when the configured ID is a reply.
// Keep the handle private, discard all siblings and never fall back to the root.
export function fixedCanaryRead(board, { messageId, channel, destination }) {
  const id = String(messageId)
  return async signal => {
    signal.throwIfAborted()
    let abort
    const deadline = new Promise((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    try {
      const { message, replies } = await Promise.race([board.thread(id), deadline])
      signal.throwIfAborted()
      const selected = message.id === id ? message : replies.find(reply => reply.id === id)
      if (!selected || selected.deleted !== false) return null
      const valid = canaryMessage({ ...selected, id: messageId }, { messageId, channel, destination })
      if (!valid) return null
      return { id: messageId, channel, deleted: false, text: valid.content,
        labels: { to: destination, kind: CANARY_KIND, [CANARY_MARKER.key]: CANARY_MARKER.value } }
    } catch (error) {
      if (error?.status === 404) return null
      throw error
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
}

function canaryMessage(message, { messageId, channel, destination }) {
  if (message === null || typeof message !== 'object' || Array.isArray(message)) return null
  if (message.id !== messageId) return null
  if (message.channel !== channel) return null
  if (message.deleted === true) return null
  if (message.labels?.to !== destination) return null
  if (message.labels?.kind !== CANARY_KIND) return null
  if (message.labels?.[CANARY_MARKER.key] !== CANARY_MARKER.value) return null
  if (typeof message.text !== 'string' || utf8Bytes(message.text) > TEXT_MAX) return null
  return { content: message.text }
}

/**
 * Builds the durable canary port over the Board-owned delivery store and one injected read.
 *
 * `readMessage(id)` resolves that one Board message (the persisted `MessageView`) or null, and
 * throws when Board cannot answer. It is the only read this port performs: no list, no cursor, no
 * subscription, no fallback to another ID or channel. The caller composes it as the `board` of
 * `createNoticesV1({ authenticate, board })`; the wrapper is not modified here.
 *
 * `pull({ principal, limit, waitMs, receivedAt, signal })` answers `{ items }` with at most one
 * item, the canary delivery, when the message validates and is not yet confirmed. There is nothing
 * to wait for and no other source to scan, so it answers at once; `waitMs` is accepted for the
 * adapter's shape only. An invalid or deleted message yields an empty page.
 *
 * `confirm({ principal, deliveryId, receipt })` revalidates the same message before it records the
 * first acceptance, refuses a foreign delivery ID, a missing or expired attempt, a receipt that is
 * not the current one, and a body that no longer matches its digest. A repeat of the already
 * recorded ACK for the same delivery and principal answers `confirmed` from durable state,
 * without a new read. Both methods throw `NoticesV1Denied` for another principal and
 * `NoticesV1Unavailable` when Board cannot be read.
 */
export function createCanaryNoticePort({
  messageId,
  channel,
  destination,
  principal: canaryPrincipal,
  store,
  readMessage,
  leaseMs = 60_000,
  now = () => Date.now(),
} = {}) {
  if (!positiveInteger(messageId)) throw new TypeError('messageId is required: one exact positive Board message ID')
  if (!nonEmpty(channel)) throw new TypeError('channel is required: one explicit canary channel')
  if (!nonEmpty(destination)) throw new TypeError('destination is required: one exact destination')
  if (!nonEmpty(canaryPrincipal)) throw new TypeError('principal is required: one fixed verified principal')
  if (!store || typeof store.assign !== 'function' || typeof store.issue !== 'function' || typeof store.confirm !== 'function' || typeof store.row !== 'function') throw new TypeError('store is required: the Board-owned delivery store')
  if (typeof readMessage !== 'function') throw new TypeError('readMessage is required: the only read of the canary message')
  if (!positiveInteger(leaseMs)) throw new TypeError('leaseMs must be a positive integer')
  if (typeof now !== 'function') throw new TypeError('now must be a function')

  const fixed = { messageId, channel, destination }
  const deliveryId = deliveryIdOf(messageId, destination)
  const stats = { reads: 0, issued: 0, confirmed: 0, refusals: 0, invalid: 0 }

  const authorized = (principal) => principal === canaryPrincipal

  async function read() {
    let message
    try {
      stats.reads += 1
      message = await readMessage(messageId)
    } catch (error) {
      throw new NoticesV1Unavailable(`the board read failed (${error?.code ?? error?.name ?? 'error'})`)
    }
    return canaryMessage(message, fixed)
  }

  const denies = () => {
    stats.refusals += 1
    throw new NoticesV1Denied()
  }

  const invalid = () => {
    stats.invalid += 1
    return { delivery_id: deliveryId, status: 'not_current' }
  }

  async function pull({ principal, limit, waitMs, receivedAt, signal } = {}) {
    if (!authorized(principal)) denies()
    void limit
    void waitMs
    void receivedAt
    void signal
    const found = store.row(deliveryId)
    if (found) {
      // This port is the only writer of this delivery ID; a row that disagrees is not ours.
      if (found.principal !== canaryPrincipal || String(found.message_id) !== String(messageId) || found.destination !== destination) {
        stats.invalid += 1
        return { items: [] }
      }
      if (found.confirmed_at !== null) return { items: [] }
    }
    const message = await read()
    if (!message) {
      stats.invalid += 1
      return { items: [] }
    }
    const contentDigest = digestOf(message.content)
    const assigned = store.assign({
      deliveryId,
      messageId: String(messageId),
      destination,
      principal: canaryPrincipal,
      contentDigest,
    })
    // A body that changed under the same Board ID is a conflict: it never receives an attempt.
    if (assigned.conflict) {
      stats.invalid += 1
      return { items: [] }
    }
    if (assigned.row.confirmed_at !== null) return { items: [] }
    const value = receipt()
    const attempt = store.issue({ deliveryId, receiptDigest: digestOf(value), ttlMs: leaseMs })
    stats.issued += 1
    return {
      items: [{
        delivery_id: deliveryId,
        destination,
        content: message.content,
        receipt: value,
        deliver_within_ms: Math.max(0, attempt.expiresAt - now()),
      }],
    }
  }

  async function confirm({ principal, deliveryId: askedDeliveryId, receipt: value } = {}) {
    if (!authorized(principal)) denies()
    if (askedDeliveryId !== deliveryId) return invalid()
    if (!nonEmpty(value) || utf8Bytes(value) > RECEIPT_MAX) return invalid()
    const row = store.row(deliveryId)
    if (!row || row.principal !== canaryPrincipal) return invalid()
    if (String(row.message_id) !== String(messageId) || row.destination !== destination) return invalid()

    if (row.confirmed_at !== null) {
      // Durable ACK: a repeat for this delivery and principal is confirmed from what was recorded.
      const verdict = store.confirm({ deliveryId, principal: canaryPrincipal, receiptDigest: digestOf(value) })
      if (verdict.status === 'confirmed') stats.confirmed += 1
      return { delivery_id: deliveryId, status: verdict.status }
    }

    const current = store.receipt(deliveryId)
    if (current.state !== 'attempted' || current.current_attempt === null) return invalid()
    if (Date.parse(current.current_attempt_expires_at) < now()) return invalid()

    // Before accepting, revalidate the very same message, including the canary marker, and that
    // the body is still the one this delivery was assigned.
    const message = await read()
    if (!message || digestOf(message.content) !== row.content_digest) return invalid()
    const verdict = store.confirm({ deliveryId, principal: canaryPrincipal, receiptDigest: digestOf(value) })
    if (verdict.status === 'confirmed') stats.confirmed += 1
    return { delivery_id: deliveryId, status: verdict.status }
  }

  return {
    pull,
    confirm,
    stats: () => ({ ...stats }),
    deliveryId,
  }
}
