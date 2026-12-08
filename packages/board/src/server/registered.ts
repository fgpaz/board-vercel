import { randomBytes } from 'node:crypto'
import { idempotentId, reducer, type ContractEvent } from 'experimental-a2'
import type { BoardEventView, MatchView } from '../api/routes.ts'
import { watchContract, type WatchEvents } from '../contract/contract.ts'
import type { Access } from './access.ts'

/**
 * Registered watchers' matches, as a queue per watcher and thread in their registrant's session
 * (`watch:@<principal>`): the registrant pulls a thread's oldest match, runs it, and acks it, and
 * the thread's next match waits until then. Nothing wakes it: it pulls on its own.
 */

/** Tries before a match is given up on, as a watcher's own runs are. */
export const MATCH_TRIES = 5
/** How long a pulled match is its puller's before someone may pull it again. */
export const LEASE_MS = 5 * 60_000
/** After an error, a match waits 1 second, doubling to 30. */
export const retryDelay = (attempts: number) => Math.min(30_000, 1000 * 2 ** (attempts - 1))

/** The queue a registrant's sync pulls: every event it delivers. Watcher IDs start with a letter, so none is this. */
export const SYNC_QUEUE = '@sync'
/** The queue of platform events a registrant pushed for sync key `key`. */
export const inboxQueue = (key: string) => `@inbox:${key}`

type Pending = {
  id: string
  /** A registered watcher's ID, `SYNC_QUEUE`, or an `inboxQueue`. */
  queue: string
  thread: string
  event: unknown
  /** Tries that ended without finishing: errors and leases that ran out. */
  attempts: number
  lease: { id: string; until: number } | null
  /** After an error, when it may be pulled again. */
  retryAt: number | null
}

export type QueueState = {
  /** `<watcher>\u001f<thread>` → match IDs, oldest first: only the first is ever handed out. */
  queues: Record<string, string[]>
  pending: Record<string, Pending>
}

const queueKey = (queue: string, thread: string) => `${queue}\u001f${thread}`

function remove(state: QueueState, id: string) {
  const found = state.pending[id]
  if (!found) return
  delete state.pending[id]
  const key = queueKey(found.queue, found.thread)
  const rest = (state.queues[key] ?? []).filter((queued) => queued !== id)
  if (rest.length > 0) state.queues[key] = rest
  else delete state.queues[key]
}

function foldQueue(state: QueueState, event: ContractEvent<WatchEvents>): QueueState {
  switch (event.type) {
    case 'watch.matched': {
      const { watcher, sync, inbox, thread } = event.payload
      const queue = watcher ?? (sync ? SYNC_QUEUE : inbox !== undefined ? inboxQueue(inbox) : undefined)
      // A config watcher's match runs in-process; only registered ones queue here.
      if (queue === undefined || state.pending[event.id]) return state
      state.pending[event.id] = { id: event.id, queue, thread, event: event.payload.event, attempts: 0, lease: null, retryAt: null }
      ;(state.queues[queueKey(queue, thread)] ??= []).push(event.id)
      return state
    }
    case 'watch.leased': {
      const found = state.pending[event.payload.matched]
      if (found && !found.lease) found.lease = { id: event.payload.lease, until: event.payload.until }
      return state
    }
    case 'watch.acked': {
      const found = state.pending[event.payload.matched]
      // An ack under a lease that's no longer the match's changes nothing.
      if (!found || found.lease?.id !== event.payload.lease) return state
      if (event.payload.error === undefined) {
        remove(state, found.id)
        return state
      }
      found.attempts += 1
      found.lease = null
      found.retryAt = event.payload.retryAt ?? null
      return state
    }
    case 'watch.expired': {
      const found = state.pending[event.payload.matched]
      if (!found || found.lease?.id !== event.payload.lease) return state
      found.attempts += 1
      found.lease = null
      return state
    }
    case 'watch.retry': {
      const found = state.pending[event.payload.matched]
      if (found) found.retryAt = null
      return state
    }
    case 'watch.failed':
    case 'watch.skipped':
      remove(state, event.payload.matched)
      return state
    // A log from before boards stopped waking registrants has their sweeps and wake-ups: nothing reads them now.
    default:
      return state
  }
}

export const queueReducer = reducer({
  contract: watchContract,
  name: 'board.watch-queue.v5',
  initialState: { queues: {}, pending: {} } as QueueState,
}).fold(foldQueue)

type WatchInput = { type: string; id?: string; payload: unknown }

