// RFC 9449 DPoP proof verification shared by the personal Caverna lane and the
// opt-in membership photo receiver. It verifies a proof against the token's
// cnf.jkt and the configured request method/URI; it never decides admission.
import { createHash, timingSafeEqual } from 'node:crypto'
import { calculateJwkThumbprint, decodeProtectedHeader, jwtVerify } from 'jose'

const DPOP_TYP = 'dpop+jwt'
const DPOP_ALGORITHMS = ['ES256', 'EdDSA']
const DPOP_ALGORITHM_SET = new Set(DPOP_ALGORITHMS)
const DPOP_MAX_IAT_SKEW_SECONDS = 60
const DPOP_REPLAY_TTL_MS = 2 * DPOP_MAX_IAT_SKEW_SECONDS * 1000
const DPOP_REPLAY_MAX_ENTRIES = 10_000
const DPOP_JKT = /^[A-Za-z0-9_-]{43}$/
const PRIVATE_JWK_MEMBERS = ['d', 'k', 'p', 'q', 'dp', 'dq', 'qi', 'oth']

const nonEmpty = (value) => typeof value === 'string' && value.length > 0 && value === value.trim()
const sha256Base64url = (value) => createHash('sha256').update(value).digest('base64url')

export function cnfOf(payload) {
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

export function targetUri(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.username || url.password) return null
  url.hash = ''
  url.search = ''
  return url.href
}

export async function verifyDpopProof({ proof, token, method, url, expectedJkt, nowMs, replay }) {
  if (typeof proof !== 'string' || proof.length === 0 || proof.length > 16 * 1024) return false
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
