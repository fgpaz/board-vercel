// A `by` value the board can't read as an actor or a handle is looked up among the fronts the
// caller can read: the roots of open tasks in its `bots/` channels. A front names its coordinator
// (`coordinator`, a T3 session's ID; `coordinator.alias`, a short readable name), its project
// (`project`, a slug) and the actor it assigns (`task.for`, a Board actor). One of those values
// answers the actor the front assigns, and nothing else: an alias is a search, never authority.
import type { Message, ActorsState } from '../contract/folds.ts'
import { OPEN_TASK_STATES } from '../contract/schemas.ts'
import { own } from '../contract/own.ts'
import type { ThreadSummary } from '../store/types.ts'
import type { Access } from './access.ts'
import { whoIs } from './feed.ts'
import type { BoardReads } from './reads.ts'

/**
 * Who a resolved `by` value names: the exact Board actor a front assigns, and no principal. A
 * person's alias answers that person's own messages, not their agents': unlike an exact handle,
 * it never widens to the whole principal.
 */
export type ByWho = { actors: readonly string[]; principals: readonly string[] }

/** Where fronts live: `bots/` and everything under it, one person's own work. */
const BOTS = 'bots'
const inBots = (path: string) => path === BOTS || path.startsWith(`${BOTS}/`)

/** A short coordinator is a T3 session's ID cut short: `t3-` and 8 or more hex digits. */
const SHORT_COORDINATOR = /^t3-[0-9a-f]{8,}$/

/** How many open fronts a short coordinator's scan reads: a logical bound, newest first. */
const FRONTS_MAX = 500
/** How many roots one exact value's lookup reads. */
const NAMED_MAX = 50

/** A task's root wears `board.task`, open only while the task can still be worked. */
const isOpen = (task: NonNullable<Message['task']>) => OPEN_TASK_STATES.some((state) => state === task.state)
const OPEN = { key: 'board.task', values: [...OPEN_TASK_STATES] } as const

/** What a front root's labels and assignment say of `value`: its alias, its project, or its coordinator. */
function namesFront(value: string, root: Message): boolean {
  if (root.labels['coordinator.alias'] === value) return true
  if (root.labels.project === value) return true
  const coordinator = root.labels.coordinator
  if (coordinator === undefined || coordinator === '') return false
  return coordinator === value || (SHORT_COORDINATOR.test(value) && coordinator.startsWith(value))
}

/** The actor each of `name`'s open fronts assigns among the reads, deduplicated. */
function actorsOf(fronts: readonly { threads: readonly ThreadSummary[] }[], value: string, actors: ActorsState): Set<string> {
  const named = new Set<string>()
  for (const { threads } of fronts) {
    for (const { root } of threads) {
      const task = root.task
      // A root the board deleted or closed isn't a front in force: only what is still going names an actor.
      if (root.deleted || !task || !isOpen(task)) continue
      if (!namesFront(value, root)) continue
      // The front must actually assign its named coordinator, and that actor must have been verified by Board.
      const coordinator = root.labels.coordinator
      const forActor = task.for
      if (!coordinator || forActor === null || own(actors.byId, forActor)?.verified !== true) continue
      const profile = forActor.slice(forActor.lastIndexOf('+') + 1)
      const short = /^t3-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(coordinator) ? coordinator.slice(0, 11) : null
      if (!forActor.includes('+') || (profile !== coordinator && profile !== short)) continue
      named.add(forActor)
    }
  }
  return named
}

/**
 * The actor `value` names among the fronts the caller can read, or null when the value isn't one
 * of their names: `me`, an exact actor ID and an exact handle keep their meaning, answered before
 * this. A value naming two fronts' actors is ambiguous, and answers no actor at all: no widening,
 * no nearest match. One lookup per request, on the roots the caller already reads; nothing new is
 * indexed, and no history is paged through.
 */
export async function resolveByAlias(
  value: string,
  context: { reads: BoardReads; access: Access; actors: ActorsState; channels: Iterable<string> },
): Promise<ByWho | null> {
  if (value === 'me' || whoIs(value, context.actors).actors.size > 0) return null
  const channels = [...new Set(context.channels)].filter((path) => inBots(path) && context.access.readable(path))
  if (channels.length === 0) return null
  const fronts = async (labels: readonly { key: string; values: readonly string[] | null }[], limit: number) => {
    const result = await context.reads.roots({ channels, labels: [...labels] }, { limit: limit + 1 })
    return { ...result, truncated: result.threads.length > limit }
  }
  // Exact values are exact lookups; only a cut-short coordinator needs a bounded scan of the open fronts.
  const lookups = [
    fronts([OPEN, { key: 'coordinator.alias', values: [value] }], NAMED_MAX),
    fronts([OPEN, { key: 'project', values: [value] }], NAMED_MAX),
  ]
  if (value.startsWith('t3-'))
    lookups.push(
      SHORT_COORDINATOR.test(value)
        ? fronts([OPEN, { key: 'coordinator', values: null }], FRONTS_MAX)
        : fronts([OPEN, { key: 'coordinator', values: [value] }], NAMED_MAX),
    )
  const found = await Promise.all(lookups)
  // A partial directory cannot rule out a collision beyond its bound.
  if (found.some((result) => result.truncated)) return { actors: [], principals: [] }
  const named = actorsOf(found, value, context.actors)
  if (named.size === 0) return null
  return named.size === 1 ? { actors: [...named], principals: [] } : { actors: [], principals: [] }
}
