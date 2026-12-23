import { createLocalJWKSet, errors, jwtVerify } from 'jose'
import { parseBoardScopes } from './board-operations.mjs'

// Verificador del token de acceso de Caverna (CT-CAVERNA-14, RFC 9068, perfil del
// contrato candidato `caverna-oidc-candidate.openapi.json`).
//
// Deliberadamente no decide admisión por sí solo: no escribe ACL, no mapea personas ni
// instalaciones y no concede permisos. Recibe `issuer`, `jwksUri`, `audience`, `tenant` y
// `clientId` por configuración, así que mover el emisor candidato es cambiar refs y no código.
// No consulta Cloudflare Access. Verificar un token no concede acceso ni crea una
// identidad en Board; la admisión y los grants siguen en Board.
//
// Este módulo reemplaza a los dos intentos previos (`ff90077c` con JWKS local fijado y
// `ec5ad482` `oidc-bank.mjs`): ninguno refresca el JWKS ante un `kid` nuevo, que CT-CAVERNA-14
// exige, y ninguno devuelve un código de diagnóstico. Se mantiene uno solo para no dejar dos
// verificadores en paralelo.

const BEARER = /^Bearer ([^\s,]+)$/i
const MAX_LIFETIME_SECONDS = 299
const MAX_TOKEN_LENGTH = 8192
const MAX_JWKS_KEYS = 64
const PRIVATE_JWK_MEMBERS = ['d', 'k', 'p', 'q', 'dp', 'dq', 'qi', 'oth']
const CODES = new Set([
  'missing_bearer', 'malformed_bearer', 'malformed', 'algorithm', 'signature', 'issuer',
  'audience', 'token_type', 'tenant', 'client_id', 'claims', 'lifetime', 'not_yet_valid',
  'expired', 'unknown_kid', 'jwks_unavailable', 'jwks_invalid', 'unverifiable',
])

const opaque = (value) => typeof value === 'string' && value.length > 0 && value === value.trim()
const reject = (code) => ({ identity: null, code })
const typed = (code) => Object.assign(new Error(code), { code })
const isLoopback = (hostname) => hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'

function absoluteUrl(value, name) {
  let url
  try { url = new URL(value) } catch { throw new TypeError(`${name} must be an absolute URL`) }
  if (url.username || url.password || url.search || url.hash) throw new TypeError(`${name} must not carry credentials, query or fragment`)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname)))
    throw new TypeError(`${name} must be https (http is allowed only on loopback, for the bank)`)
  return url
}

/** The issuer is canonical: no trailing slash, no `//`, `/./` or `/../` in its prefix (CT-CAVERNA-14). */
function canonicalIssuer(value) {
  if (!opaque(value)) throw new TypeError('issuer must be a non-empty trimmed string')
  const url = absoluteUrl(value, 'issuer')
  const path = url.pathname
  if (path !== '/' && (path.endsWith('/') || path.includes('//') || /(^|\/)\.\.?(\/|$)/.test(path)))
    throw new TypeError('issuer path is not canonical')
  const canonical = url.origin + (path === '/' ? '' : path)
  if (canonical !== value) throw new TypeError('issuer is not canonical')
  return { issuer: canonical, origin: url.origin, prefix: path === '/' ? '/' : `${path}/` }
}

/** A public RSA signing key set: structured as Caverna publishes it, never a private JWKS. */
function validateJwks(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.keys)
    || body.keys.length === 0 || body.keys.length > MAX_JWKS_KEYS)
    throw typed('jwks_invalid')
  const kids = new Set()
  return body.keys.map((key) => {
    if (!key || typeof key !== 'object' || Array.isArray(key)) throw typed('jwks_invalid')
    if (key.kty !== 'RSA') throw typed('jwks_invalid')
    if (key.use !== undefined && key.use !== 'sig') throw typed('jwks_invalid')
    if (key.alg !== undefined && key.alg !== 'RS256') throw typed('jwks_invalid')
    if (!opaque(key.kid) || key.kid.length > 256) throw typed('jwks_invalid')
    if (PRIVATE_JWK_MEMBERS.some((name) => name in key)) throw typed('jwks_invalid')
    if (kids.has(key.kid)) throw typed('jwks_invalid')
    kids.add(key.kid)
    return key
  })
}

/**
 * Cached JWKS with one forced refresh per cooldown, so an unknown `kid` costs at most one
 * fetch per window and a repeated one cannot stampede the issuer.
 */
