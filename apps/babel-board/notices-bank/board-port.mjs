// Bench-only stand-in for the Board notices port (#14538). It is neither Board nor a queue: it
// holds the few synthetic assignments, deliveries and receipts the bank needs to measure the HTTP
// boundary and its limits. Nothing under src/ imports this file, and no route of the product
// server changes because of it.
//
// The port Board must implement later (pending):
//
//   pull({ principal, limit, waitMs, receivedAt, signal })
//     -> { items: [{ delivery_id, destination, content, receipt, deliver_within_ms }] }
//     Only entries Board already assigned to this principal and to an authorized destination, in
//     delivery order; empty is success. The port owns any waiting; `receivedAt` is the server clock
//     when the pull arrived, and `deliver_within_ms` is the budget left after the server margin.
//     The receipt is bound to the principal and this attempt; the boundary never persists it.
//
//   confirm({ principal, deliveryId, receipt })
//     -> { delivery_id, status: 'confirmed' | 'not_current' }
//     `confirmed` only for a durable acceptance of this principal, delivery and current attempt;
//     repeating an already-confirmed receipt for the same delivery and principal is confirmed
//     again. Consumed, expired and replaced receipts are Board's distinction and stay inside it.
//
//   failures: throw NoticesV1Denied when the principal may not use this capability, and
//   NoticesV1Unavailable when no answer is possible. Neither is an empty page or a verdict.

import { NoticesV1Denied, NoticesV1Unavailable } from '../src/notices-v1/adapter.mjs'

export function syntheticBoard({ assignments = {}, deliveries = [], variant = 'ok', now = () => Date.now() } = {}) {
  const attempts = new Map()
  const confirmed = new Map()
  const stats = { pull: 0, confirm: 0, delivered: [], confirmed: [] }
  let issued = 0
  const clock = () => now()

  const assigned = (principal, destination) => (assignments[principal] ?? []).includes(destination)
  const expired = (delivery) => typeof delivery.expiresAt === 'number' && clock() > delivery.expiresAt

  function page(principal, limit) {
    const items = []
    for (const delivery of deliveries) {
      if (items.length >= limit && variant !== 'too_many_items') break
      if (!assigned(principal, delivery.destination)) continue
      if (delivery.onlyFor !== undefined && delivery.onlyFor !== principal) continue
      if (confirmed.has(delivery.delivery_id)) continue
      if (expired(delivery)) continue
      const receipt = `r-${delivery.delivery_id}-${++issued}`
      attempts.set(delivery.delivery_id, { receipt, principal, attempt: issued })
      items.push({
        delivery_id: delivery.delivery_id,
        destination: delivery.destination,
        content: delivery.content,
        receipt,
        deliver_within_ms: Math.max(0, delivery.expiresAt - clock()),
      })
    }
    stats.delivered.push(...items.map((item) => item.delivery_id))
    if (items.length === 0) return []
    if (variant === 'content_over_limit') items[0] = { ...items[0], content: 'x'.repeat(8193) }
    if (variant === 'too_many_items') {
      while (items.length < limit + 1) {
        const extra = items[0]
        items.push({ ...extra, delivery_id: `${extra.delivery_id}-extra-${items.length}` })
      }
    }
    return items
  }

  return {
    stats,
    async pull({ principal, limit, waitMs, signal } = {}) {
      stats.pull += 1
      if (signal?.aborted) return { items: [] }
      if (variant === 'denied') throw new NoticesV1Denied()
      if (variant === 'unavailable') throw new NoticesV1Unavailable()
      // A long poll waits inside Board; the bench answers what is already visible at this instant.
      void waitMs
      return { items: page(principal, limit) }
    },
    async confirm({ principal, deliveryId, receipt } = {}) {
      stats.confirm += 1
      if (variant === 'denied') throw new NoticesV1Denied()
      if (variant === 'unavailable') throw new NoticesV1Unavailable()
      if (variant === 'wrong_confirm_id') return { delivery_id: `${deliveryId}-other`, status: 'confirmed' }
      if (variant === 'unknown_confirm_status') return { delivery_id: deliveryId, status: 'maybe' }
      if (confirmed.get(deliveryId) === receipt) return { delivery_id: deliveryId, status: 'confirmed' }
      const delivery = deliveries.find((one) => one.delivery_id === deliveryId)
      const attempt = attempts.get(deliveryId)
      if (!delivery || !attempt) return { delivery_id: deliveryId, status: 'not_current' }
      if (attempt.principal !== principal || attempt.receipt !== receipt) return { delivery_id: deliveryId, status: 'not_current' }
      if (!assigned(principal, delivery.destination)) return { delivery_id: deliveryId, status: 'not_current' }
      if (expired(delivery)) return { delivery_id: deliveryId, status: 'not_current' }
      confirmed.set(deliveryId, receipt)
      stats.confirmed.push(deliveryId)
      return { delivery_id: deliveryId, status: 'confirmed' }
    },
  }
}
