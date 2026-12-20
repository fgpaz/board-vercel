import { createHash, timingSafeEqual } from 'node:crypto'
import { calculateJwkThumbprint, decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose'
import { markVerified } from '@vercel/board/local-server'
import { installationSub } from './access.mjs'
import { deviceBindings, deviceOperation } from './caverna-installations.mjs'
import { createCavernaBearerVerifier } from './caverna-token.mjs'

const AUTH_SCHEME = /^([A-Za-z]+) ([^\s,]+)$/
const MAX_TOKEN_LENGTH = 8192
const MAX_DPOP_PROOF_LENGTH = 16 * 1024
const DPOP_TYP = 'dpop+jwt'
const DPOP_ALGORITHMS = ['ES256', 'EdDSA']
const DPOP_ALGORITHM_SET = new Set(DPOP_ALGORITHMS)
const DPOP_MAX_IAT_SKEW_SECONDS = 60
const DPOP_REPLAY_TTL_MS = 2 * DPOP_MAX_IAT_SKEW_SECONDS * 1000
const DPOP_REPLAY_MAX_ENTRIES = 10_000
const DPOP_JKT = /^[A-Za-z0-9_-]{43}$/
const PRIVATE_JWK_MEMBERS = ['d', 'k', 'p', 'q', 'dp', 'dq', 'qi', 'oth']

// The personal lane is a person delegation through caverna-executor. The device
// client is a separate team/node identity and must never be configured as its
// person client, even if a future operator tries to alias them.
export const CAVERNA_DEVICE_CLIENT_ID = 'mi-mcp-dispositivo'

const nonEmpty = (value) => typeof value === 'string' && value.length > 0 && value === value.trim()
const sha256Base64url = (value) => createHash('sha256').update(value).digest('base64url')

function cnfOf(payload) {
  if (!payload || typeof payload !== 'object' || !Object.hasOwn(payload, 'cnf')) return { bound: false, jkt: null }
  const cnf = payload.cnf
  if (!cnf || typeof cnf !== 'object' || Array.isArray(cnf) || !nonEmpty(cnf.jkt) || !DPOP_JKT.test(cnf.jkt))
    return { bound: true, jkt: null }
  return { bound: true, jkt: cnf.jkt }
}

function dpopPublicJwk(alg, jwk) {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return null
  if (PRIVATE_JWK_MEMBERS.some((name) => name in jwk)) return null
  if (jwk.use !== undefined && jwk.use !== 'sig') return null
  if (jwk.alg !== undefined && jwk.alg !== alg) return null
  if (alg === 'ES256') {
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') return null
  } else if (alg === 'EdDSA') {
    if (jwk.kty !== 'OKP' || !['Ed25519', 'Ed448'].includes(jwk.crv) || typeof jwk.x !== 'string') return null
  } else return null
  return jwk
}

function targetUri(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.username || url.password) return null
  url.hash = ''
  url.search = ''
  return url.href
}

async function verifyDpopProof({ proof, token, method, url, expectedJkt, nowMs, replay }) {
  if (typeof proof !== 'string' || proof.length === 0 || proof.length > MAX_DPOP_PROOF_LENGTH) return false
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(proof)) return false
  let header
  try { header = decodeProtectedHeader(proof) } catch { return false }
  if (!header || header.typ !== DPOP_TYP || !DPOP_ALGORITHM_SET.has(header.alg)) return false
  const jwk = dpopPublicJwk(header.alg, header.jwk)
  if (!jwk) return false

  let thumbprint
  try { thumbprint = await calculateJwkThumbprint(jwk, 'sha256') } catch { return false }
  const expectedBytes = Buffer.from(expectedJkt)
  const actualBytes = Buffer.from(thumbprint)
  if (expectedBytes.length !== actualBytes.length || !timingSafeEqual(expectedBytes, actualBytes)) return false

  let verified
  try {
    verified = await jwtVerify(proof, jwk, {
      algorithms: DPOP_ALGORITHMS,
      typ: DPOP_TYP,
      currentDate: new Date(nowMs),
    })
  } catch { return false }
  const { payload, protectedHeader } = verified
  if (protectedHeader.typ !== DPOP_TYP || protectedHeader.alg !== header.alg) return false
  if (typeof payload.htm !== 'string' || payload.htm !== method) return false
  const expectedHtu = targetUri(url)
  const proofHtu = targetUri(payload.htu)
  if (!expectedHtu || !proofHtu || expectedHtu !== proofHtu) return false
  if (!Number.isSafeInteger(payload.iat)) return false
  const now = Math.floor(nowMs / 1000)
  if (Math.abs(now - payload.iat) > DPOP_MAX_IAT_SKEW_SECONDS) return false
  if (!nonEmpty(payload.jti) || payload.jti.length > 256) return false
  if (typeof payload.ath !== 'string') return false
  const expectedAth = Buffer.from(sha256Base64url(token))
  const actualAth = Buffer.from(payload.ath)
  if (expectedAth.length !== actualAth.length || !timingSafeEqual(expectedAth, actualAth)) return false

  // Check and record atomically after all awaits, so a concurrent replay cannot slip through.
  for (const [key, expiresAt] of replay) {
    if (expiresAt <= nowMs) replay.delete(key)
  }
  const replayKey = `${expectedJkt}\u0000${payload.jti}`
  if (replay.has(replayKey)) return false
  if (replay.size >= DPOP_REPLAY_MAX_ENTRIES) {
    const oldest = replay.keys().next().value
    if (oldest !== undefined) replay.delete(oldest)
  }
  replay.set(replayKey, nowMs + DPOP_REPLAY_TTL_MS)
  return true
}

