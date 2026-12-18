import type { BoardSession } from './a2.ts'
import type { Identity } from './backend.ts'

/** Internal replica binding. Never construct from a request, label, or public API field. */
export type ReviewCapability = {
  readonly session: BoardSession
  readonly log: string
  readonly origin: string
  readonly authorize: (identity: Identity, channel: string, action: 'read' | 'write') => Promise<boolean>
}
const capabilities = new WeakSet<object>()

/** Only an intentionally isolated app may call this with its trusted identity/ACL verifier. */
export function bindIsolatedReview(input: ReviewCapability & { isolated: true }): ReviewCapability {
  if (input.isolated !== true || !input.log.trim() || !input.origin.trim() || typeof input.authorize !== 'function')
    throw new Error('invalid isolated review binding')
  const binding = Object.freeze({ session: input.session, log: input.log, origin: input.origin, authorize: input.authorize })
  capabilities.add(binding)
  return binding
}

export async function permitsReview(binding: ReviewCapability, session: BoardSession, identity: Identity, channel: string, action: 'read' | 'write'): Promise<boolean> {
  if (!binding || !capabilities.has(binding) || binding.session !== session || identity.author.actor !== identity.actor.id ||
      identity.author.principal !== identity.principal.id || identity.principal.kind === 'deployment') return false
  try { return await binding.authorize(identity, channel, action) === true } catch { return false }
}
