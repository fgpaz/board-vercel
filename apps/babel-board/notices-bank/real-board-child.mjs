// The real-board notices bank server (#14661). It starts one persistent Board on a throwaway
// directory with the product's own local backend, serves Board's API under /api/board, mounts the
// two notices v1 POSTs over a real-board port, and announces the descriptor and the read-only
// receipt endpoint. There is no production server import, no Access credential, no watcher, no
// webhook and no second broker; the only network surface is 127.0.0.1.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { createNoticesV1 } from '../src/notices-v1/adapter.mjs'
import { noticesV1Descriptor, noticesV1OpenApi } from '../src/notices-v1/descriptor.mjs'
import { createDeliveryStore } from '../src/notices-v1/delivery-store.mjs'
import { realBoardPort } from './real-board-port.mjs'

const config = JSON.parse(await readFile(process.argv[2], 'utf8'))
const { board, markVerified } = await import('../../../packages/board/src/server/index.local.ts')
const { local } = await import('../../../packages/board/src/backend-local/index.ts')

const principalOf = (entry) => markVerified({
  id: `oidc:bank.example.com:${entry.sub}`,
  kind: 'workflow',
  handle: entry.handle,
  expiresAt: null,
  facts: { issuer: 'oidc', iss: config.issuer, claims: { sub: entry.sub } },
})

const tokens = new Map(config.identities.map((entry) => [entry.token, principalOf(entry)]))
const publisher = config.identities.find((entry) => entry.role === 'publisher')
const transport = config.identities.find((entry) => entry.role === 'transport')
if (!publisher || !transport) throw new TypeError('the bank needs one publisher and one transport identity')

const authenticate = async ({ headers }) => {
  const value = headers.get('authorization') ?? ''
  const token = value.startsWith('Bearer ') ? value.slice(7) : ''
  return tokens.get(token) ?? null
}

// The notices boundary takes only the verified principal from its authenticator; Board takes the
// whole verified principal. Both use the same synthetic token table, never a request field.
const noticesAuthenticate = async (request) => {
  const found = await authenticate(request)
  return found === null ? null : { principal: found.id }
}

let app = null
let origin = null
let backend = null
const store = createDeliveryStore(config.deliveryDb)
let boundary = null
let port = null

const HOP_BY_HOP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'expect', 'keep-alive'])

function webRequest(incoming, url) {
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
  return new Request(url, init)
}

async function write(outgoing, response) {
  const body = Buffer.from(await response.arrayBuffer())
  outgoing.writeHead(response.status, Object.fromEntries(response.headers))
  outgoing.end(body)
}

const json = (outgoing, status, value) => {
  const body = Buffer.from(`${JSON.stringify(value)}\n`)
  outgoing.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  outgoing.end(body)
}

const reply = (outgoing, status, code) => json(outgoing, status, { error: { code } })

/** Board's read API, used by the notice port: only GETs, only the verified transport identity. */
async function boardRead(path) {
  const response = await app.fetch(new Request(new URL(path, origin), { headers: { authorization: `Bearer ${transport.token}` } }))
  if (!response.ok) throw new Error(`board read ${response.status}`)
  return response.json()
}

let startedResolve = null
const started = new Promise((resolve) => { startedResolve = resolve })

const server = createServer((incoming, outgoing) => {
  void started.then(() => handle(incoming, outgoing)).catch(() => reply(outgoing, 500, 'internal_error'))
})

async function handle(incoming, outgoing) {
  const url = new URL(incoming.url ?? '/', origin)
  const pathname = url.pathname

  if (pathname === '/__bank/descriptor') {
    if (incoming.method !== 'GET') return reply(outgoing, 405, 'method_not_allowed')
    const descriptor = noticesV1Descriptor()
    return json(outgoing, 200, { descriptor, port: port.stats(), openapi: {
      openapi: '3.1.0', info: { title: 'Board Notices v1 — banco aislado', version: descriptor.version },
      paths: noticesV1OpenApi(), components: { securitySchemes: descriptor.securitySchemes },
    } })
  }
  const receipt = /^\/__bank\/receipt\/(.+)$/.exec(pathname)
  if (receipt) {
    if (incoming.method !== 'GET') return reply(outgoing, 405, 'method_not_allowed')
    if (incoming.headers.authorization !== `Bearer ${publisher.token}`) return reply(outgoing, 403, 'not_authorized')
    const value = store.receipt(decodeURIComponent(receipt[1]))
    return value === null ? reply(outgoing, 404, 'receipt_not_found') : json(outgoing, 200, value)
  }
  if (pathname === '/api/board/notices/v1/pull' || pathname === '/api/board/notices/v1/confirm') {
    const response = await boundary.handle(webRequest(incoming, url))
    return response === null ? reply(outgoing, 404, 'not_found') : write(outgoing, response)
  }
  if (pathname === '/api/board' || pathname.startsWith('/api/board/')) {
    // The internal, scoped read used to build notices is NOT a public grant for the transport.
    if (incoming.headers.authorization === `Bearer ${transport.token}`) return reply(outgoing, 403, 'not_authorized')
    const rest = pathname.slice('/api/board'.length) || '/'
    const target = new URL(`${rest}${url.search}`, origin)
    const response = await app.fetch(webRequest(incoming, target))
    return write(outgoing, response)
  }
  return reply(outgoing, 404, 'not_found')
}

server.listen({ host: '127.0.0.1', port: config.port ?? 0 }, async () => {
  try {
    const address = server.address()
    origin = `http://127.0.0.1:${address.port}`
    backend = local({ dir: config.dataDir })
    app = board({ backend, authenticate, url: origin })
    await app.createGrants([
      {
        principals: [{ kind: 'oidc', issuer: config.issuer, claims: { sub: publisher.sub } }],
        can: { [`${config.channel}/`]: ['read', 'post', 'react', 'label'] },
      },
      {
        principals: [{ kind: 'oidc', issuer: config.issuer, claims: { sub: transport.sub } }],
        can: { [`${config.channel}/`]: ['read'] },
      },
    ])
    port = realBoardPort({
      channel: config.channel,
      destination: config.destination,
      principal: `oidc:bank.example.com:${transport.sub}`,
      store,
      leaseMs: config.leaseMs ?? 60_000,
      readMessages: async () => boardRead(`/messages?channel=${encodeURIComponent(config.channel)}&limit=500`),
      readMessage: async (id) => (await boardRead(`/messages/${encodeURIComponent(id)}`)).message,
    })
    boundary = createNoticesV1({ authenticate: noticesAuthenticate, board: port })
    startedResolve()
    process.stdout.write(`${JSON.stringify({
      ready: true,
      port: address.port,
      board: 'local-persistent',
      channel: config.channel,
      destination: config.destination,
      descriptorVersion: boundary.descriptor.version,
      descriptor: boundary.descriptor,
    })}\n`)
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ready: false, error: error?.code ?? error?.name ?? 'error' })}\n`)
    process.exit(1)
  }
})

const stop = () => {
  server.close()
  server.closeAllConnections?.()
  const stats = port ? port.stats() : null
  process.stdout.write(`${JSON.stringify({ stats })}\n`)
  Promise.resolve(backend?.close()).finally(() => {
    store.close()
    process.exit(0)
  })
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
