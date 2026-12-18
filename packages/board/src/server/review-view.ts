import { channelsReducer } from '../contract/reducers.ts'
import type { Identity } from './backend.ts'
import { permitsReview, type ReviewCapability } from './review-capability.ts'
import { foldReviewChain, readReviewHistoryPaged } from './review-history.ts'
import type { WriteContext } from './writes.ts'

const incomplete = { kind: 'readback_incomplete' as const }
type ReviewViewInput = { log: string; channel: string; front: number; ask: number; through: number; signal?: AbortSignal }

/** Internal exact replica view. An incomplete answer is never evidence of no reply. */
export async function readReviewView(ctx: WriteContext, binding: ReviewCapability, identity: Identity, input: ReviewViewInput) {
  return readReviewAt(ctx, binding, identity, input, input.through)
}

/** Only the private probe may supply an authenticated older cut. Fence it against today's head. */
export async function readReviewAt(ctx: WriteContext, binding: ReviewCapability, identity: Identity, input: ReviewViewInput, head: number) {
  const result = await projectReviews(ctx, binding, identity, { ...input, asks: [input.ask] }, head)
  return result.kind === 'complete' ? result.views[0]! : incomplete
}

/** One private scan and positioned frontier for a batch; no caller-supplied history is accepted. */
export async function readReviewViews(
  ctx: WriteContext,
  binding: ReviewCapability,
  identity: Identity,
  input: { log: string; channel: string; front: number; asks: readonly number[]; through: number; signal?: AbortSignal },
) {
  return projectReviews(ctx, binding, identity, input, input.through)
}

