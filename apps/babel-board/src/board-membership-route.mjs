import { createRemoteJWKSet, jwtVerify } from 'jose'
import { boardMembership } from './board-membership.mjs'

export const MEMBERSHIP_PATH = '/api/v1/board/membership/photo'
const MAX_BYTES = 256 * 1024

// The Access application is a separate door, not Caverna's identity issuer or the human audience.
export function membershipRoute({ dir, tenant, project, epoch, teamDomain, audience, humanAudience, clientId }) {
  const team = new URL(teamDomain.includes('://') ? teamDomain : `https://${teamDomain}`)
  if (team.protocol !== 'https:' || !team.hostname.endsWith('.cloudflareaccess.com') || team.hostname === '.cloudflareaccess.com' || team.username || team.password || team.port || team.pathname !== '/' || team.search || team.hash || !audience || !humanAudience || audience === humanAudience || !clientId || clientId !== clientId.trim()) throw new TypeError('invalid membership Access configuration')
  const issuer = team.origin
  const jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))
  // Only this private closure can supply the custody capability after verification.
  const capability = Object.freeze({})
  const custody = boardMembership({ dir, tenant, project, epoch, provider: (value) => value === capability })
  async function receive(incoming, outgoing) {
    const reply = (status, body) => { outgoing.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); outgoing.end(JSON.stringify(body)) }
    const values = []
    for (let i = 0; i < incoming.rawHeaders.length; i += 2) if (incoming.rawHeaders[i].toLowerCase() === 'cf-access-jwt-assertion') values.push(incoming.rawHeaders[i + 1])
    if (values.length !== 1 || !values[0]) return reply(401, { error: 'unauthorized' })
    let payload
    try {
      const verified = await jwtVerify(values[0], jwks, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'iss', 'aud'] })
      payload = verified.payload
      if (!(payload.aud === audience || (Array.isArray(payload.aud) && payload.aud.length === 1 && payload.aud[0] === audience))) throw new Error('invalid audience')
    } catch { return reply(401, { error: 'unauthorized' }) }
    if (payload.common_name !== clientId) return reply(403, { error: 'forbidden' })
    const chunks = []
    let size = 0
    try {
      for await (const chunk of incoming) {
        size += chunk.length
        if (size > MAX_BYTES) return reply(413, { error: 'body_too_large' })
        chunks.push(chunk)
      }
      const ack = await custody.receive(Buffer.concat(chunks), capability)
      return reply(200, ack)
    } catch { return reply(400, { error: 'rejected' }) }
  }
  // The receiver keeps its one write; the notices mount shares only the read face.
  return { receive, readers: custody.readers }
}