function createJwksSource({ jwksUri, fetchImpl, clock, maxAgeMs, cooldownMs }) {
  const stats = { fetches: 0, lastFetchAt: null }
  let cached = null
  let inflight = null
  let lastForcedAt = -Infinity

  async function fetchKeys() {
    let response
    try {
      response = await fetchImpl(jwksUri, { headers: { accept: 'application/json' }, redirect: 'error' })
    } catch { throw typed('jwks_unavailable') }
    if (!response || !response.ok) throw typed('jwks_unavailable')
    let body
    try { body = await response.json() } catch { throw typed('jwks_invalid') }
    const keys = validateJwks(body)
    stats.fetches += 1
    stats.lastFetchAt = clock()
    cached = { keys, fetchedAt: clock() }
    return cached
  }

  const load = () => {
    if (!inflight) inflight = fetchKeys().finally(() => { inflight = null })
    return inflight
  }

  return {
    stats,
    ageMs: () => (cached ? clock() - cached.fetchedAt : null),
    hasCache: () => cached !== null,
    async keys({ force = false } = {}) {
      const now = clock()
      const fresh = cached !== null && now - cached.fetchedAt < maxAgeMs
      if (fresh && !force) return cached.keys
      if (force) {
        if (cached !== null && now - lastForcedAt < cooldownMs) return cached.keys
        lastForcedAt = now
      }
      try { return (await load()).keys } catch (error) {
        // A failed refresh keeps serving the last verified set; the caller then rejects.
        if (cached !== null) return cached.keys
        throw error
      }
    },
  }
}

function codeFor(error) {
  if (typeof error?.code === 'string' && CODES.has(error.code)) return error.code
  if (error instanceof errors.JWKSNoMatchingKey) return 'unknown_kid'
  if (error instanceof errors.JWTExpired) return 'expired'
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.claim === 'iss') return 'issuer'
    if (error.claim === 'aud') return 'audience'
    return 'claims'
  }
  if (error instanceof errors.JOSEAlgNotAllowed || error instanceof errors.JOSENotSupported) return 'algorithm'
  if (error instanceof errors.JWSSignatureVerificationFailed) return 'signature'
  if (error instanceof errors.JWSInvalid || error instanceof errors.JWTInvalid) return 'malformed'
  if (error instanceof errors.JWKInvalid || error instanceof errors.JWKSInvalid) return 'jwks_invalid'
  return 'unverifiable'
}

