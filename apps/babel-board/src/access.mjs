import { createRemoteJWKSet, errors, jwtVerify } from 'jose'
import { markVerified } from '@vercel/board/local-server'

const claimFacts = (payload) => Object.fromEntries(
  Object.entries(payload).filter(([key, value]) => /^[A-Za-z0-9_:-]{1,128}$/.test(key)
    && ['string', 'number', 'boolean'].includes(typeof value)
    && (typeof value !== 'number' || Number.isFinite(value))),
)
const validEmail = (value) => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
const userIdForEmail = (email) => email.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 180)

/** The sub an installation is granted by: `installation:<person>:<machine>`, prefix-granted per person. */
export const installationSub = (person, machine) => `installation:${person}:${machine}`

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

/** Parse BOARD_PEOPLE: `gabriel=email@example.com=admin,jaz=email@example.com`. */
export function parseBoardPeople(text) {
  const people = new Map()
  const emails = new Set()
  for (const entry of (text ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const [name, email, role, extra] = entry.split('=').map((part) => part.trim())
    if (extra !== undefined || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name ?? '') || !validEmail(email)
      || (role !== undefined && role !== 'admin'))
      throw new TypeError(`BOARD_PEOPLE entry is not name=email[=admin]: ${name ?? ''}`)
    if (people.has(name) || emails.has(email.toLowerCase())) throw new TypeError(`BOARD_PEOPLE repeats ${name}`)
    people.set(name, { name, email, admin: role === 'admin' })
    emails.add(email.toLowerCase())
  }
  return people
}

