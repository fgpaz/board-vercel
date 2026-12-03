// D2 request verification at the frontier the request really crosses (#6280).
//
// Nothing here reads the clock, the registry, Access or the network: the caller passes
// explicit facts (door admitted, origin/AUD configured, fresh registry tuple with its key
// and the exact D1 principal) and the request as IncomingMessage saw it, before parsing.
// This module is a closed-by-default function: no fact, no acceptance.
//
// The proof is one compact JWS in `X-Board-Node-Proof`, verified over the literal bytes
// that arrived. Its payload never grants a principal or a permission; the principal comes
// from the D1 correspondence the facts carry. Success returns the verified request bytes
// and that principal, so a later adapter can apply Board ACL; this module applies nothing.
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'

export const PROOF_HEADER = 'x-board-node-proof'
export const PROOF_TYP = 'babel-board-d2+jws'
export const PROOF_VERSION = 1
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024

/** The one media type this minimum admits, exactly as written in the vector. */
export const APPLICATION_JSON = 'application/json'

/** The bank configures at most the two routes of the vector; a longer list is a mistake. */
export const MAX_ROUTES = 2

/** Headers that may ride along this minimum and never decide actor, profile or effect. */
const TRANSPORT_HEADERS = new Set(['host', 'accept', 'content-type', 'content-length', 'connection', 'accept-encoding', 'user-agent'])

/** Headers whose mere presence denies: they would change actor, profile, bearer or forwarding. */
const FORBIDDEN_HEADER = /^(authorization|cookie|cf-access-jwt-assertion|x-board-|x-forwarded-|forwarded|proxy-authorization|x-real-ip|cf-connecting-ip|x-request-)/

/** UTF-8 only: invalid sequences deny, and a BOM is kept so strict JSON rejects it. */
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const PAYLOAD_MEMBERS = ['v', 'tenant', 'node', 'origin', 'aud', 'method', 'target', 'body_sha256', 'accept', 'content_type', 'profile', 'iat', 'nonce']
const HEADER_MEMBERS = ['alg', 'typ', 'kid']
const HEX64 = /^[0-9a-f]{64}$/
const NONCE = /^[0-9a-f]{32}$/
const B64URL = /^[A-Za-z0-9_-]+$/

const deny = (code, detail) => ({ ok: false, code, ...(detail === undefined ? {} : { detail }) })
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNonEmptyString = (value) => typeof value === 'string' && value.length > 0
const isInteger = (value) => Number.isSafeInteger(value)

/** Strict RFC 4648 base64url: no padding, no foreign characters, canonical trailing bits. */
function base64urlBytes(segment) {
  if (!B64URL.test(segment) || segment.length % 4 === 1) return null
  const bytes = Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
  return bytes.toString('base64url') === segment ? bytes : null
}

/**
 * Strict JSON, because `JSON.parse` silently keeps the last duplicate member and would
 * accept a payload two readers disagree about. Rejects duplicates, unknown escapes,
 * non-finite numbers, trailing data and control characters in strings.
 */