export function createCavernaBearerVerifier({
  issuer, jwksUri, audience, tenant, clientId, exactScope,
  fetch: fetchImpl = globalThis.fetch, clock = Date.now,
  jwksMaxAgeMs = 300_000, jwksRefreshCooldownMs = 5_000,
} = {}) {
  if (exactScope !== undefined && !['user', 'membership:write', 'board', 'board-device'].includes(exactScope))
    throw new TypeError('unsupported scope profile')
  const { issuer: canonical, origin, prefix } = canonicalIssuer(issuer)
  for (const [name, value] of [['audience', audience], ['tenant', tenant], ['clientId', clientId]]) {
    if (!opaque(value)) throw new TypeError(`${name} must be a non-empty trimmed string`)
  }
  // CT-CAVERNA-14: one exact audience string, never an array and never a trailing slash.
  if (audience !== '/' && audience.endsWith('/')) throw new TypeError('audience must not end with a slash')
  const jwks = absoluteUrl(jwksUri, 'jwksUri')
  const jwksPath = jwks.pathname
  if (jwks.origin !== origin || !(prefix === '/' ? jwksPath.startsWith('/') : jwksPath.startsWith(prefix)))
    throw new TypeError('jwksUri must be published under the issuer')
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch must be a function')
  if (!Number.isInteger(jwksMaxAgeMs) || jwksMaxAgeMs < 0) throw new TypeError('jwksMaxAgeMs must be a non-negative integer')
  if (!Number.isInteger(jwksRefreshCooldownMs) || jwksRefreshCooldownMs < 0)
    throw new TypeError('jwksRefreshCooldownMs must be a non-negative integer')

  const source = createJwksSource({
    jwksUri: jwks.href, fetchImpl, clock, maxAgeMs: jwksMaxAgeMs, cooldownMs: jwksRefreshCooldownMs,
  })
  let local = { keys: null, set: null }
  const keySet = (keys) => {
    if (local.keys !== keys) local = { keys, set: createLocalJWKSet({ keys }) }
    return local.set
  }
  const options = {
    issuer: canonical, audience, algorithms: ['RS256'],
    requiredClaims: [
      'iss', 'aud', 'sub', 'iat', 'exp', 'jti', 'client_id', 'tenant',
      ...(exactScope === 'user' ? ['scope']
        : exactScope === 'membership:write' || exactScope === 'board-device' ? ['scope', 'device']
          : exactScope === 'board' ? ['scope'] : ['device']),
    ],
  }

  function assertProfile(payload, protectedHeader, now) {
    if (protectedHeader.typ !== 'at+jwt') throw typed('token_type')
    // jwtVerify already enforces `aud` presence; the profile requires one exact string.
    if (typeof payload.aud !== 'string' || payload.aud !== audience) throw typed('audience')
    if (payload.iss !== canonical) throw typed('issuer')
    if (payload.tenant !== tenant) throw typed('tenant')
    if (payload.client_id !== clientId) throw typed('client_id')
    if (!opaque(payload.sub) || !opaque(payload.jti)) throw typed('claims')
    if (exactScope === 'user') {
      if (payload.scope !== 'user' || (payload.device !== undefined && !opaque(payload.device))) throw typed('claims')
    } else if (exactScope === 'membership:write') {
      if (payload.scope !== 'membership:write' || !opaque(payload.device)) throw typed('claims')
    } else if (exactScope === 'board') {
      if (!parseBoardScopes(payload.scope) || (payload.device !== undefined && !opaque(payload.device))) throw typed('claims')
    } else if (exactScope === 'board-device') {
      if (!parseBoardScopes(payload.scope) || !opaque(payload.device)) throw typed('claims')
    } else if (!opaque(payload.device)) throw typed('claims')
    if (!Number.isInteger(payload.iat) || !Number.isInteger(payload.exp)) throw typed('claims')
    if (payload.exp - payload.iat < 1 || payload.exp - payload.iat > MAX_LIFETIME_SECONDS) throw typed('lifetime')
    if (payload.iat > now) throw typed('not_yet_valid')
  }

  async function verifyWith(token, set, now) {
    const { payload, protectedHeader } = await jwtVerify(token, set, { ...options, currentDate: new Date(now * 1000) })
    assertProfile(payload, protectedHeader, now)
    return {
      issuer: canonical, tenant, audience, clientId, scope: payload.scope,
      sub: payload.sub, device: payload.device, jti: payload.jti,
      expiresAt: new Date(payload.exp * 1000),
    }
  }

  async function check(headers) {
    const authorization = typeof headers?.get === 'function' ? headers.get('authorization') : null
    if (authorization === null || authorization === undefined || authorization === '') return reject('missing_bearer')
    if (typeof authorization !== 'string') return reject('malformed_bearer')
    const match = BEARER.exec(authorization)
    if (!match || match[1].length > MAX_TOKEN_LENGTH) return reject('malformed_bearer')
    const token = match[1]
    const now = Math.floor(clock() / 1000)
    try {
      return { identity: await verifyWith(token, keySet(await source.keys()), now), code: null }
    } catch (error) {
      if (!(error instanceof errors.JWKSNoMatchingKey)) return { identity: null, code: codeFor(error) }
    }
    // CT-CAVERNA-14: with an unknown `kid`, refresh the JWKS once and retry. No second refresh.
    try {
      return { identity: await verifyWith(token, keySet(await source.keys({ force: true })), now), code: null }
    } catch (error) {
      return { identity: null, code: codeFor(error) }
    }
  }

  return {
    /** @returns {Promise<{identity: object|null, code: string|null}>} */
    check,
    /** Identity or null; the caller decides the HTTP answer. */
    verify: async (headers) => (await check(headers)).identity,
    /**
     * Non-sensitive diagnostic: an outcome code and key-set counters. It never echoes the
     * token, its `kid`, its claims or any issuer-supplied string.
     */
    diagnose: async (headers) => {
      const { identity, code } = await check(headers)
      return { accepted: identity !== null, code, keys: { fetches: source.stats.fetches, ageMs: source.ageMs() } }
    },
    /** Test/bank counters; not part of the identity decision. */
    stats: source.stats,
    issuer: canonical,
    jwksUri: jwks.href,
  }
}
