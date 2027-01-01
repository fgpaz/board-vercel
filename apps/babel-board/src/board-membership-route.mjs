import { createRemoteJWKSet, decodeJwt, jwtVerify } from 'jose'
import { boardMembership } from './board-membership.mjs'
import { cnfOf, verifyDpopProof } from './caverna-dpop.mjs'
import { createCavernaBearerVerifier } from './caverna-token.mjs'

export const MEMBERSHIP_PATH = '/api/v1/board/membership/photo'
export const MEMBERSHIP_SCOPE = 'membership:write'
const MAX_BYTES = 256 * 1024
const MAX_TOKEN_LENGTH = 8192
const AUTH_SCHEME = /^([A-Za-z]+) ([^\s,]+)$/
const SERVICE_CLIENT_ID = /^svc_[A-Za-z0-9._-]+$/
const ACCESS_ENV_KEYS = ['BOARD_MEMBERSHIP_ACCESS_AUD', 'BOARD_MEMBERSHIP_ACCESS_CLIENT_ID']
const CAVERNA_ENV_KEYS = [
  'BOARD_MEMBERSHIP_CAVERNA_ISSUER',
  'BOARD_MEMBERSHIP_CAVERNA_JWKS_URI',
  'BOARD_MEMBERSHIP_CAVERNA_AUDIENCE',
  'BOARD_MEMBERSHIP_CAVERNA_TENANT',
  'BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID',
  'BOARD_MEMBERSHIP_CAVERNA_SUB',
  'BOARD_MEMBERSHIP_CAVERNA_DEVICE',
]
const ACCESS_ROUTE_KEYS = ['teamDomain', 'audience', 'humanAudience', 'clientId']

const nonEmpty = (value) => typeof value === 'string' && value.length > 0 && value === value.trim()
const bounded = (value, max = 256) => nonEmpty(value) && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value)

function validateCavernaConfig({ origin, tenant, caverna }) {
  if (!caverna || typeof caverna !== 'object' || Array.isArray(caverna))
    throw new TypeError('invalid Caverna membership configuration')
  const { issuer, jwksUri, audience, tenant: cavernaTenant, clientId, sub, device } = caverna
  for (const [name, value] of Object.entries({
    issuer, jwksUri, audience, tenant: cavernaTenant, clientId, sub, device,
  })) {
    if (!nonEmpty(value)) throw new TypeError(`invalid Caverna membership configuration: ${name}`)
  }
  let base
  try { base = new URL(origin) } catch { throw new TypeError('membership public origin must be the public https origin') }
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash
    || base.origin !== origin)
    throw new TypeError('membership public origin must be the public https origin')
  const destination = `${base.origin}${MEMBERSHIP_PATH}`
  if (audience !== destination)
    throw new TypeError(`BOARD_MEMBERSHIP_CAVERNA_AUDIENCE must equal ${destination}`)
  if (!bounded(tenant, 128) || cavernaTenant !== tenant)
    throw new TypeError('BOARD_MEMBERSHIP_CAVERNA_TENANT must equal BOARD_MEMBERSHIP_TENANT')
  if (clientId.length > 128 || !SERVICE_CLIENT_ID.test(clientId))
    throw new TypeError('BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID must be a reserved svc_* client id')
  if (!bounded(sub) || !bounded(device))
    throw new TypeError('invalid Caverna membership subject or device')
  return destination
}

/**
 * Resolves the membership receiver's authentication mode from the environment.
 * The Access route is the default. `BOARD_MEMBERSHIP_CAVERNA=on` selects the
 * Caverna service-token + DPoP receiver and requires its complete configuration;
 * mixing either mode's configuration refuses startup.
 */
export function membershipPhotoConfig(env = process.env, { dir, origin, teamDomain, humanAudience } = {}) {
  const photoMode = env.BOARD_MEMBERSHIP_PHOTO ?? 'off'
  if (!['off', 'on'].includes(photoMode)) throw new TypeError('BOARD_MEMBERSHIP_PHOTO is off or on')
  if (photoMode === 'off') return null
  const authMode = (env.BOARD_MEMBERSHIP_CAVERNA ?? 'off').trim().toLowerCase()
  if (!['off', 'on'].includes(authMode)) throw new TypeError('BOARD_MEMBERSHIP_CAVERNA is off or on')
  if (authMode === 'off') {
    if (CAVERNA_ENV_KEYS.some((name) => env[name] !== undefined))
      throw new TypeError('BOARD_MEMBERSHIP_CAVERNA_* cannot be combined with the Access membership route')
    return {
      dir,
      tenant: env.BOARD_MEMBERSHIP_TENANT,
      project: env.BOARD_MEMBERSHIP_PROJECT,
      epoch: env.BOARD_MEMBERSHIP_EPOCH,
      teamDomain,
      audience: env.BOARD_MEMBERSHIP_ACCESS_AUD,
      humanAudience,
      clientId: env.BOARD_MEMBERSHIP_ACCESS_CLIENT_ID,
    }
  }
  if (ACCESS_ENV_KEYS.some((name) => env[name] !== undefined))
    throw new TypeError('BOARD_MEMBERSHIP_ACCESS_* cannot be combined with BOARD_MEMBERSHIP_CAVERNA=on')
  const required = (name) => {
    const value = env[name]
    if (!nonEmpty(value)) throw new TypeError(`${name} is required when BOARD_MEMBERSHIP_CAVERNA=on`)
    return value
  }
  const tenant = required('BOARD_MEMBERSHIP_TENANT')
  const project = required('BOARD_MEMBERSHIP_PROJECT')
  const epoch = required('BOARD_MEMBERSHIP_EPOCH')
  const caverna = {
    issuer: required('BOARD_MEMBERSHIP_CAVERNA_ISSUER'),
    jwksUri: required('BOARD_MEMBERSHIP_CAVERNA_JWKS_URI'),
    audience: required('BOARD_MEMBERSHIP_CAVERNA_AUDIENCE'),
    tenant: required('BOARD_MEMBERSHIP_CAVERNA_TENANT'),
    clientId: required('BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID'),
    sub: required('BOARD_MEMBERSHIP_CAVERNA_SUB'),
    device: required('BOARD_MEMBERSHIP_CAVERNA_DEVICE'),
  }
  validateCavernaConfig({ origin, tenant, caverna })
  return { dir, tenant, project, epoch, origin, caverna }
}

