// Bank server for the notices v1 boundary (#14538). One loopback HTTP server whose only routed
// paths are the two operations; the identity and the Board port are synthetic and announced in
// the config. It mounts no product server, no SQLite, no watcher and no outgoing webhook, and it
// reaches nothing beyond 127.0.0.1.
//
// The config also fixes the port's `variant`: the bank proves the boundary's refusals by booting
// one child per variant, never by letting a request or header choose behaviour at runtime.
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { createNoticesV1 } from '../src/notices-v1/adapter.mjs'
import { syntheticBoard } from './board-port.mjs'
import { NOTICES_V1_PULL_PATH, NOTICES_V1_CONFIRM_PATH } from '../src/notices-v1/descriptor.mjs'

const config = JSON.parse(process.argv[2])
const board = syntheticBoard(config)
const tokens = new Map((config.identities ?? []).map(({ token, principal }) => [token, principal]))

// The bank's authenticator is explicit: only a token in this table is an identity, and no header
// other than the transport credential is read. An actor-selecting header is simply never looked at.
const authenticate = async ({ headers }) => {
  const value = headers.get('authorization') ?? ''
  const token = value.startsWith('Bearer ') ? value.slice(7) : ''
  if (config.variant === 'authenticator_throws') throw new Error('the bank’s authenticator cannot answer')
  const principal = tokens.get(token)
  return principal === undefined ? null : { principal }
}

let boundary
try {
  boundary = createNoticesV1({ authenticate, board })
} catch (error) {
  process.stdout.write(`${JSON.stringify({ ready: false, error: error?.code ?? error?.name ?? 'error' })}\n`)
  process.exit(1)
}

const HOP_BY_HOP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'expect', 'keep-alive'])

const server = createServer(async (incoming, outgoing) => {
  const { port } = server.address()
  const headers = new Headers()
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (HOP_BY_HOP.has(name)) continue
    if (Array.isArray(value)) for (const one of value) headers.append(name, one)
    else if (value !== undefined) headers.set(name, value)
  }
  const method = incoming.method ?? 'GET'
  const init = { method, headers }
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = Readable.toWeb(incoming)
    init.duplex = 'half'
  }
  let response
  try {
    const url = new URL(incoming.url ?? '/', `http://127.0.0.1:${port}`)
    response = [NOTICES_V1_PULL_PATH, NOTICES_V1_CONFIRM_PATH].includes(url.pathname)
      ? await boundary.handle(new Request(url, init))
      : null
  } catch (error) {
    // The boundary is meant to answer every request; a throw is a bank failure, not a contract path.
    board.stats.threw = (board.stats.threw ?? 0) + 1
    response = new Response('{"error":{"code":"internal_error"}}\n', { status: 500, headers: { 'content-type': 'application/json; charset=utf-8' } })
  }
  if (response === null) {
    // Nothing else is mounted here: the bank has no other Board route and no legacy watcher.
    outgoing.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    outgoing.end('{"error":{"code":"not_found"}}\n')
    return
  }
  const body = Buffer.from(await response.arrayBuffer())
  outgoing.writeHead(response.status, Object.fromEntries(response.headers))
  outgoing.end(body)
})

server.listen({ host: '127.0.0.1', port: config.port ?? 0 }, () => {
  process.stdout.write(`${JSON.stringify({ ready: true, port: server.address().port })}\n`)
})

const stop = () => {
  server.close()
  server.closeAllConnections?.()
  // The port's counters are the proof of what reached Board and what never did.
  process.stdout.write(`${JSON.stringify({ stats: board.stats })}\n`)
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
