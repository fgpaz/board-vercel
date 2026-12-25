import { decodeJwt } from 'jose'
import { HttpError, markVerified } from '@vercel/board/local-server'
import { BOARD_SCOPES, boardOperationScope, parseBoardScopes } from './board-operations.mjs'
import { installationSub } from './access.mjs'
import { cnfOf, targetUri, verifyDpopProof } from './caverna-dpop.mjs'
import { deviceBindings, deviceOperation, deviceReaderSubject, deviceRequestAllowed, readerOperation } from './caverna-installations.mjs'
import { createCavernaBearerVerifier } from './caverna-token.mjs'
import { MCP_PATHS } from './mcp.mjs'

const AUTH_SCHEME = /^([A-Za-z]+) ([^\s,]+)$/
const MAX_TOKEN_LENGTH = 8192

// The personal lane is a person delegation through caverna-executor. The device
// client is a separate team/node identity and must never be configured as its
// person client, even if a future operator tries to alias them.
export const CAVERNA_DEVICE_CLIENT_ID = 'mi-mcp-dispositivo'

const isMcp = (request) => request.method === 'POST' && MCP_PATHS.includes(new URL(request.url).pathname)

// This catalog is deployment-owned; neither token claims nor a photo can create an alias.
export function cavernaApiAuth({ env, access, custody, teamDomain, people, installations = new Map(), fetch: fetchImpl, clock = Date.now, allowInstallationDevices = true, allowReaderDevices = false }) {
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
  const config = {
    issuer: env.BOARD_CAVERNA_API_ISSUER, jwksUri: env.BOARD_CAVERNA_API_JWKS_URI,
    audience: env.BOARD_CAVERNA_API_AUDIENCE, tenant: env.BOARD_CAVERNA_API_TENANT,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }), clock,
  }
  const devices = deviceBindings(env.BOARD_CAVERNA_DEVICE_BINDINGS, installations, config.audience)
  const verifier = createCavernaBearerVerifier({ ...config, clientId: env.BOARD_CAVERNA_API_CLIENT_ID, exactScope: 'board' })
  const deviceVerifier = devices.size && (allowInstallationDevices || allowReaderDevices) && createCavernaBearerVerifier({ ...config, clientId: CAVERNA_DEVICE_CLIENT_ID, exactScope: 'board-device' })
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
    const scopes = parseBoardScopes(identity.scope)
    if (!scopes) return null
    if (isDevice) {
      const entry = devices.get(identity.device)
      if (!entry || entry.subject !== identity.sub || entry.jkt !== cnf.jkt || entry.node.person !== name) return null
      if (entry.kind === 'reader') {
        if (!allowReaderDevices || entry.destination !== identity.audience
          || !deviceOperation(request.method, targetUri(request.url), payload.scope, identity.audience)
          || !readerOperation(request.method, targetUri(request.url), payload.scope, identity.audience)
          || !deviceRequestAllowed(request, entry, identity.audience)) return null
        const sub = deviceReaderSubject(entry.routeRef)
        return markVerified({
          id: `oidc:${new URL(issuer).host.toLowerCase()}:${sub}`,
          kind: 'workflow', handle: entry.routeRef, expiresAt: identity.expiresAt,
          facts: {
            issuer: 'oidc', iss: issuer, claims: { sub }, cavernaBearer: true,
            deviceReader: { routeRef: entry.routeRef, destination: entry.destination, channel: entry.channel },
          },
        })
      }
      if (!allowInstallationDevices
        || !deviceOperation(request.method, targetUri(request.url), payload.scope, identity.audience)) return null
      const sub = installationSub(name, entry.node.machine)
      return markVerified({
        id: `oidc:${new URL(issuer).host.toLowerCase()}:${sub}`,
        kind: 'workflow', handle: entry.node.name, expiresAt: identity.expiresAt,
        facts: { issuer: 'oidc', iss: issuer, claims: { sub, email: person.email, person: name }, cavernaBearer: true },
      })
    }
    // The tool list admits any Board scope; each tool then requires its own.
    const required = isMcp(request)
      ? scopes.find((scope) => BOARD_SCOPES.includes(scope)) ?? null
      : boardOperationScope(request.method, request.url)
    if (required === null || !scopes.includes(required))
      throw new HttpError(403, 'insufficient_scope', `this token lacks the required scope: ${required ?? 'route not admitted'}`, {
        hint: 'Request a Caverna token with the operation scope and the exact Board API resource.',
      })
    return markVerified({
      id: `oidc:${new URL(issuer).host.toLowerCase()}:${encodeURIComponent(name)}`,
      kind: 'person', handle: name, expiresAt: identity.expiresAt,
      facts: { issuer: 'oidc', iss: issuer, claims: { sub: binding.access.sub }, cavernaBearer: true },
    })
  }
}