// The Access application is a separate door, not Caverna's identity issuer or the human audience.
function accessMembershipRoute({ dir, tenant, project, epoch, teamDomain, audience, humanAudience, clientId }) {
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
  return { receive, readers: custody.readers, close: custody.close }
}

/**
 * The one service-token + DPoP gate of this app's machine receivers: null admits, else the status.
 * The verifier pins issuer, audience, tenant, client and scope; this pins the proof, subject and device.
 */
export function serviceDpopGate({ verifier, destination, sub, device, clock = Date.now }) {
  const replay = new Map()
  return async (incoming) => {
    if (incoming.method !== 'POST') return 401
    const authorizations = []
    const proofs = []
    for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
      const name = incoming.rawHeaders[i].toLowerCase()
      const value = incoming.rawHeaders[i + 1]
      if (name === 'authorization') authorizations.push(value)
      else if (name === 'dpop') proofs.push(value)
    }
    if (authorizations.length !== 1 || proofs.length !== 1) return 401
    const authorization = authorizations[0]
    const proof = proofs[0]
    if (typeof authorization !== 'string' || typeof proof !== 'string' || proof.length === 0)
      return 401
    const match = AUTH_SCHEME.exec(authorization)
    if (!match || match[1].toLowerCase() !== 'dpop') return 401
    const token = match[2]
    if (token.length > MAX_TOKEN_LENGTH) return 401

    let checked
    try { checked = await verifier.check(new Headers({ authorization: `Bearer ${token}` })) } catch { return 401 }
    const identity = checked.identity
    if (!identity) return 401
    let payload
    try { payload = decodeJwt(token) } catch { return 401 }
    // The service token is never accepted unbound or as Bearer: a valid DPoP proof
    // must present the key whose thumbprint the token pins in cnf.jkt.
    const cnf = cnfOf(payload)
    if (!cnf.jkt) return 401
    const validProof = await verifyDpopProof({
      proof, token, method: 'POST', url: destination,
      expectedJkt: cnf.jkt, nowMs: clock(), replay,
    }).catch(() => false)
    if (!validProof) return 401
    if (identity.sub !== sub || identity.device !== device) return 403
    return null
  }
}

function cavernaMembershipRoute({ dir, tenant, project, epoch, origin, caverna, fetch, clock = Date.now }) {
  const destination = validateCavernaConfig({ origin, tenant, caverna })
  const verifier = createCavernaBearerVerifier({
    issuer: caverna.issuer,
    jwksUri: caverna.jwksUri,
    audience: caverna.audience,
    tenant: caverna.tenant,
    clientId: caverna.clientId,
    exactScope: MEMBERSHIP_SCOPE,
    ...(fetch === undefined ? {} : { fetch }),
    clock,
  })
  // Only this private closure can supply the custody capability after verification.
  const capability = Object.freeze({})
  const custody = boardMembership({ dir, tenant, project, epoch, provider: (value) => value === capability, clock })
  const gate = serviceDpopGate({ verifier, destination, sub: caverna.sub, device: caverna.device, clock })
  async function receive(incoming, outgoing) {
    const reply = (status, body) => { outgoing.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); outgoing.end(JSON.stringify(body)) }
    const refused = await gate(incoming)
    if (refused) return reply(refused, { error: refused === 403 ? 'forbidden' : 'unauthorized' })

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
  return { receive, readers: custody.readers, close: custody.close }
}

export function membershipRoute(options) {
  if (options.caverna !== undefined) {
    if (ACCESS_ROUTE_KEYS.some((key) => options[key] !== undefined))
      throw new TypeError('membership route cannot combine Caverna service-token and Access authentication')
    return cavernaMembershipRoute(options)
  }
  return accessMembershipRoute(options)
}