/** The parts of an A2 session of the watch contract that the queue uses. */
export type QueueSession = {
  state(r: typeof queueReducer, options?: { through: 'latest' }): Promise<{ state: QueueState; index: number }>
  append: { (...events: WatchInput[]): Promise<unknown>; ifLastIndex(index: number, ...events: WatchInput[]): Promise<unknown> }
  /** The session's log, oldest first: a consumed ack outlives the queue entry it took away. */
  history(): Promise<ContractEvent<WatchEvents>[]>
}

const describe = (error: unknown) => ((error instanceof Error ? error.message : String(error)) || 'unknown error').slice(0, 500)

/**
 * Whether `access` may see `event` now, as it was matched: a message's channel, or every channel for
 * none. Sync's queue gets what its registrant may sync, since it speaks for platform users there.
 */
function readable(access: Access, event: unknown, queue: string) {
  const channel = (event as BoardEventView).message?.channel
  if (queue === SYNC_QUEUE) return channel === undefined ? access.everywhere('sync') : access.can('sync', channel)
  return channel === undefined ? access.readsAll : access.readable(channel)
}

/** Whether a match is free to pull now: no one holds it, and its wait after an error is over. A lease or wait whose time has passed counts as over. */
const free = (found: Pending, now: number) => !(found.lease && found.lease.until > now) && !(found.retryAt !== null && found.retryAt > now)

/** One item a pull leased: what was queued, the lease its ack names, and when that lease ends. */
export type Leased = { id: string; queue: string; thread: string; event: unknown; lease: string; attempt: number; until: number }

/**
 * Hands out what the registrant's watchers and sync may run now: each queue's oldest match, if it's
 * free, leased to this pull. The inbox's queues are `pullInbox`'s. Its `until` is the lease's end as
 * the board wrote it: what's left of the lease is worked out when the answer goes out, not here.
 */
export async function pull(
  session: QueueSession,
  options: { access: Access; limit: number; now: number },
): Promise<(MatchView & { until: number })[]> {
  const leased = await lease(session, { ...options, queues: (queue) => !queue.startsWith('@inbox:'), visible: (event, queue) => readable(options.access, event, queue) })
  return leased.map(({ id, queue, thread, lease, attempt, until, event }) => ({ id, watcher: queue, thread, lease, attempt, until, event: event as BoardEventView }))
}

/**
 * Hands out the platform events the registrant pushed for sync key `key`: each platform thread's
 * oldest, if it's free, while the registrant may still sync somewhere.
 */
export function pullInbox(session: QueueSession, key: string, options: { access: Access; limit: number; now: number }): Promise<Leased[]> {
  const queue = inboxQueue(key)
  return lease(session, { ...options, queues: (name) => name === queue, visible: () => options.access.anywhere('sync') })
}

/**
 * Leases what's free in the queues `queues` picks: each one's oldest item, which `visible` says
 * its registrant may still have. A conditional append fences the state used to build the batch;
 * if the head moves, the whole selection is read and validated again.
 */
async function lease(
  session: QueueSession,
  options: { limit: number; now: number; queues: (queue: string) => boolean; visible: (event: unknown, queue: string) => boolean },
): Promise<Leased[]> {
  const started = Date.now()
  for (;;) {
  const { state, index } = await session.state(queueReducer, { through: 'latest' })
  const now = options.now + Math.max(0, Date.now() - started)
  const events: WatchInput[] = []
  const offered: { head: Pending; lease: string; attempt: number; until: number }[] = []
  for (const ids of Object.values(state.queues)) {
    if (offered.length >= options.limit) break
    const head = state.pending[ids[0]!]!
    if (!options.queues(head.queue) || !free(head, now)) continue
    let attempts = head.attempts
    if (head.lease) {
      // It ran out before a sweep said so: a try that didn't finish.
      events.push({ type: 'watch.expired', payload: { matched: head.id, lease: head.lease.id } })
      attempts += 1
      if (attempts >= MATCH_TRIES) {
        events.push(failure(head, `its lease ran out ${attempts} times`))
        continue
      }
    }
    if (!options.visible(head.event, head.queue)) {
      events.push({ type: 'watch.skipped', payload: { matched: head.id, reason: "its registrant can't have it anymore" } })
      continue
    }
    const lease = randomBytes(16).toString('hex')
    const until = now + LEASE_MS
    events.push({
      type: 'watch.leased',
      id: await idempotentId('board-lease', head.id, String(attempts)),
      payload: { matched: head.id, lease, until },
    })
    offered.push({ head, lease, attempt: attempts, until })
  }
  if (events.length === 0) return []
  try {
    await session.append.ifLastIndex(index, ...events)
  } catch (error) {
    if (headMoved(error)) continue
    throw error
  }
  if (offered.length === 0) return []
  const { state: after } = await session.state(queueReducer)
  const handed = offered.filter(({ head, lease }) => after.pending[head.id]?.lease?.id === lease)
  return handed.map(({ head, lease, attempt, until }) => ({ id: head.id, queue: head.queue, thread: head.thread, lease, attempt, until, event: head.event }))
  }
}

