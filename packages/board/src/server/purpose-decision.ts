// In-process only. Neither a verifier, a grant nor a historical opening is a request field.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { channelsReducer } from '../contract/reducers.ts'
import { fromTokens, issuerName, type Principal } from './auth.ts'
import { resolveActor } from './actors.ts'
import type { BoardBinding, Trust } from './backend.ts'
import { bindIsolatedReview } from './review-capability.ts'
import { readReviewAt } from './review-view.ts'
import type { WriteContext } from './writes.ts'

const name = z.string().min(1).refine(s => s === s.trim() && !s.includes('\0'))
const id = z.string().regex(/^[1-9]\d*$/).refine(s => Number.isSafeInteger(Number(s)))
const hex = z.string().regex(/^[0-9a-f]{64}$/)
const base = { origin: name, channel: name, front: id }
const review = { ...base, ask: id, reply: id, ref: name, generation: hex }
const selectorSchema = z.discriminatedUnion('purpose', [
  z.strictObject({ ...base, purpose: z.literal('ready'), transition: id, stamp: hex }),
  z.strictObject({ ...review, purpose: z.literal('admit') }),
  z.strictObject({ ...review, purpose: z.literal('probe'), attempt: hex, assignmentRevision: name, commitment: name }),
])
export type PurposeDecisionInput = z.infer<typeof selectorSchema>
type Probe = Extract<PurposeDecisionInput, { purpose: 'probe' }>
type Witness = { actor: string; owner: string; assignmentStamp: string }
type Lease = { revision: string; untilMs: number; revoked: boolean }
type Permit = Lease & Witness & {
  principal: string; selector: PurposeDecisionInput; purpose: PurposeDecisionInput['purpose']; allowed: boolean; readOnly: boolean
}
type Fence = {
  version: string; serviceRevision: string; aclGeneration: string; through: number
  serviceUntilMs: number; identityUntilMs: number; permitRevision: string; permitUntilMs: number
  openingThrough: number | null; openingUntilMs: number | null
}
export type PurposeDecision = { allow: false } | (Witness & {
  allow: true; selector: PurposeDecisionInput; revision: string; untilMs: number; readOnly: boolean
})

/** Trusted private composition. Versions rotate on every mutation, including revoke/regrant.
 * current must synchronously cover the policy, verifier, opening and both native sessions
 * under the host's exclusion. A host unable to fence them must not compose this port. */
export type PurposeAuthority = {
  isolated: true
  origin: string
  log: string
  service(): Promise<(Lease & { principal: Principal; grantId: string; generation: string }) | null>
  policy(selector: PurposeDecisionInput): Promise<{ version: string; paused: boolean; grants: Permit[] }>
  /** Authenticated original cut, not the current assignment or an echo of the selector. */
  openVerified(selector: Probe): Promise<(Witness & { selector: Probe; through: number; readOnly: true; untilMs: number }) | null>
  current(fence: Readonly<Fence>): boolean
}

const deny = Object.freeze({ allow: false as const })
const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

/** Only use on the original revision authenticated by the supervisor. Parsing grants nothing. */
export function originalCut(revision: string): number | null {
  const cut = /^board\.v1:([1-9]\d*):[0-9a-f]{64}$/.exec(revision)?.[1]
  return cut && Number.isSafeInteger(Number(cut)) ? Number(cut) : null
}
function requireFact(value: unknown): asserts value {
  if (!value) throw new Error('decision unavailable')
}

