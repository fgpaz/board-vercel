import { markVerified } from '@vercel/board/local-server'
import { createCavernaBearerVerifier } from './caverna-token.mjs'

// This catalog is deployment-owned; neither token claims nor a photo can create an alias.
export function cavernaApiAuth({ env, access, custody, teamDomain, people }) {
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
  const verifier = createCavernaBearerVerifier({
    issuer: env.BOARD_CAVERNA_API_ISSUER, jwksUri: env.BOARD_CAVERNA_API_JWKS_URI,
    audience: env.BOARD_CAVERNA_API_AUDIENCE, tenant: env.BOARD_CAVERNA_API_TENANT,
    clientId: env.BOARD_CAVERNA_API_CLIENT_ID, exactScope: 'user',
  })
  return async (request) => {
    if (!request.headers.has('authorization')) return access(request)
    const token = await verifier.verify(request.headers)
    if (!token) return null
    let binding
    try { binding = custody.resolveCavernaSubject({ tenant: token.tenant, subject: token.sub }) } catch { return null }
    if (binding?.access?.iss !== issuer) return null
    const name = bindings.get(binding.access.sub)
    const person = people.get(name)
    if (!person) return null
    return markVerified({
      id: `oidc:${new URL(issuer).host.toLowerCase()}:${encodeURIComponent(name)}`,
      kind: 'person', handle: name, expiresAt: token.expiresAt,
      facts: { issuer: 'oidc', iss: issuer, claims: { sub: binding.access.sub }, cavernaBearer: true },
    })
  }
}