async function projectReviews(
  ctx: WriteContext, binding: ReviewCapability, identity: Identity,
  input: Parameters<typeof readReviewViews>[3], head: number,
) {
  const { front, asks, through, channel, log } = input
  if (!Number.isSafeInteger(head) || head < through) return incomplete
  if (!binding || binding.log !== log || !channel || !Array.isArray(asks) || asks.length < 1 || asks.length > 64 ||
      asks.some(ask => !Number.isSafeInteger(ask) || ask <= front || ask > through) || new Set(asks).size !== asks.length ||
      !await permitsReview(binding, ctx.session, identity, channel, 'read')) return incomplete
  try {
    if ((await ctx.session.state(channelsReducer, { through: 'latest' })).index !== head) return incomplete
    const history = await readReviewHistoryPaged(ctx.session, front, through, { pageSize: 256, maxRelevant: 10_000, signal: input.signal })
    if (history.kind !== 'complete') return incomplete
    await ctx.reads.ensure(through)
    const project = async (ask: number) => {
    const open = history.events.find(e => e.index === ask)
    if (!open || open.type !== 'message.posted' || open.payload.review?.kind !== 'open') return incomplete
    const w = open.payload.review
    if (w.front !== front || open.payload.channel !== channel || open.payload.re !== front || open.payload.replyTo !== null ||
        open.payload.by.actor !== w.requester || open.payload.by.principal !== w.owner || w.requester === w.producer ||
        open.payload.origin !== null || open.payload.from !== null || open.payload.importedBy !== undefined ||
        open.payload.schedule || open.payload.blind || open.payload.attachments?.length || open.payload.links?.length ||
        Object.keys(open.payload.labels).length) return incomplete
    const chain = foldReviewChain(history.events, front, ask)
    if (!chain) return incomplete
    // A later, unfamiliar witness for this ask must not be mistaken for an absent transition.
    if (history.events.some(e => {
      if (e.index <= ask || e.type !== 'message.posted') return false
      const raw = e.payload.review as { kind?: unknown; ask?: unknown } | undefined
      return raw?.ask === ask && raw.kind !== 'reply'
    })) return incomplete
    const answers = history.events.filter(e => e.type === 'message.posted' && e.payload.review?.kind === 'reply' && e.payload.review.ask === ask)
    if (answers.length > 1) return incomplete
    const answer = answers[0]
    if (answer && (answer.type !== 'message.posted' || answer.payload.review?.kind !== 'reply')) return incomplete
    if (answer && answer.type === 'message.posted' && answer.payload.review?.kind === 'reply') {
      const r = answer.payload.review
      if (answer.index <= ask || r.front !== front || r.askRevision !== ask || r.owner !== w.owner ||
          r.requester !== w.requester || r.producer !== w.producer || r.assignment !== chain.replyStamp ||
          answer.payload.channel !== channel || answer.payload.re !== front || answer.payload.replyTo !== ask ||
          answer.payload.thread !== open.payload.thread || answer.payload.by.actor !== w.producer ||
          answer.payload.origin !== null || answer.payload.from !== null || answer.payload.importedBy !== undefined ||
          answer.payload.schedule || answer.payload.blind || answer.payload.attachments?.length || answer.payload.links?.length ||
          Object.keys(answer.payload.labels).length) return incomplete
    }
    const ids = [front, ask, ...(answer ? [answer.index] : [])]
    const messages = await ctx.reads.tables.messagesAt(ids, through)
    const root = messages.get(front), request = messages.get(ask), response = answer ? messages.get(answer.index) : null
    if (!root || root.deleted || root.re !== null || root.channel !== channel || root.thread !== open.payload.thread ||
        !root.task || root.task.owner !== w.owner || root.task.for !== chain.actor ||
        ['completed', 'failed', 'canceled'].includes(root.task.state) || !Number.isSafeInteger(root.version) ||
        !request || request.deleted || request.channel !== channel || request.re !== front || request.thread !== root.thread ||
        request.revision !== ask || request.version !== ask || request.by.actor !== w.requester || request.by.principal !== w.owner ||
        (answer && (!response || response.deleted || response.channel !== channel || response.re !== front ||
          response.replyTo !== ask || response.thread !== root.thread || response.revision !== answer.index ||
          response.version !== answer.index || response.by.actor !== w.producer))) return incomplete
    const minimal = (m: NonNullable<typeof request>) => ({ id: String(m.id), channel: m.channel, re: m.re === null ? null : String(m.re),
      replyTo: m.replyTo === null ? null : String(m.replyTo), deleted: m.deleted, revision: m.revision, version: m.version, by: { actor: m.by.actor } })
    const task = root.task
    const stamp = String(chain.stamp)
    const steps = [{ type: 'open' as const, at: String(ask), actor: w.requester, stamp: String(w.assignment) },
      ...chain.transfers,
      ...(answer && response ? [{ type: 'reply' as const, at: String(answer.index), id: String(answer.index), replyTo: String(ask),
        revision: response.revision, author: w.producer, stamp: String(chain.replyStamp) }] : [])]
      .sort((a, b) => Number(a.at) - Number(b.at))
    return { kind: 'review.v1' as const, complete: true as const, origin: binding.origin, log, channel,
      front: String(front), thread: String(front), ask: String(ask), through: String(through), owner: w.owner,
      requester: w.requester, producer: w.producer, assignmentStamp: stamp, askRevision: request.revision,
      askVersion: request.version, frontVersion: root.version, steps,
      root: { ...minimal(root), task: { owner: task.owner, for: task.for, state: task.state,
        claim: task.claim ? { actor: task.claim.actor, until: task.claim.until } : null,
        blocked: task.blocked ? { kind: task.blocked.kind } : null } },
      request: minimal(request), response: response ? minimal(response) : null }
    }
    const views = []
    for (const ask of asks) {
      if (input.signal?.aborted) return incomplete
      const view = await project(ask)
      if (view.kind !== 'review.v1') return incomplete
      views.push(view)
    }
    if (input.signal?.aborted || !await permitsReview(binding, ctx.session, identity, channel, 'read') ||
        (await ctx.session.state(channelsReducer, { through: 'latest' })).index !== head) return incomplete
    return { kind: 'complete' as const, views }
  } catch { return incomplete }
}