export function createPurposeDecision(ctx: WriteContext, binding: BoardBinding, trust: Trust, source: PurposeAuthority) {
  const { origin, log } = source
  const head = async () => (await ctx.session.state(channelsReducer, { through: 'latest' })).index

  async function capture(s: PurposeDecisionInput) {
    const service = await source.service()
    requireFact(service && service.revoked === false && name.safeParse(service.revision).success)
    // Require the native verifier's in-process identity, not a structural verified flag.
    requireFact(fromTokens(service.principal))
    const { principal, grantId, generation, revision, untilMs: serviceLimit } = structuredClone(service)
    const facts = principal.facts
    requireFact(principal.kind === 'workflow' && facts?.issuer === 'oidc')
    const acl = await trust.grantGeneration?.(grantId)
    requireFact(acl && acl.generation === generation && acl.grant.principals.length === 1)
    const named = acl.grant.principals[0]
    requireFact(named?.kind === 'oidc' && named.issuer === facts.iss && typeof named.claims.sub === 'string' &&
      !named.claims.sub.endsWith('*') && named.claims.sub === facts.claims.sub &&
      principal.id === `oidc:${issuerName(named.issuer)}:${named.claims.sub}` &&
      (await binding.accessNow(principal, [acl.grant]))?.readable(s.channel))
    const access = await binding.accessNow(principal, await trust.grants())
    requireFact(access && access.readable(s.channel))
    const identity = { principal: { ...principal, access }, ...resolveActor(principal, { profile: null, avatar: null, scope: null }) }

    const { version, paused, grants } = structuredClone(await source.policy(s))
    requireFact(name.safeParse(version).success && Array.isArray(grants) && grants.length === 1)
    const permit = grants[0]!
    requireFact(permit.principal === principal.id && permit.allowed === true && permit.revoked === false &&
      name.safeParse(permit.revision).success && permit.purpose === s.purpose && same(permit.selector, s) &&
      permit.readOnly === (s.purpose === 'probe') && (s.purpose === 'probe' || paused === false))
    requireFact(principal.expiresAt instanceof Date)
    const identityUntilMs = principal.expiresAt.getTime()
    const limits = [serviceLimit, permit.untilMs, identityUntilMs]
    let openingThrough: number | null = null, openingUntilMs: number | null = null
    let decisionRevision = permit.revision
    const through = await head()
    const front = Number(s.front)
    const witness = { actor: permit.actor, owner: permit.owner, assignmentStamp: permit.assignmentStamp }
    requireFact(Object.values(witness).every(x => name.safeParse(x).success))
    if (s.purpose === 'ready') {
      const root = (await ctx.reads.messagesAt([front], through)).get(front)
      const t = root?.task
      requireFact(root && !root.deleted && root.re === null && root.channel === s.channel && t &&
        t.state === 'ready' && t.claim === null && t.blocked === null && t.for === witness.actor && t.owner === witness.owner &&
        t.readyEvidence?.index === Number(s.transition) && t.readyEvidence.stamp === s.stamp && witness.assignmentStamp === s.stamp)
    } else {
      let cut = through
      if (s.purpose === 'probe') {
        const opened = structuredClone(await source.openVerified(s))
        requireFact(opened && opened.readOnly === true && same(opened.selector, s) &&
          opened.actor === witness.actor && opened.owner === witness.owner && opened.assignmentStamp === witness.assignmentStamp &&
          Number.isSafeInteger(opened.through) && opened.through >= Number(s.reply) && opened.through <= through)
        requireFact(opened.through === originalCut(s.assignmentRevision))
        openingUntilMs = opened.untilMs
        openingThrough = opened.through
        limits.push(openingUntilMs)
        cut = openingThrough
      }
      const capability = bindIsolatedReview({ isolated: true, session: ctx.session, log, origin,
        authorize: async (who, channel, action) => who === identity && channel === s.channel && action === 'read' &&
          (await binding.accessNow(principal, await trust.grants()))?.readable(channel) === true })
      const view = await readReviewAt(ctx, capability, identity, { log, front, channel: s.channel, ask: Number(s.ask), through: cut }, through)
      requireFact(view.kind === 'review.v1' && view.response?.id === s.reply && view.response.replyTo === s.ask &&
        view.assignmentStamp === witness.assignmentStamp && view.owner === witness.owner && view.producer !== witness.actor &&
        view.root.task.for === witness.actor)
      // Seal the exact admission snapshot as assignmentRevision. A probe never
      // guesses this position from a reply, a transfer or today's head.
      if (s.purpose === 'admit') decisionRevision = 'board.v1:' + through + ':' + hash([through, s.ref, s.generation, witness.owner,
        witness.actor, witness.assignmentStamp, permit.revision, revision, generation])
      const t = view.root.task
      if (t.state === 'claimed') {
        requireFact(t.claim?.actor === witness.actor)
        if (s.purpose === 'admit') limits.push(Date.parse(t.claim.until))
      } else requireFact(t.claim === null && (t.state === 'ready' || t.state === 'waiting' ||
        (t.state === 'blocked' && t.blocked?.kind === 'needs_input')))
    }
    const untilMs = Math.min(...limits)
    requireFact(limits.every(Number.isSafeInteger) && Date.now() < untilMs && await head() === through)
    const fence = { version, serviceRevision: revision, aclGeneration: acl.generation, through,
      serviceUntilMs: serviceLimit, identityUntilMs, permitRevision: permit.revision,
      permitUntilMs: permit.untilMs, openingThrough, openingUntilMs }
    return { fence, permit, untilMs, witness, decisionRevision }
  }

  return async function decidePurpose(input: PurposeDecisionInput): Promise<PurposeDecision> {
    try {
      const s = Object.freeze(selectorSchema.parse(input))
      requireFact(source.isolated === true && name.safeParse(log).success && s.origin === origin)
      if (s.purpose !== 'ready') {
        requireFact(Number(s.front) < Number(s.ask) && Number(s.ask) < Number(s.reply) &&
          s.ref === 'task-review-' + hash([origin, s.channel, s.front, s.ask, s.reply]) &&
          s.generation === hash([s.ref, Number(s.ask), Number(s.reply)]))
      }
      const first = await capture(s)
      const last = await capture(s)
      requireFact(same(first, last) && source.current(Object.freeze(last.fence)) === true && Date.now() < last.untilMs)
      return Object.freeze({ allow: true, selector: s, revision: last.decisionRevision, untilMs: last.untilMs,
        readOnly: last.permit.readOnly, ...last.witness })
    } catch { return deny }
  }
}
