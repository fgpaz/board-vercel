// A board kept in this process, which `@vercel/board/backend-local` exports: on the board's log and its
// engine, with its pieces chosen here.
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { a2, type ReplicaReviewSelector } from './a2.ts'
import type { PurposeAuthority, PurposeDecisionInput } from './purpose-decision.ts'
import type { Backend, BoardBinding, Caller, ProtocolMethods, Trust } from './backend.ts'
import { fsBlob, memoryBlob } from './blob.ts'
import { HttpError } from './errors.ts'
import { METHODS } from './routing.ts'
import { localScheduler, type LocalScheduler } from '../scheduler/local.ts'
import type { CanaryMessage, CanarySelector } from './reads.ts'
import type { BoardStore } from '../store/types.ts'

export type LocalOptions = {
  /**
   * Where it keeps its files: `.board` under the working directory by default. Each board is one
   * SQLite file there, `local.db` for the default board and one named for the board otherwise,
   * whatever its team, with its attachments in the folder of the same name.
   */
  dir?: string
  /** Keeps the board in memory, attachments too, for tests: nothing is written, and it's gone with the process. */
  memory?: boolean
  /**
   * The board's own public origin, when it has one: its attachments then take direct uploads, up
   * to 100 MB, at a URL back on the board (`PUT /attachments/uploads/:id/bytes`), which verifies
   * the caller as every route does. Without one, a file that doesn't fit in a request keeps the
   * store's 4 MB limit.
   */
  publicUrl?: string
  /**
   * The one message a notices canary may read from this board: its exact ID, channel and
   * destination, sealed here and immutable. It composes one narrow read of that message; there is
   * no read by ID for a caller, no channel scan and no route. Absent, nothing is composed.
   */
  canaryNotice?: CanarySelector
  /** Synthetic isolated replica only: one fixed review read and a trusted fixture caller supplier. */
  replicaReview?: ReplicaReviewSelector
  /** Private composition on an already-open isolated store only. */
  privatePurpose?: PurposeAuthority
}

/** `given`, checked once at construction: a positive message ID, a channel and a destination. */
function canarySelectorOf(given: CanarySelector): CanarySelector {
  const { messageId, channel, destination } = given
  if (!Number.isSafeInteger(messageId) || messageId <= 0) throw new TypeError('canaryNotice.messageId must be a positive integer')
  for (const [name, value] of [['channel', channel], ['destination', destination]] as const) {
    if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) throw new TypeError(`canaryNotice.${name} must be a non-empty string`)
  }
  return Object.freeze({ messageId, channel, destination })
}

function replicaReviewSelectorOf(given: ReplicaReviewSelector): ReplicaReviewSelector {
  if (given.isolated !== true || typeof given.caller !== 'function' ||
      !Number.isSafeInteger(given.front) || given.front < 1 || !Number.isSafeInteger(given.ask) || given.ask <= given.front ||
      [given.log, given.origin, given.channel].some(value => typeof value !== 'string' || !value.trim() || value !== value.trim() || value.includes('\0')))
    throw new TypeError('invalid isolated replica review selector')
  return Object.freeze({ isolated: true, log: given.log, origin: given.origin, channel: given.channel,
    front: given.front, ask: given.ask, caller: given.caller })
}

/** A board kept in this process. `close()` closes its file, once nothing uses it. */
export type LocalBackend = Backend & {
  /** Stops its timers and closes the board's file. What was still to send doesn't, as after a restart. */
  close(): Promise<void>
  /**
   * The one canary notice read this board was composed with, or null when it composed none: the
   * exact message in the shape the notices port expects. It takes only a signal, never an ID.
   */
  canaryNotice(signal?: AbortSignal): Promise<CanaryMessage | null>
  /** Fixed fixture-only read, or null without opt-in; never a network route. */
  replicaReview(signal?: AbortSignal): Promise<Awaited<ReturnType<NonNullable<ReturnType<typeof a2>['replicaReview']>>> | null>
}

/** A board's name that is its own file's: lowercase letters, digits, `_`, and `-`, and no device name Windows keeps. */
const PLAIN = /^[a-z0-9][a-z0-9_-]{0,63}$/
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/

/**
 * The file a board keeps, without its extension, from its name alone: `local` for the default
 * board, a plain name as it is (whatever its case: names match that way), and any other name,
 * `Security Team` say, as letters and dashes, a `.`, and a hash of it. No plain name has a `.`,
 * and the hash is long enough that no one finds two names that share it, so no two names
 * share a file, and none is `local`'s.
 */
export function localFile(name: string | null): string {
  if (name === null) return 'local'
  const lower = name.toLowerCase()
  if (PLAIN.test(lower) && lower !== 'local' && !RESERVED.test(lower)) return lower
  const slug = lower.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'board'
  return `${slug}.${createHash('sha256').update(lower).digest('hex').slice(0, 32)}`
}

/** Why a file couldn't be opened, in a few words. */
function unwritable(error: unknown): string {
  const { code, message } = error as { code?: unknown; message?: unknown }
  if (code === 'EROFS' || code === 'EACCES' || code === 'EPERM' || /unable to open database|readonly database/i.test(String(message)))
    return "this filesystem isn't writable here"
  return String(message ?? error).split('\n')[0]!
}

