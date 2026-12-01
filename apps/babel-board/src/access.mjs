import { createRemoteJWKSet, errors, jwtVerify } from 'jose'
import { markVerified } from '@vercel/board/local-server'

const claimFacts = (payload) => Object.fromEntries(
  Object.entries(payload).filter(([key, value]) => /^[A-Za-z0-9_:-]{1,128}$/.test(key)
    && ['string', 'number', 'boolean'].includes(typeof value)
    && (typeof value !== 'number' || Number.isFinite(value))),
)

/** The sub a service token is granted by: its proven client_id, never its visible name. */
export const serviceSub = (clientId) => `access-service-token:${clientId}`

/** The Access JWT: the header Access adds at the edge, else the CF_Authorization cookie a browser carries. */
export function accessAssertion(headers) {
  const header = headers.get('cf-access-jwt-assertion')
  if (header) return { assertion: header, from: 'header' }
  for (const part of (headers.get('cookie') ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name === 'CF_Authorization' && rest.length) return { assertion: rest.join('='), from: 'cookie' }
  }
  return { assertion: null, from: null }
}

const validName = (value) => typeof value === 'string' && value.length > 0 && value.length <= 180

/** Parse BOARD_ACCESS_NODES: `tesla=<client_id>,yoga=<client_id>`. A node is known only by its service token's client_id. */
export function parseAccessNodes(text) {
  const nodes = new Map()
  for (const entry of (text ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const [name, clientId, extra] = entry.split('=').map((part) => part.trim())
    if (extra !== undefined || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name ?? '') || !/^[A-Za-z0-9._-]{1,128}$/.test(clientId ?? ''))
      throw new TypeError(`BOARD_ACCESS_NODES entry is not name=client_id: ${name ?? ''}`)
    if ([...nodes.values()].includes(name) || nodes.has(clientId)) throw new TypeError(`BOARD_ACCESS_NODES repeats ${name}`)
    nodes.set(clientId, name)
  }
  return nodes
}

/** Verify Cloudflare Access JWTs; identities and grants come only from signed claims. */
export function cloudflareAccess({ teamDomain, audience, nodes = new Map() }) {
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

  const authenticate = async ({ headers }) => (await check(headers)).identity

  /** Why a request is or isn't someone: claim names and failed checks only, never claim values or tokens. */
  authenticate.diagnose = async (headers) => {
    const { identity, reason, from, claims } = await check(headers)
    return { from, verified: identity !== null, kind: identity?.kind ?? null, reason, claims }
  }
  return authenticate

  async function check(headers) {
    const { assertion, from } = accessAssertion(headers)
    const fail = (reason, payload) => ({ identity: null, reason, from, claims: payload ? Object.keys(payload).sort() : null })
    if (!assertion) return fail('no_assertion')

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
      if (invalidAssertion) return fail(`invalid:${error.code ?? error.name}`)
      throw error
    }

    // Access gives a person one token for every app their session reaches, so it names this board's
    // audience among others; jwtVerify already required it to be there. A node's token names only it.
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    if (!aud.includes(audience)) return fail(`aud:${aud.length}`, payload)
    if (payload.common_name !== undefined && aud.length !== 1) return fail(`aud:${aud.length}`, payload)
    if (typeof payload.exp !== 'number' || payload.exp <= Date.now() / 1000) return fail('expired', payload)
    const expiresAt = new Date(payload.exp * 1000)

    if (payload.common_name !== undefined) {
      const commonName = payload.common_name
      // The proven common_name is the service token's client_id; the visible name is never trusted.
      if (typeof commonName !== 'string' || !nodes.has(commonName)) return fail('unknown_node', payload)
      const node = nodes.get(commonName)
      return { reason: null, from, claims: null, identity: markVerified({
        id: `oidc:${issuerName}:${encodeURIComponent(commonName)}`,
        kind: 'workflow',
        handle: node,
        expiresAt,
        // Access service tokens carry an empty sub, and upstream grants name an oidc principal by sub,
        // so the proven client_id becomes it. A person's sub is a UUID and never takes this form.
        facts: { issuer: 'oidc', iss: issuer, claims: { ...claimFacts(payload), sub: serviceSub(commonName) } },
      }) }
    }

    if (!validName(payload.sub) || typeof payload.email !== 'string'
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) return fail('person_claims', payload)
    const subject = encodeURIComponent(payload.sub)
    if (subject.length > 180) return fail('sub_too_long', payload)
    return { reason: null, from, claims: null, identity: markVerified({
      id: `oidc:${issuerName}:${subject}`,
      kind: 'person',
      handle: payload.email.slice(0, 64),
      expiresAt,
    }) }
  }
}