/**
 * How an ack ended: done, or refused for a reason that changes nothing.
 *
 * - `gone`: no match of this token's queue is waiting under that ID (an unknown or another's).
 * - `stale`: the match waits under another lease: a re-pull replaced the one the ack names.
 * - `expired`: the lease the ack names is the match's, and its end, as the board wrote it, has come.
 * - `consumed`: a done ack under that lease is already in the log, and it took the match away.
 */
export type AckResult = 'acked' | 'gone' | 'stale' | 'expired' | 'consumed'

/**
 * Records how a pulled match went: done, skipped, or an error that waits, then tries again.
 *
 * `caller` says which route is acking. A watcher's match also answers `expired` and `consumed`, and
 * neither writes; sync's inbox keeps the answers it had. The conditional append fences the state
 * used for admission; a changed head causes a fresh read and validation.
 */
export async function ack(
  session: QueueSession,
  id: string,
  body: { lease: string; error?: string | undefined; skip?: boolean | undefined },
  options: { now: number; caller?: 'watcher' | 'inbox' },
): Promise<AckResult> {
  const watcher = options.caller !== 'inbox'
  const started = Date.now()
  for (;;) {
  const { state, index } = await session.state(queueReducer, { through: 'latest' })
  const found = state.pending[id]
  if (!found) {
    // Gone because it was done, skipped, or given up on: only the log says which, and only done consumed it.
    if (watcher && (await consumed(session, id, body.lease))) return 'consumed'
    return 'gone'
  }
  const held = found.lease
  if (!held || held.id !== body.lease) return 'stale'
  // The board wrote when this lease ends: an ack at that instant or later is too late, and changes nothing.
  const now = options.now + Math.max(0, Date.now() - started)
  if (watcher && held.until <= now) return 'expired'
  const attempts = found.attempts + 1
  // A deterministic event ID would let A2 return an existing append before comparing the head.
  // A competing ACK must reload the queue and return its rejection instead of that replay's success.
  const events: WatchInput[] = body.skip
    ? [{ type: 'watch.skipped', payload: { matched: id, reason: 'its board skipped it' } }]
    : body.error === undefined
      ? [{ type: 'watch.acked', payload: { matched: id, lease: body.lease } }]
      : [{ type: 'watch.acked', payload: { matched: id, lease: body.lease, error: body.error, ...(attempts < MATCH_TRIES ? { retryAt: now + retryDelay(attempts) } : {}) } }, ...(attempts >= MATCH_TRIES ? [failure(found, body.error)] : [])]
  if (watcher && held.until <= options.now + Math.max(0, Date.now() - started)) return 'expired'
  try {
    await session.append.ifLastIndex(index, ...events)
    return 'acked'
  } catch (error) {
    if (headMoved(error)) continue
    throw error
  }
  }
}

const headMoved = (error: unknown) => (error as { code?: unknown } | null)?.code === 'LAST_INDEX_MISMATCH'

/**
 * Whether the log says this lease already acked the match as done. A match's last event is its whole
 * story: its ID can't be appended twice, a lease is used once, and nothing writes about a match again
 * once it's done, skipped, or given up on. So the last event naming it decides, and an error, a skip,
 * or a give-up is not a consumption.
 */
async function consumed(session: QueueSession, id: string, lease: string): Promise<boolean> {
  const events = await session.history()
  for (let at = events.length - 1; at >= 0; at--) {
    const event = events[at]!
    const payload = event.payload as { matched?: string; lease?: string; error?: string }
    if (payload.matched !== id) continue
    return event.type === 'watch.acked' && payload.lease === lease && payload.error === undefined
  }
  return false
}

/** Gives up on a match: `watch.failed`, said in the logs too. */
function failure(found: Pending, error: string): WatchInput {
  console.error(`[board] a registrant's ${found.queue} gave up on an item after ${MATCH_TRIES} tries:`, error)
  return { type: 'watch.failed', payload: { matched: found.id, thread: found.thread, error: describe(error) } }
}
