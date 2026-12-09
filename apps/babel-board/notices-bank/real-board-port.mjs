// The real-board notices port for the bank (#14661). It is Board's pending queue/admission port
// only inside this isolated bank: it reads facts from a running persistent Board through Board's
// own read API, keeps delivery state in its own SQLite file, and never imports Board internals,
// reads Board's tables, calls watchers, or creates another broker.
//
// Fixed by construction, never by a request:
// - one channel, one destination and one transport principal;
// - explicit `labels.to` and `labels.kind` on the Board message;
// - no root-coordinator resolution.
//
// The delivery ID is derived from the Board message ID and the destination, so every attempt and
// every repeat of a pull names the same delivery. Each pull issues a new attempt with a fresh
// receipt; only its digest is stored. Confirm compares the verified principal, the delivery ID and
// the current attempt's receipt, re-reads the same Board message, and records the acceptance once.
import { randomBytes } from 'node:crypto'
import { NoticesV1Denied, NoticesV1Unavailable } from '../src/notices-v1/adapter.mjs'
import { deliveryIdOf, digestOf } from '../src/notices-v1/delivery-store.mjs'

const TEXT_MAX = 8192
const KINDS = new Set(['request', 'question', 'urgent', 'decision', 'result'])

const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve()
  const timer = setTimeout(done, ms)
  function done() {
    clearTimeout(timer)
    signal?.removeEventListener('abort', done)
    resolve()
  }
  signal?.addEventListener('abort', done, { once: true })
})

const receipt = () => randomBytes(32).toString('base64url')

/**
 * Builds the port over Board's read API. `readMessages()` answers the channel's messages and
 * `readMessage(id)` answers one persisted message. Both do read-only GETs against the live board.
 */
export function realBoardPort({ channel, destination, principal: transportPrincipal, kinds = KINDS, store, readMessages, readMessage, leaseMs = 60_000, pollMs = 100, now = () => Date.now() }) {
  if (typeof readMessages !== 'function' || typeof readMessage !== 'function') throw new TypeError('realBoardPort needs readMessages and readMessage')
  if (!store) throw new TypeError('realBoardPort needs its delivery store')
  const allowedKinds = new Set(kinds)
  let reads = 0
  let issued = 0
  let confirmed = 0
  let refusals = 0

  const authorized = (principal) => principal === transportPrincipal
  const matches = (message) =>
    message?.channel === channel &&
    message.deleted !== true &&
    message.labels?.to === destination &&
    allowedKinds.has(message.labels?.kind)

  const contentOf = (message) => {
    if (typeof message.text !== 'string' || Buffer.byteLength(message.text, 'utf8') > TEXT_MAX) return null
    return message.text
  }

  async function readPage() {
    try {
      const page = await readMessages()
      reads += 1
      if (!page || !Array.isArray(page.messages)) throw new NoticesV1Unavailable('the board answered no message page')
      return page.messages
    } catch (error) {
      if (error instanceof NoticesV1Unavailable) throw error
      throw new NoticesV1Unavailable(`the board read failed (${error?.code ?? error?.name ?? 'error'})`)
    }
  }

  async function pull({ principal, limit, waitMs, receivedAt, signal } = {}) {
    if (!authorized(principal)) {
      refusals += 1
      throw new NoticesV1Denied()
    }
    const deadline = Math.max(receivedAt ?? now(), now()) + Math.max(0, waitMs ?? 0)
    const items = []
    for (;;) {
      const messages = (await readPage()).filter(matches)
      for (const message of messages) {
        if (items.length >= limit) break
        const content = contentOf(message)
        if (content === null) continue
        const deliveryId = deliveryIdOf(message.id, destination)
        const contentDigest = digestOf(content)
        const assigned = store.assign({ deliveryId, messageId: message.id, destination, principal: transportPrincipal, contentDigest })
        // A body that changed under the same Board ID is a conflict: it never receives another
        // attempt, so the consumer cannot accept a different body under the same delivery ID.
        if (assigned.conflict) continue
        const row = assigned.row
        if (row.confirmed_at !== null) continue
        const value = receipt()
        const attempt = store.issue({ deliveryId, receiptDigest: digestOf(value), ttlMs: leaseMs })
        issued += 1
        items.push({
          delivery_id: deliveryId,
          destination,
          content,
          receipt: value,
          deliver_within_ms: Math.max(0, attempt.expiresAt - now()),
        })
        if (items.length >= limit) break
      }
      if (items.length > 0 || now() >= deadline || signal?.aborted) return { items }
      await sleep(Math.min(pollMs, Math.max(1, deadline - now())), signal)
    }
  }

  async function confirm({ principal, deliveryId, receipt: value } = {}) {
    if (!authorized(principal)) {
      refusals += 1
      throw new NoticesV1Denied()
    }
    const row = store.row(deliveryId)
    if (!row || row.principal !== principal) return { delivery_id: deliveryId, status: 'not_current' }
    const current = store.receipt(deliveryId)
    if (row.confirmed_at !== null) {
      const verdict = store.confirm({ deliveryId, principal, receiptDigest: digestOf(value) })
      if (verdict.status === 'confirmed') confirmed += 1
      return { delivery_id: deliveryId, status: verdict.status }
    }
    // An attempt that is not current or has expired cannot be accepted, and neither can one whose
    // Board message no longer matches the assigned body. The read is Board's API, never a table.
    if (!current || current.state !== 'attempted' || current.current_attempt === null) return { delivery_id: deliveryId, status: 'not_current' }
    if (Date.parse(current.current_attempt_expires_at) < now()) return { delivery_id: deliveryId, status: 'not_current' }
    let message
    try {
      message = await readMessage(row.message_id)
    } catch (error) {
      throw new NoticesV1Unavailable(`the board read failed (${error?.code ?? error?.name ?? 'error'})`)
    }
    const content = message && matches(message) ? contentOf(message) : null
    if (content === null || digestOf(content) !== row.content_digest) return { delivery_id: deliveryId, status: 'not_current' }
    const verdict = store.confirm({ deliveryId, principal, receiptDigest: digestOf(value) })
    if (verdict.status === 'confirmed') confirmed += 1
    return { delivery_id: deliveryId, status: verdict.status }
  }

  return {
    pull,
    confirm,
    stats: () => ({ reads, issued, confirmed, refusals }),
  }
}
