import { BOARD_SESSION, type BoardEvent } from '../contract/events.ts'
import type { BoardSession } from './a2.ts'

/** A bounded raw log slice, not a review decision or an authorization proof. */
export type ReviewHistory =
  | { kind: 'complete'; through: number; events: BoardEvent[] }
  | { kind: 'readback_incomplete' }

/** Fold only effective native assignments; a duplicate creation or orphan assignment is incomplete. */
export function foldReviewAssignment(events: readonly BoardEvent[], front: number): { actor: string | null; stamp: number } | null {
  let actor: string | null = null
  let stamp = 0
  for (const event of events) {
    if (event.type === 'task.created' && event.payload.id === front) {
      if (stamp) return null
      actor = event.payload.for
      stamp = event.index
    } else if (event.type === 'task.assigned' && event.payload.id === front) {
      if (!stamp) return null
      if (actor !== event.payload.for) { actor = event.payload.for; stamp = event.index }
    }
  }
  return stamp ? { actor, stamp } : null
}

type TransferStep = { type: 'transfer'; at: string; from: string; fromStamp: string; to: string; toStamp: string }

/** Fold an opening's ordered assignment transitions; an unproved assignment or terminal fact retains. */
export function foldReviewChain(events: readonly BoardEvent[], front: number, ask: number) {
  const opening = events.find(e => e.index === ask)
  if (!opening || opening.type !== 'message.posted' || opening.payload.review?.kind !== 'open') return null
  const w = opening.payload.review
  const initial = foldReviewAssignment(events.filter(e => e.index < ask), front)
  if (!initial || initial.actor !== w.requester || initial.stamp !== w.assignment || w.front !== front) return null
  let actor = w.requester, stamp = w.assignment, replyStamp: number | null = null
  const transfers: TransferStep[] = []
  for (const event of events) {
    if (event.index <= ask) continue
    if (event.type === 'task.assigned' && event.payload.id === front) {
      const single = event.payload.reviewTransfer, many = event.payload.reviewTransfers
      if ((single !== undefined) === (many !== undefined)) return null
      const list = many === undefined ? [single!] : many
      if (!Array.isArray(list) || list.length < 1 || list.length > 64 || list.some((entry, i) =>
          !entry || !Number.isSafeInteger(entry.ask) || entry.ask < 1 || entry.askRevision !== entry.ask ||
          !Number.isSafeInteger(entry.fromStamp) || entry.fromStamp < 1 || entry.owner !== w.owner ||
          entry.from !== actor || entry.fromStamp !== stamp || !entry.to || entry.to === actor ||
          entry.to !== event.payload.for || (i > 0 && list[i - 1]!.ask >= entry.ask))) return null
      const matches = list.filter(entry => entry.ask === ask)
      if (matches.length !== 1) return null
      const t = matches[0]!
      if (t.to === w.producer || event.payload.by.principal !== w.owner ||
          event.payload.by.actor !== actor || event.payload.thread !== opening.payload.thread) return null
      transfers.push({ type: 'transfer', at: String(event.index), from: actor, fromStamp: String(stamp), to: t.to, toStamp: String(event.index) })
      actor = t.to
      stamp = event.index
    } else if (event.type === 'message.posted') {
      const r = event.payload.review
      if (!r || r.kind === 'open' || r.ask !== ask) continue
      if (r.kind !== 'reply' || replyStamp !== null || r.front !== front || r.askRevision !== ask ||
          r.owner !== w.owner || r.requester !== w.requester || r.producer !== w.producer || r.assignment !== stamp) return null
      replyStamp = stamp
    }
  }
  return { actor, stamp, replyStamp, transfers }
}

/**
 * Scan one pinned frontier in bounded pages, keeping only facts relevant to this front.
 * The evidence cap is independent of the number of unrelated positions traversed.
 */
export async function readReviewHistoryPaged(
  session: BoardSession,
  front: number,
  through: number,
  options: { pageSize: number; maxRelevant: number; signal?: AbortSignal },
): Promise<ReviewHistory> {
  const { pageSize, maxRelevant, signal } = options
  if (session.id !== BOARD_SESSION || !Number.isSafeInteger(front) || front < 1 ||
      !Number.isSafeInteger(through) || through < front ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 10_000 ||
      !Number.isSafeInteger(maxRelevant) || maxRelevant < 1 || maxRelevant > 10_000)
    return { kind: 'readback_incomplete' }
  const events: BoardEvent[] = []
  try {
    for (let from = front; from <= through;) {
      if (signal?.aborted) return { kind: 'readback_incomplete' }
      const to = from + Math.min(pageSize - 1, through - from)
      const page = await session.history({ gte: from, lte: to }) as BoardEvent[]
      if (signal?.aborted || !Array.isArray(page) || page.length !== to - from + 1 ||
          page.some((event, i) => event.index !== from + i || event.sessionId !== BOARD_SESSION))
        return { kind: 'readback_incomplete' }
      for (const event of page) {
        const relevant = event.index === front ||
          ((event.type === 'task.created' || event.type === 'task.assigned') && event.payload.id === front) ||
          (event.type === 'message.posted' && event.payload.review !== undefined &&
            (event.payload.re === front || event.payload.review.front === front))
        if (relevant) {
          if (events.length >= maxRelevant) return { kind: 'readback_incomplete' }
          events.push(event)
        }
      }
      if (to === through) break
      from = to + 1
    }
    return { kind: 'complete', through, events }
  } catch { return { kind: 'readback_incomplete' } }
}

/**
 * Read every native position in a caller-pinned interval. A partial history must never be
 * treated as absence of a review reply, transfer or withdrawal. The caller still has to
 * authenticate the log/channel and fold witnesses and native state at this same frontier.
 */
export async function readReviewHistory(
  session: BoardSession,
  from: number,
  through: number,
  maxEvents: number,
): Promise<ReviewHistory> {
  if (session.id !== BOARD_SESSION || !Number.isSafeInteger(from) || from < 1 ||
      !Number.isSafeInteger(through) || through < from ||
      !Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > 10_000 ||
      through - from + 1 > maxEvents) return { kind: 'readback_incomplete' }
  try {
    const events = await session.history({ gte: from, lte: through }) as BoardEvent[]
    if (events.length !== through - from + 1 ||
        events.some((event, i) => event.index !== from + i || event.sessionId !== BOARD_SESSION)) return { kind: 'readback_incomplete' }
    return { kind: 'complete', through, events }
  } catch {
    return { kind: 'readback_incomplete' }
  }
}
