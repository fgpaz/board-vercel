// D2 acceptance: verify the request, then consume its one use, then answer success.
// The order is the guarantee: no success without a committed consumption, and a proven
// repeat (`replay`) or an unusable ledger denies before any caller can act on the bytes.
import { LedgerUnavailable } from './ledger.mjs'
import { verifyRequest } from './verify.mjs'

/**
 * @returns {{ ok: true, verified: object } | { ok: false, code: string, detail?: string }}
 * `verified` carries the literal request bytes and the D1 principal; applying a Board ACL
 * or any business effect is a later adapter's job, and this call performs none.
 */
export function acceptRequest({ request, facts, limits = {}, ledger } = {}) {
  const result = verifyRequest({ request, facts, limits })
  if (!result.ok) return result
  const verified = result.verified
  let consumed
  try {
    consumed = ledger.consume({
      scope: verified.scope,
      tenant: verified.tenant,
      node: verified.node,
      nonce: verified.nonce,
      kid: verified.kid,
      iat: verified.iat,
      retainUntil: verified.replayableUntil,
      now: facts.now,
    })
  } catch (error) {
    return { ok: false, code: error instanceof LedgerUnavailable ? error.code : 'ledger_unavailable' }
  }
  if (!consumed.ok) return { ok: false, code: consumed.code }
  return { ok: true, verified }
}
