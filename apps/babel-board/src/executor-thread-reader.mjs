// C5: a private, unmounted capability. No public route or environment switch.
// The transport must reject noncanonical targets, bodies and repeated credentials
// before calling read. Only the root ID is an Executor tool argument.
import { randomUUID } from 'node:crypto'
import { decodeJwt } from 'jose'
import { markVerified } from '@vercel/board'
import { createCavernaBearerVerifier } from './caverna-token.mjs'
import { cnfOf, verifyDpopProof } from './caverna-dpop.mjs'
import { validBoardChannel } from './caverna-installations.mjs'
import { createDeviceReaderGate, deviceReaderAuthority } from './device-reader.mjs'
import { BOARD_READ_SCOPE } from './board-operations.mjs'

const destination = 'https://board.contedi.com/api/board'
const field = value => typeof value === 'string' && value.length > 0 && !/\s/.test(value)
const denied = () => new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } })

// A protected resolver returns ALL current bindings of this service principal,
// never a caller-selected connection. revision must change on withdrawal/regrant.
// consumeProof must atomically reserve (jkt,jti) across restarts until expiresAt;
// neither missing authority nor a store failure falls back to local acceptance.
export function executorThreadReader({ issuer, jwksUri, tenant, clientIds, trust,
  resolve, consumeProof, clock = Date.now, fetch }) {
  if (!Array.isArray(clientIds) || clientIds.length === 0 ||
      !clientIds.every(id => typeof id === 'string' && /^svc_[A-Za-z0-9._-]+$/.test(id)) || typeof resolve !== 'function' || typeof consumeProof !== 'function')
    throw new TypeError('C5 requires a service client, connection authority and replay store')
  // Closed list from the deployment: one client per connection, so a replacement
  // client can run beside the old one until the old registry row is withdrawn.
  const verifiers = new Map(clientIds.map(clientId => [clientId, createCavernaBearerVerifier({
    issuer, jwksUri, tenant, clientId, audience: destination, exactScope: 'board-device', clock, fetch,
  })]))
  const gate = createDeviceReaderGate({ trust, clock })
  const requests = new WeakMap()

  // Wrap the existing board() verifier once. Public requests cannot select an
  // internal caller by supplying a header. Never pass service tokens to Board.
  const wrapAuthenticate = authenticate => {
    const privateAuth = gate.wrapAuthenticate(request => {
      const entry = requests.get(request.headers)
      if (!entry || request.credential !== entry.credential) return null
      return gate.bindReader(entry.identity, entry.binding, entry.current) ? entry.identity : null
    })
    return request => requests.has(request.headers) ? privateAuth(request) : authenticate(request)
  }

  async function read(app, { id, authorization, proof }) {
    try {
      if (typeof id !== 'string' || !/^[1-9][0-9]{0,15}$/.test(id) || !Number.isSafeInteger(Number(id))) return denied()
      const url = destination + '/messages/' + id
      const token = typeof authorization === 'string' && /^DPoP ([^\s,]{1,8192})$/i.exec(authorization)?.[1]
      if (!token) return denied()
      // Unverified client_id only picks the verifier; that verifier checks it again.
      const verifier = verifiers.get(decodeJwt(token).client_id)
      if (!verifier) return denied()
      const service = await verifier.verify(new Headers({ authorization: 'Bearer ' + token }))
      // C5 names an immutable service connection, not the incoming C2 bot.
      // Project and channel come only from Board's live binding below.
      if (!service || service.scope !== BOARD_READ_SCOPE || !/^brc_[A-Za-z0-9_.-]{1,124}$/.test(service.sub)) return denied()
      const payload = decodeJwt(token)
      const { jkt } = cnfOf(payload)
      if (!jkt || service.device !== jkt || Object.hasOwn(payload, 'client_class') ||
          Object.hasOwn(payload, 'workload_project')) return denied()
      if (!await verifyDpopProof({ token, proof, expectedJkt: jkt, method: 'GET', url,
        nowMs: clock(), replay: new Map() })) return denied()
      const claims = decodeJwt(proof)
      if (claims.htu !== url || await consumeProof({ jkt, jti: claims.jti,
        expiresAt: Math.max(service.expiresAt.getTime(), clock() + 121_000) }) !== true) return denied()

      const key = Object.freeze({ issuer: service.issuer, subject: service.sub })
      async function lookup() {
        const rows = await resolve(key)
        if (!Array.isArray(rows) || rows.length !== 1) return null
        const row = rows[0]
        if (!row || row.issuer !== key.issuer || row.subject !== key.subject ||
            row.tenant !== tenant || row.clientId !== service.clientId || row.device !== service.device ||
            row.jkt !== jkt || row.destination !== destination || !field(row.connection) ||
            !field(row.project) || !field(row.revision) || !validBoardChannel(row.channel) ||
            /[,;=\x00-\x1f]/.test(row.channel) || typeof row.generation !== 'string' || !/^g[1-9]\d*\.r\d+$/.test(row.generation) ||
            !Number.isSafeInteger(row.expiresAt) || row.expiresAt <= clock()) return null
        return { connection: row.connection, project: row.project, channel: row.channel,
          revision: row.revision, generation: row.generation, expiresAt: row.expiresAt }
      }
      const before = await lookup()
      if (!before) return denied()
      const current = async () => {
        const after = await lookup()
        return after !== null && Object.keys(before).every(k => before[k] === after[k])
      }
      const binding = { ...key, kind: 'reader', routeRef: before.connection, destination, channel: before.channel }
      const identity = markVerified({
        id: 'oidc:' + new URL(key.issuer).host + ':' + key.subject,
        kind: 'workflow', handle: key.subject, expiresAt: service.expiresAt,
        facts: { issuer: 'oidc', iss: key.issuer, claims: { sub: key.subject } },
      })
      const credential = 'board-private-' + randomUUID()
      const request = new Request(url, { headers: {
        authorization: 'Bearer ' + credential, accept: 'application/json',
        'x-board-can': before.channel + '=read', 'x-board-grant-generation': before.generation,
      } })
      requests.set(request.headers, { credential, identity, binding, current })
      let response
      try { response = await gate.fetchPrivate(app, request) }
      finally { requests.delete(request.headers) }
      if (response.status !== 200) return denied()
      const { message, replies } = await response.json()
      // The gate checked root ID, all channels, expiry and grant generation.
      // Do not export labels, actors, files, links, schedules or cursors.
      const visible = item => item.deleted === false && typeof item.text === 'string'
      if (!visible(message) || message.re !== null || replies.some(reply => reply.re !== id)) return denied()
      const minimal = ({ id, text }) => ({ id, text })
      const result = Response.json({ message: minimal(message), replies: replies.filter(visible).map(minimal) },
        { headers: { 'cache-control': 'no-store' } })
      const view = { ...identity, facts: { ...identity.facts, deviceReader: binding } }
      if (!await current() || await deviceReaderAuthority(trust, view, binding) !== before.generation ||
          Math.min(before.expiresAt, service.expiresAt.getTime()) <= clock()) return denied()
      return result
    } catch { return denied() }
  }
  return { wrapAuthenticate, read }
}