// This catalog is deployment-owned; neither token claims nor a photo can create an alias.
export function cavernaApiAuth({ env, access, custody, teamDomain, people, installations = new Map(), fetch: fetchImpl, clock = Date.now }) {
  const mode = env.BOARD_CAVERNA_API ?? 'off'
  if (!['off', 'on'].includes(mode)) throw new TypeError('BOARD_CAVERNA_API is off or on')
  if (mode === 'off') return async (request) => request.headers.has('authorization') ? null : access(request)
  if (typeof custody?.resolveCavernaSubject !== 'function') throw new TypeError('Caverna API requires membership photo')
  const issuer = new URL(teamDomain.includes('://') ? teamDomain : `https://${teamDomain}`).origin
  const bindings = new Map()
  const names = new Set()
  for (const entry of (env.BOARD_CAVERNA_PERSON_BINDINGS ?? '').split(',').map((v) => v.trim()).filter(Boolean)) {
    const [sub, name, extra] = entry.split('=').map((v) => v.trim())
    if (!sub || extra !== undefined || !people.has(name) || bindings.has(sub) || names.has(name))
      throw new TypeError('invalid or ambiguous BOARD_CAVERNA_PERSON_BINDINGS')
    bindings.set(sub, name)
    names.add(name)
  }
  if (!bindings.size) throw new TypeError('BOARD_CAVERNA_PERSON_BINDINGS is required')
  if (env.BOARD_CAVERNA_API_CLIENT_ID === CAVERNA_DEVICE_CLIENT_ID)
    throw new TypeError('BOARD_CAVERNA_API_CLIENT_ID must name the person client, not mi-mcp-dispositivo')
  const devices = deviceBindings(env.BOARD_CAVERNA_DEVICE_BINDINGS, installations)
  const config = {
    issuer: env.BOARD_CAVERNA_API_ISSUER, jwksUri: env.BOARD_CAVERNA_API_JWKS_URI,
    audience: env.BOARD_CAVERNA_API_AUDIENCE, tenant: env.BOARD_CAVERNA_API_TENANT,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }), clock,
  }
  const verifier = createCavernaBearerVerifier({ ...config, clientId: env.BOARD_CAVERNA_API_CLIENT_ID, exactScope: 'user' })
  const deviceVerifier = devices.size && createCavernaBearerVerifier({ ...config, clientId: CAVERNA_DEVICE_CLIENT_ID })
  const replay = new Map()
  return async (request) => {
    const headers = request?.headers
    if (!headers || typeof headers.has !== 'function' || !headers.has('authorization')) return access(request)
    const authorization = headers.get('authorization')
    if (typeof authorization !== 'string' || authorization.length === 0) return null
    const match = AUTH_SCHEME.exec(authorization)
    if (!match) return null
    const scheme = match[1].toLowerCase()
    const token = match[2]
    if (token.length > MAX_TOKEN_LENGTH || (scheme !== 'bearer' && scheme !== 'dpop')) return null

    let verifiedHeaders = headers
    if (scheme === 'dpop') {
      verifiedHeaders = new Headers(headers)
      verifiedHeaders.set('authorization', `Bearer ${token}`)
    }
    // Unverified client_id selects one verifier only. The verifier independently checks it.
    let payload
    try { payload = decodeJwt(token) } catch { return null }
    const isDevice = payload.client_id === CAVERNA_DEVICE_CLIENT_ID
    if (isDevice && (!deviceVerifier || scheme !== 'dpop')) return null
    const verified = await (isDevice ? deviceVerifier : verifier).check(verifiedHeaders)
    if (!verified.identity) return null
    const cnf = cnfOf(payload)
    if (scheme === 'bearer') {
      // A token bound to a key (cnf.jkt) is never accepted as a bearer token.
      if (cnf.bound) return null
    } else {
      if (!cnf.jkt) return null
      if (typeof request.method !== 'string' || typeof request.url !== 'string') return null
      const proof = headers.get('dpop')
      const valid = await verifyDpopProof({
        proof, token, method: request.method, url: request.url,
        expectedJkt: cnf.jkt, nowMs: clock(), replay,
      })
      if (!valid) return null
    }

    const identity = verified.identity
    let binding
    try { binding = custody.resolveCavernaSubject({ tenant: identity.tenant, subject: identity.sub }) } catch { return null }
    if (binding?.access?.iss !== issuer) return null
    const name = bindings.get(binding.access.sub)
    const person = people.get(name)
    if (!person) return null
    if (isDevice) {
      const entry = devices.get(identity.device)
      if (!entry || entry.subject !== identity.sub || entry.jkt !== cnf.jkt || entry.node.person !== name
        || !deviceOperation(request.method, targetUri(request.url), payload.scope, identity.audience)) return null
      const sub = installationSub(name, entry.node.machine)
      return markVerified({
        id: `oidc:${new URL(issuer).host.toLowerCase()}:${sub}`,
        kind: 'workflow', handle: entry.node.name, expiresAt: identity.expiresAt,
        facts: { issuer: 'oidc', iss: issuer, claims: { sub, email: person.email, person: name }, cavernaBearer: true },
      })
    }
    return markVerified({
      id: `oidc:${new URL(issuer).host.toLowerCase()}:${encodeURIComponent(name)}`,
      kind: 'person', handle: name, expiresAt: identity.expiresAt,
      facts: { issuer: 'oidc', iss: issuer, claims: { sub: binding.access.sub }, cavernaBearer: true },
    })
  }
}