export function parseStrictJson(text) {
  let at = 0
  const fail = (why) => { throw new SyntaxError(`${why} at ${at}`) }
  const readString = () => {
    if (text[at] !== '"') fail('string expected')
    at += 1
    let out = ''
    while (at < text.length) {
      const char = text[at]
      if (char === '"') { at += 1; return out }
      if (char < ' ') fail('control character in string')
      if (char === '\\') {
        const escape = text[at + 1]
        at += 2
        if (escape === '"' || escape === '\\' || escape === '/') out += escape
        else if (escape === 'b') out += '\b'
        else if (escape === 'f') out += '\f'
        else if (escape === 'n') out += '\n'
        else if (escape === 'r') out += '\r'
        else if (escape === 't') out += '\t'
        else if (escape === 'u') {
          const hex = text.slice(at, at + 4)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('unicode escape')
          out += String.fromCharCode(Number.parseInt(hex, 16))
          at += 4
        } else fail('escape')
        continue
      }
      out += char
      at += 1
    }
    return fail('unterminated string')
  }
  const readValue = () => {
    const char = text[at]
    if (char === '{') {
      at += 1
      const members = new Map()
      while (true) {
        while (text[at] === ' ') at += 1
        if (text[at] === '}') { at += 1; break }
        if (members.size) {
          if (text[at] !== ',') fail('comma expected')
          at += 1
          while (text[at] === ' ') at += 1
          if (text[at] === '}') fail('trailing comma')
        } else if (text[at] === ',') fail('leading comma')
        const key = readString()
        while (text[at] === ' ') at += 1
        if (text[at] !== ':') fail('colon expected')
        at += 1
        while (text[at] === ' ') at += 1
        if (members.has(key)) fail(`duplicate member ${key}`)
        members.set(key, readValue())
        while (text[at] === ' ') at += 1
      }
      return Object.fromEntries(members)
    }
    if (char === '[') {
      at += 1
      const items = []
      while (true) {
        while (text[at] === ' ') at += 1
        if (text[at] === ']') { at += 1; break }
        if (items.length) {
          if (text[at] !== ',') fail('comma expected')
          at += 1
          while (text[at] === ' ') at += 1
          if (text[at] === ']') fail('trailing comma')
        } else if (text[at] === ',') fail('leading comma')
        items.push(readValue())
        while (text[at] === ' ') at += 1
      }
      return items
    }
    if (char === '"') return readString()
    for (const [literal, value] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(literal, at)) { at += literal.length; return value }
    }
    const match = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(at))
    if (!match) return fail('value expected')
    at += match[0].length
    const number = Number(match[0])
    if (!Number.isFinite(number)) fail('number')
    return number
  }
  const value = readValue()
  while (text[at] === ' ') at += 1
  if (at !== text.length) fail('trailing data')
  return value
}

/** Read the request exactly as it arrived: raw target, raw headers, bounded body, once. */
export async function collectRequest(incoming, { maxBodyBytes = DEFAULT_MAX_BODY_BYTES } = {}) {
  if (!isInteger(maxBodyBytes) || maxBodyBytes < 0) throw new TypeError('maxBodyBytes is a non-negative integer')
  const request = {
    method: incoming.method,
    target: incoming.url,
    rawHeaders: Array.isArray(incoming.rawHeaders) ? [...incoming.rawHeaders] : null,
    body: null,
  }
  const chunks = []
  let size = 0
  for await (const chunk of incoming) {
    size += chunk.length
    if (size > maxBodyBytes) {
      incoming.destroy()
      return deny('body_too_large')
    }
    chunks.push(chunk)
  }
  request.body = Buffer.concat(chunks, size)
  return { ok: true, request }
}

/** Lowercased header name → every value that arrived under it, in arrival order. */
function headerMap(rawHeaders) {
  if (!Array.isArray(rawHeaders) || rawHeaders.length % 2 !== 0) return null
  const headers = new Map()
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index]
    const value = rawHeaders[index + 1]
    if (typeof name !== 'string' || typeof value !== 'string' || name.length === 0) return null
    const key = name.toLowerCase()
    if (headers.has(key)) headers.get(key).push(value)
    else headers.set(key, [value])
  }
  return headers
}

function checkFacts(facts) {
  if (!isPlainObject(facts)) return deny('facts_absent')
  const { access, destination, registry, now, scope } = facts
  if (!isPlainObject(access) || access.admitted !== true) return deny('door_not_admitted')
  if (!isPlainObject(destination) || !isNonEmptyString(destination.origin) || !isNonEmptyString(destination.aud))
    return deny('destination_not_configured')
  if (!isNonEmptyString(scope)) return deny('scope_absent')
  if (!isInteger(now) || now <= 0) return deny('clock_absent')
  if (!isPlainObject(registry)) return deny('registry_absent')
  if (registry.active !== true) return deny('key_inactive')
  if (!isNonEmptyString(registry.tenant) || !isNonEmptyString(registry.node) || !isNonEmptyString(registry.kid))
    return deny('registry_incomplete')
  if (!isNonEmptyString(registry.principal)) return deny('principal_absent')
  if (!isInteger(registry.observedAt) || !isInteger(registry.validUntil)) return deny('registry_incomplete')
  if (registry.observedAt > now) return deny('registry_not_yet_valid')
  if (registry.validUntil < now) return deny('registry_stale')
  const publicKey = registry.publicKey
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) return deny('registry_key_invalid')
  return null
}

