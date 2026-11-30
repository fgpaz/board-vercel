import { createRemoteJWKSet, errors, jwtVerify } from 'jose'
import { markVerified } from '@vercel/board/local-server'

const claimFacts = (payload) => Object.fromEntries(
  Object.entries(payload).filter(([key, value]) => /^[A-Za-z0-9_:-]{1,128}$/.test(key)
    && ['string', 'number', 'boolean'].includes(typeof value)
    && (typeof value !== 'number' || Number.isFinite(value))),
)

const validName = (value) => typeof value === 'string' && value.length > 0 && value.length <= 180

/** Verify Cloudflare Access JWTs; identities and grants come only from signed claims. */
export function cloudflareAccess({ teamDomain, audience }) {
  if (typeof teamDomain !== 'string' || typeof audience !== 'string' || !audience.trim() || audience !== audience.trim())
    throw new TypeError('Cloudflare Access team domain and app audience are required')

  const team = new URL(teamDomain.includes('://') ? teamDomain : `https://${teamDomain}`)
  if (team.protocol !== 'https:' || !team.hostname.endsWith('.cloudflareaccess.com')
    || team.username || team.password || team.port || team.pathname !== '/' || team.search || team.hash)
    throw new TypeError('Cloudflare Access team domain must be an https://<team>.cloudflareaccess.com origin')

  const issuer = team.origin
  const issuerName = team.host.toLowerCase()
  // jose remote JWKS caches keys in-process and refreshes when it encounters an unknown key id.
  const jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))

  return async ({ headers }) => {
    const assertion = headers.get('cf-access-jwt-assertion')
    if (!assertion) return null

    let payload
    try {
      ({ payload } = await jwtVerify(assertion, jwks, { issuer, audience, algorithms: ['RS256'] }))
    } catch (error) {
      // Invalid assertions are unauthenticated. JWKS fetch/timeout/configuration failures remain operational errors.
      const invalidAssertion = error instanceof errors.JOSEError && [
        errors.JOSEAlgNotAllowed,
        errors.JOSENotSupported,
        errors.JWSInvalid,
        errors.JWSSignatureVerificationFailed,
        errors.JWTClaimValidationFailed,
        errors.JWTExpired,
        errors.JWTInvalid,
        errors.JWKSNoMatchingKey,
      ].some((ErrorType) => error instanceof ErrorType)
      if (invalidAssertion) return null
      throw error
    }

    if (typeof payload.exp !== 'number' || payload.exp <= Date.now() / 1000) return null
    const expiresAt = new Date(payload.exp * 1000)

    if (payload.common_name !== undefined) {
      const commonName = payload.common_name
      if (payload.type !== 'app' || typeof commonName !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(commonName)) return null
      const node = encodeURIComponent(commonName)
      return markVerified({
        id: `oidc:${issuerName}:${node}`,
        kind: 'workflow',
        handle: commonName,
        expiresAt,
        facts: { issuer: 'oidc', iss: issuer, claims: claimFacts(payload) },
      })
    }

    if (!validName(payload.sub) || typeof payload.email !== 'string'
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) return null
    const subject = encodeURIComponent(payload.sub)
    if (subject.length > 180) return null
    return markVerified({
      id: `oidc:${issuerName}:${subject}`,
      kind: 'person',
      handle: payload.email.slice(0, 64),
      expiresAt,
    })
  }
}