/** Parse BOARD_INSTALLATIONS: `gabriel@tesla=<client_id>`. */
export function parseBoardInstallations(text, people) {
  const installations = new Map()
  const names = new Set()
  for (const entry of (text ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const [name, clientId, extra] = entry.split('=').map((part) => part.trim())
    const [person, machine, extraName] = (name ?? '').split('@')
    if (extra !== undefined || extraName !== undefined || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(person ?? '')
      || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(machine ?? '') || !/^[A-Za-z0-9._-]{1,128}$/.test(clientId ?? '')
      || !people.has(person))
      throw new TypeError(`BOARD_INSTALLATIONS entry is not person@machine=client_id for a configured person: ${name ?? ''}`)
    if (names.has(name) || installations.has(clientId)) throw new TypeError(`BOARD_INSTALLATIONS repeats ${name}`)
    names.add(name)
    installations.set(clientId, { name, person, machine, clientId })
  }
  return installations
}

/** Verify Cloudflare Access JWTs; identities and grants come only from signed claims. */
export function cloudflareAccess({ teamDomain, audience, people = new Map(), installations = new Map(), trialGate }) {
  if (typeof teamDomain !== 'string' || typeof audience !== 'string' || !audience.trim() || audience !== audience.trim())
    throw new TypeError('Cloudflare Access team domain and app audience are required')

  const team = new URL(teamDomain.includes('://') ? teamDomain : `https://${teamDomain}`)
  if (team.protocol !== 'https:' || !team.hostname.endsWith('.cloudflareaccess.com')
    || team.username || team.password || team.port || team.pathname !== '/' || team.search || team.hash)
    throw new TypeError('Cloudflare Access team domain must be an https://<team>.cloudflareaccess.com origin')

  const issuer = team.origin
  const issuerName = team.host.toLowerCase()
  const jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))

  const authenticate = async ({ headers }) => (await check(headers)).identity
  authenticate.diagnose = async (headers) => {
    const { identity, reason, from, claims } = await check(headers)
    return { from, verified: identity !== null, kind: identity?.kind ?? null, reason, claims }
  }
  // This binding is construction-only and cannot name any configured installation.
  // The trial application normally has its own audience; a deployment that shares one origin and
  // one Access application may opt into the same audience (`sharedAudience: true`) and separate the
  // subjects by signed `common_name` alone. The legacy verifier never accepts that common_name as
  // an installation, so the two subjects stay separate and neither branch falls back to the other.
  const sharedAudience = trialGate?.sharedAudience === true
  const gate = trialGate && typeof trialGate === 'object' && !Array.isArray(trialGate)
    && typeof trialGate.commonName === 'string' && trialGate.commonName.length > 0
    && typeof trialGate.audience === 'string' && trialGate.audience.length > 0
    && trialGate.audience === trialGate.audience.trim()
    && (sharedAudience ? trialGate.audience === audience : trialGate.audience !== audience)
    && (trialGate.sharedAudience === undefined || typeof trialGate.sharedAudience === 'boolean')
    && !installations.has(trialGate.commonName)
    && ![...installations.values()].some((entry) => entry.name === trialGate.commonName || entry.clientId === trialGate.commonName)
    ? { commonName: trialGate.commonName, audience: trialGate.audience } : null
  authenticate.checkTrialGate = async (headers) => {
    if (!gate || installations.has(gate.commonName)
      || [...installations.values()].some((entry) => entry.name === gate.commonName || entry.clientId === gate.commonName)) return null
    const assertion = headers.get('cf-access-jwt-assertion')
    if (!assertion || assertion.includes(',')) return null
    const verified = await verifyAssertion(assertion, gate.audience)
    if (!verified.payload || verified.payload.common_name !== gate.commonName) return null
    return { audience: gate.audience, expiresAt: verified.expiresAt }
  }
  return authenticate

  async function verifyAssertion(assertion, expectedAudience) {
    let payload
    try {
      ({ payload } = await jwtVerify(assertion, jwks, { issuer, audience: expectedAudience, algorithms: ['RS256'] }))
    } catch (error) {
      const invalidAssertion = error instanceof errors.JOSEError && [
        errors.JOSEAlgNotAllowed, errors.JOSENotSupported, errors.JWSInvalid,
        errors.JWSSignatureVerificationFailed, errors.JWTClaimValidationFailed, errors.JWTExpired,
        errors.JWTInvalid, errors.JWKSNoMatchingKey,
      ].some((ErrorType) => error instanceof ErrorType)
      if (invalidAssertion) return { reason: `invalid:${error.code ?? error.name}` }
      throw error
    }

    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    if (!aud.includes(expectedAudience)) return { reason: `aud:${aud.length}`, rejectedPayload: payload }
    if (payload.common_name !== undefined && aud.length !== 1) return { reason: `aud:${aud.length}`, rejectedPayload: payload }
    if (typeof payload.exp !== 'number' || payload.exp <= Date.now() / 1000) return { reason: 'expired', rejectedPayload: payload }
    return { payload, expiresAt: new Date(payload.exp * 1000) }
  }

  async function check(headers) {
    const { assertion, from } = accessAssertion(headers)
    const fail = (reason, payload) => ({ identity: null, reason, from, claims: payload ? Object.keys(payload).sort() : null })
    if (!assertion) return fail('no_assertion')
    const verified = await verifyAssertion(assertion, audience)
    if (!verified.payload) return fail(verified.reason, verified.rejectedPayload)
    const { payload, expiresAt } = verified

    if (payload.common_name !== undefined) {
      const installation = installations.get(payload.common_name)
      if (!installation) return fail('unknown_node', payload)
      const person = people.get(installation.person)
      if (!person) return fail('unknown_node_owner', payload)
      // An installation is a workflow of its person, never the person: its own principal, so the
      // board's actor for the person's login keeps kind person and its handle.
      const sub = installationSub(person.name, installation.machine)
      return { reason: null, from, claims: null, identity: markVerified({
        id: `oidc:${issuerName}:${sub}`,
        kind: 'workflow',
        handle: installation.name,
        expiresAt,
        facts: { issuer: 'oidc', iss: issuer, claims: { ...claimFacts(payload), sub, email: person.email, person: person.name } },
      }) }
    }

    if (!validName(payload.sub) || !validEmail(payload.email)) return fail('person_claims', payload)
    const configured = [...people.values()].find((person) => person.email.toLowerCase() === payload.email.toLowerCase())
    const userId = configured?.name ?? userIdForEmail(payload.email)
    if (!userId || userId.length > 180) return fail('person_id_invalid', payload)
    return { reason: null, from, claims: null, identity: markVerified({
      id: `oidc:${issuerName}:${encodeURIComponent(userId)}`,
      kind: 'person',
      handle: configured?.name ?? payload.email.slice(0, 64),
      expiresAt,
      facts: { issuer: 'oidc', iss: issuer, claims: { ...claimFacts(payload), email: payload.email, sub: payload.sub } },
    }) }
  }
}
