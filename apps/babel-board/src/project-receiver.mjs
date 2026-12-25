// The authenticated publication and receipt boundary of the project copy (`project-projection.mjs`):
// one service token bound by DPoP publishes one complete snapshot with the absolute validity its
// producer gave it, and gets back what that transaction stored. Off by default. It grants nothing by
// itself and never calls the issuer per Board request.
import { serviceDpopGate } from './board-membership-route.mjs'
import { createCavernaBearerVerifier } from './caverna-token.mjs'
import { digestOf, ProjectionError, readSnapshot } from './project-projection.mjs'

export const PROJECTION_PATH = '/api/v1/board/projects/projection'
const SCOPE = 'membership:write'
const MAX_BYTES = 1024 * 1024
const PREFIX = 'BOARD_CAVERNA_PUBLICATION'
const KEYS = ['ISSUER', 'JWKS_URI', 'CLIENT_ID', 'SUB', 'DEVICE', 'EPOCH']

/**
 * Null when off. On, it needs `BOARD_CAVERNA=on` and every value; a value set while off refuses
 * startup. The audience is not configurable: it is this receiver's own URL.
 */
export function projectionPublicationConfig(env, { origin }) {
  const mode = env[PREFIX] ?? 'off'
  if (mode !== 'off' && mode !== 'on') throw new TypeError(`${PREFIX} is off or on`)
  if (mode === 'off') {
    if (KEYS.some((key) => env[`${PREFIX}_${key}`] !== undefined)) throw new TypeError(`${PREFIX}_* needs ${PREFIX}=on`)
    return null
  }
  if ((env.BOARD_CAVERNA ?? '').trim().toLowerCase() !== 'on') throw new TypeError(`${PREFIX}=on needs BOARD_CAVERNA=on`)
  const [issuer, jwksUri, clientId, sub, device, epoch] = KEYS.map((key) => {
    const value = env[`${PREFIX}_${key}`]
    if (typeof value !== 'string' || value === '' || value !== value.trim()) throw new TypeError(`${PREFIX}_${key} is required`)
    return value
  })
  if (!/^svc_[A-Za-z0-9._-]+$/.test(clientId)) throw new TypeError(`${PREFIX}_CLIENT_ID must be a reserved svc_* client id`)
  const audience = `${origin}${PROJECTION_PATH}`
  return { binding: { issuer, audience, epoch }, tenant: env.BOARD_CAVERNA_TENANT, jwksUri, clientId, sub, device }
}

/** The body is `{issuedAt, validUntil, snapshot}`; `snapshot.digest` is required. */
export function projectionReceiver({ binding, tenant, jwksUri, clientId, sub, device, projection, clock = Date.now }) {
  const verifier = createCavernaBearerVerifier({
    issuer: binding.issuer, jwksUri, audience: binding.audience, tenant, clientId, exactScope: SCOPE, clock,
  })
  const gate = serviceDpopGate({ verifier, destination: binding.audience, sub, device, clock })
  return async function receive(incoming, outgoing) {
    const reply = (status, body) => {
      outgoing.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      outgoing.end(JSON.stringify(body))
    }
    try {
      const refused = await gate(incoming)
      if (refused) return reply(refused, { error: refused === 403 ? 'forbidden' : 'unauthorized' })
      const chunks = []
      let size = 0
      for await (const chunk of incoming) {
        size += chunk.length
        if (size > MAX_BYTES) return reply(413, { error: 'body_too_large' })
        chunks.push(chunk)
      }
      let body
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return reply(400, { error: 'invalid_body' }) }
      if (!body || Object.keys(body).sort().join() !== 'issuedAt,snapshot,validUntil' || typeof body.snapshot?.digest !== 'string')
        return reply(400, { error: 'invalid_body' })
      // The producer's digest must be its content's before it stands as the proof's.
      if (body.snapshot.digest !== digestOf(readSnapshot(body.snapshot, tenant))) return reply(409, { error: 'conflict' })
      return reply(200, projection.apply(body.snapshot, {
        issuer: binding.issuer, audience: binding.audience, digest: body.snapshot.digest,
        issuedAt: body.issuedAt, validUntil: body.validUntil,
      }))
    } catch (error) {
      if (error instanceof ProjectionError) return reply(error.status, { error: error.code })
      if (!outgoing.headersSent) reply(500, { error: 'internal_error' })
    }
  }
}