/**
 * A board kept in this process: in SQLite under `.board/` (or `dir`), one file per board's name
 * (whatever `board({ team })` says: there's one team here),
 * its attachments next to it, and a scheduler whose timers run here, so schedules send, and
 * watchers and sync retry, while the process runs. `memory` keeps it all in memory, for tests.
 * A restart drops pending timers; persisted task claims are re-armed on open. It's for development, `vb serve`, tests, and working offline,
 * never serverless functions.
 */
export function local(options: LocalOptions = {}): LocalBackend {
  const dir = resolve(options.dir ?? '.board')
  // The selector is checked before anything serves, and never read again from outside.
  const canaryNotice = options.canaryNotice === undefined ? undefined : canarySelectorOf(options.canaryNotice)
  const privatePurpose = options.privatePurpose
  if ((options.replicaReview || privatePurpose) && !options.memory && options.dir === undefined)
    throw new TypeError('isolated replica review requires an explicit directory or memory store')
  const replicaReview = options.replicaReview === undefined ? undefined : replicaReviewSelectorOf(options.replicaReview)
  let binding: BoardBinding | null = null
  let opening: Promise<{ backend: ReturnType<typeof a2>; store: BoardStore; scheduler: LocalScheduler; blob: ReturnType<typeof fsBlob>; stopSweep: () => Promise<void> }> | null = null

  /** The board, opened on its first use: binding does no I/O. One that didn't open is tried again on the next call. */
  function open() {
    if (!binding) throw new Error("local: this backend isn't serving a board yet: pass it to board({ backend })")
    const bound = binding
    opening ??= (async () => {
      const file = localFile(bound.name)
      let store: BoardStore
      if (options.memory) store = (await import('../store/memory.ts')).memory()
      else {
        const { mkdir } = await import('node:fs/promises')
        const { sqlite } = await import('../store/sqlite.ts')
        const path = join(dir, `${file}.db`)
        try {
          await mkdir(dir, { recursive: true, mode: 0o700 })
          store = sqlite({ path })
        } catch (error) {
          throw new HttpError(500, 'no_store', `can't open the board at ${path}: ${unwritable(error)}`)
        }
      }
      const scheduler = localScheduler()
      const blob = options.memory ? memoryBlob() : fsBlob(join(dir, file), { ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}) })
      // What a crash left: partial bodies, writer's locks, and expired tickets' unconfirmed bytes.
      // It runs before the board serves its first request, so no writer of this process is live yet.
      if (blob.sweep) await blob.sweep(true)
      let sweeping: Promise<void> | null = null
      const timer = blob.sweep ? setInterval(() => {
        if (sweeping) return
        sweeping = blob.sweep!().then(() => undefined).catch((error) => {
          console.error('direct upload expiry collection failed', error)
        }).finally(() => { sweeping = null })
      }, 60_000) : null
      timer?.unref()
      const stopSweep = async () => {
        if (timer) clearInterval(timer)
        await sweeping
      }
      const backend = a2({ store, scheduler, blob, ...(canaryNotice === undefined ? {} : { canary: canaryNotice }),
        ...(replicaReview === undefined ? {} : { replicaReview }), ...(privatePurpose && { privatePurpose }) })
      backend.bind(bound)
      try {
        await backend.recoverLeases()
      } catch (error) {
        scheduler.stop()
        await stopSweep()
        await store.close()
        throw error
      }
      return { backend, store, scheduler, blob, stopSweep }
    })()
    opening.catch(() => (opening = null))
    return opening
  }

  const methods = Object.fromEntries(
    METHODS.map((name) => [name, async (caller: Caller, input: never, signal: AbortSignal) => ((await open()).backend[name] as (...args: unknown[]) => unknown)(caller, input, signal)]),
  ) as unknown as ProtocolMethods

  return {
    ...methods,
    routes: [],
    // The board lives here: board() lets its people and own deployments in by default.
    keeps: true,
    trust: {
      ...(privatePurpose && { decidePurpose: async (s: PurposeDecisionInput) => {
        // A probe must never open a store, recover leases or start timers.
        if (!opening) return { allow: false as const }
        const active = opening
        try {
          const { backend } = await active
          return active === opening && backend.trust.decidePurpose ? await backend.trust.decidePurpose(s) : { allow: false as const }
        } catch { return { allow: false as const } }
      } }),
      grants: async () => (await open()).backend.trust.grants(),
      grantGeneration: async (id: string) => (await open()).backend.trust.grantGeneration?.(id) ?? null,
    } satisfies Trust,
    bind(given: BoardBinding) {
      if (binding) throw new Error('local: this backend already serves a board: create one local() per board()')
      binding = given
    },
    async canaryNotice(signal?: AbortSignal) {
      const { backend } = await open()
      return backend.canary === undefined ? null : backend.canary(signal)
    },
    async replicaReview(signal?: AbortSignal) {
      if (replicaReview === undefined) return null
      const { backend } = await open()
      return backend.replicaReview ? backend.replicaReview(signal) : null
    },
    async close() {
      const opened = opening
      opening = null
      const board = opened && (await opened.catch(() => null))
      // Its timers first: one that fired after would run against a closed file.
      board?.scheduler.stop()
      await board?.stopSweep()
      await board?.store.close()
    },
  }
}