function checkHeaders(headers, limits) {
  for (const [name, values] of headers) {
    if (name === PROOF_HEADER) {
      if (values.length !== 1) return deny('proof_header_duplicated')
      continue
    }
    if (FORBIDDEN_HEADER.test(name)) return deny('header_not_authorized', name)
    if (!TRANSPORT_HEADERS.has(name)) return deny('header_unknown', name)
    if (values.length !== 1) return deny('header_duplicated', name)
  }
  if (limits.allowedHeaders) {
    for (const name of headers.keys()) {
      if (name !== PROOF_HEADER && !limits.allowedHeaders.includes(name)) return deny('header_not_authorized', name)
    }
  }
  const single = (name) => (headers.has(name) ? headers.get(name)[0] : null)
  return { accept: single('accept'), contentType: single('content-type'), contentLength: single('content-length') }
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Verify one request against explicit facts. Returns `{ ok: true, verified }` with the
 * literal bytes and the D1 principal, or `{ ok: false, code }` and no effect.
 */
export function verifyRequest({ request, facts, limits = {} } = {}) {
  const maxBodyBytes = limits.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const iatWindowSeconds = limits.iatWindowSeconds
  const clockSkewSeconds = limits.clockSkewSeconds ?? 0
  if (!isInteger(iatWindowSeconds) || iatWindowSeconds <= 0) return deny('limits_absent')
  if (!isInteger(clockSkewSeconds) || clockSkewSeconds < 0) return deny('limits_absent')
  if (!isInteger(maxBodyBytes) || maxBodyBytes < 0) return deny('limits_absent')
  // Routes come from the bank's configuration, never from the request. No list, an empty
  // list, a non-list or more routes than the bank serves denies before anything is consumed.
  if (!Array.isArray(limits.routes) || limits.routes.length === 0 || !limits.routes.every(isNonEmptyString))
    return deny('limits_absent')
  if (limits.routes.length > MAX_ROUTES) return deny('routes_exceeded')

  const factsDenial = checkFacts(facts)
  if (factsDenial) return factsDenial
  if (!isPlainObject(request)) return deny('request_absent')
  const { method, target, rawHeaders, body } = request
  if (!isNonEmptyString(method) || !isNonEmptyString(target)) return deny('request_line_absent')
  if (!Buffer.isBuffer(body)) return deny('body_absent')
  if (body.length > maxBodyBytes) return deny('body_too_large')

  const headers = headerMap(rawHeaders)
  if (!headers) return deny('headers_unreadable')
  const parsed = checkHeaders(headers, limits)
  if (parsed.ok === false) return parsed
  const proofValues = headers.get(PROOF_HEADER)
  if (!proofValues) return deny('proof_absent')
  const contentLength = parsed.contentLength
  if (contentLength !== null && contentLength !== String(body.length)) return deny('content_length_mismatch')

  const segments = proofValues[0].split('.')
  if (segments.length !== 3) return deny('proof_malformed')
  const headerBytes = base64urlBytes(segments[0])
  const payloadBytes = base64urlBytes(segments[1])
  const signatureBytes = base64urlBytes(segments[2])
  if (!headerBytes || !payloadBytes || !signatureBytes) return deny('proof_malformed')
  if (signatureBytes.length !== 64) return deny('proof_malformed')

  let protectedHeader
  let payload
  try {
    // Decode the literal segments as strict UTF-8; a BOM is not normalized away.
    protectedHeader = parseStrictJson(STRICT_UTF8.decode(headerBytes))
    payload = parseStrictJson(STRICT_UTF8.decode(payloadBytes))
  } catch {
    return deny('proof_malformed')
  }
  if (!isPlainObject(protectedHeader) || !isPlainObject(payload)) return deny('proof_malformed')
  const headerMembers = Object.keys(protectedHeader)
  if (headerMembers.length !== HEADER_MEMBERS.length || !HEADER_MEMBERS.every((name) => headerMembers.includes(name)))
    return deny('proof_header_members')
  if (protectedHeader.alg !== 'EdDSA') return deny('proof_algorithm')
  if (protectedHeader.typ !== PROOF_TYP) return deny('proof_type')
  if (typeof protectedHeader.kid !== 'string' || !HEX64.test(protectedHeader.kid)) return deny('proof_kid')

  const payloadMembers = Object.keys(payload)
  if (payloadMembers.length !== PAYLOAD_MEMBERS.length || !PAYLOAD_MEMBERS.every((name) => payloadMembers.includes(name)))
    return deny('payload_members')

  const registry = facts.registry
  const kid = sha256Hex(registry.publicKey)
  if (protectedHeader.kid !== kid || registry.kid !== kid) return deny('key_not_in_registry')

  if (payload.v !== PROOF_VERSION || !isInteger(payload.v)) return deny('payload_version')
  if (payload.tenant !== registry.tenant) return deny('tenant_mismatch')
  if (payload.node !== registry.node) return deny('node_mismatch')
  if (payload.origin !== facts.destination.origin) return deny('origin_mismatch')
  if (payload.aud !== facts.destination.aud) return deny('aud_mismatch')
  if (payload.method !== method) return deny('method_mismatch')
  if (payload.target !== target) return deny('target_mismatch')
  // A proof that is valid for its own target still needs that target to be one we serve.
  if (!limits.routes.includes(`${method} ${target}`)) return deny('route_not_admitted')
  if (typeof payload.body_sha256 !== 'string' || !HEX64.test(payload.body_sha256)) return deny('body_digest_invalid')
  if (payload.body_sha256 !== sha256Hex(body)) return deny('body_digest_mismatch')

  // Exact media types from the vector: one `application/json` Accept on both, absent
  // Content-Type on GET and a single `application/json` on POST. Nothing is normalized.
  if (parsed.accept !== APPLICATION_JSON || payload.accept !== APPLICATION_JSON) return deny('accept_mismatch')
  const contentType = parsed.contentType
  if (payload.content_type === null) {
    if (contentType !== null) return deny('content_type_unexpected')
  } else if (typeof payload.content_type !== 'string' || payload.content_type !== contentType) return deny('content_type_mismatch')
  if (method === 'GET') {
    if (contentType !== null) return deny('content_type_unexpected')
  } else if (method === 'POST') {
    if (contentType !== APPLICATION_JSON) return deny('content_type_mismatch')
  } else return deny('route_not_admitted')
  if (payload.profile !== null) return deny('profile_not_authorized')

  if (!isInteger(payload.iat) || payload.iat > facts.now + clockSkewSeconds || facts.now - payload.iat > iatWindowSeconds)
    return deny('iat_out_of_window')
  if (typeof payload.nonce !== 'string' || !NONCE.test(payload.nonce)) return deny('nonce_invalid')

  let key
  try {
    key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(registry.publicKey).toString('base64url') }, format: 'jwk' })
  } catch {
    return deny('registry_key_invalid')
  }
  const signed = Buffer.from(`${segments[0]}.${segments[1]}`, 'ascii')
  let signatureOk = false
  try {
    signatureOk = verifySignature(null, signed, key, signatureBytes)
  } catch {
    signatureOk = false
  }
  if (!signatureOk) return deny('signature_invalid')

  return {
    ok: true,
    verified: {
      principal: registry.principal,
      scope: facts.scope,
      tenant: payload.tenant,
      node: payload.node,
      kid,
      nonce: payload.nonce,
      iat: payload.iat,
      method,
      target,
      accept: payload.accept,
      contentType,
      bodySha256: payload.body_sha256,
      body: Buffer.from(body),
      // The proof can be accepted again only while both limits still hold.
      replayableUntil: Math.max(payload.iat + iatWindowSeconds + clockSkewSeconds, registry.validUntil),
    },
  }
}
