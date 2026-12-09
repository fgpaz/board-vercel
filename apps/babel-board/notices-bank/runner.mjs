// Isolated acceptance bench for the notices v1 boundary (#14538, open front #14661).
//
// Runs a real Node HTTP server on 127.0.0.1 with a throwaway temp directory, two synthetic
// transport identities and a synthetic Board port: no product server, no SQLite, no Access
// credential, no production host and no effect outside the temp directory. Nothing here is
// imported by src/, and the product's live runtime is untouched.
//
// What it measures: the versioned descriptor against the HTTP it actually serves; the agreed
// shape and limits (corroborated against the consumer contract pinned at mi-mcp dd5ed31c, PR
// #524); one valid assignment with a foreign destination, an authorized destination and a
// destination never assigned; no GET, no selector of another actor or destination; a receipt
// confirmed only for its own delivery, principal and current attempt, with an expired attempt
// refused; and that a malformed page fails closed. The queue/admission port remains Board's and
// is only stand-in here.
import { spawn } from 'node:child_process'
import http from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  NOTICES_V1_ERRORS,
  NOTICES_V1_MOUNT,
  noticesV1Descriptor,
  noticesV1OpenApi,
} from '../src/notices-v1/descriptor.mjs'
import { createNoticesV1 } from '../src/notices-v1/adapter.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const childPath = join(here, 'server-child.mjs')

const PULL = '/notices/v1/pull'
const CONFIRM = '/notices/v1/confirm'
const PULL_MOUNTED = `${NOTICES_V1_MOUNT}${PULL}`
const CONFIRM_MOUNTED = `${NOTICES_V1_MOUNT}${CONFIRM}`

// The consumer's own pin (mi-mcp dd5ed31c, PR #524): its contract fixes these literals. The bank
// fails if the provider drifts from the shape the consumer already published.
const CONSUMER = {
  read: { wait_ms: [0, 25000], limit: [1, 10] },
  item: ['delivery_id', 'destination', 'content', 'receipt', 'deliver_within_ms'],
  confirm: { status: ['confirmed', 'not_current'] },
  limits: { content_bytes: 8192, delivery_id_bytes: 128, destination_bytes: 256, receipt_bytes: 1024, page_bytes: 131072 },
}

const TOKEN_A = 'banco-token-a'
const TOKEN_B = 'banco-token-b'
const TOKEN_C = 'banco-token-c'

const checks = []
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  checks.push({ name, ok, ...(ok ? {} : { expected, actual }) })
  if (!ok) process.stderr.write(`FALLA ${name}\n  esperado ${JSON.stringify(expected)}\n  obtenido ${JSON.stringify(actual)}\n`)
  return ok
}
const checkTrue = (name, actual) => check(name, actual === true, true)

function request(port, { method = 'POST', path, headers = {}, body, raw } = {}) {
  return new Promise((resolve, reject) => {
    const sent = new Headers(headers)
    let payload
    if (raw !== undefined) payload = raw
    else if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body), 'utf8')
      if (!sent.has('content-type')) sent.set('content-type', 'application/json')
    }
    if (payload !== undefined) sent.set('content-length', String(payload.length))
    const outgoing = http.request({ host: '127.0.0.1', port, method, path, headers: Object.fromEntries(sent) }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: response.statusCode, headers: response.headers, json, text })
      })
    })
    outgoing.on('error', reject)
    if (payload !== undefined) outgoing.end(payload)
    else outgoing.end()
  })
}

function startChild(config) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [childPath, JSON.stringify(config)], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`el servidor no arrancó: ${stderr.slice(-600)}`)), 15000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      const newline = stdout.indexOf('\n')
      if (newline < 0) return
      clearTimeout(timer)
      const ready = JSON.parse(stdout.slice(0, newline))
      if (ready.ready !== true) return reject(new Error(`el servidor se cerró: ${ready.error ?? 'sin puerto'}`))
      resolve({ child, port: ready.port, stderr: () => stderr, stdout: () => stdout })
    })
    child.on('exit', (code) => { clearTimeout(timer); if (!stdout.includes('\n')) reject(new Error(`el servidor salió ${code}: ${stderr.slice(-600)}`)) })
  })
}

/** Stops the child and returns the port's own counters: what reached Board and what never did. */
function stopChild(entry) {
  return new Promise((resolve) => {
    entry.child.once('exit', () => {
      const line = entry.stdout().trim().split('\n').at(-1)
      let stats = null
      try { stats = JSON.parse(line).stats } catch {}
      resolve({ stats, stderr: entry.stderr() })
    })
    entry.child.kill('SIGTERM')
    setTimeout(() => { try { entry.child.kill('SIGKILL') } catch {} }, 5000).unref?.()
  })
}

/** A client for one mounted child, with the port-call bookkeeping the final count compares. */
function client(port) {
  const calls = { pull: 0, confirm: 0 }
  return {
    calls,
    async pull(body, { token = TOKEN_A, path = PULL_MOUNTED, reachesPort = true, raw, headers = {} } = {}) {
      if (reachesPort) calls.pull += 1
      return request(port, { path, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body, raw })
    },
    async confirm(body, { token = TOKEN_A, path = CONFIRM_MOUNTED, reachesPort = true, headers = {} } = {}) {
      if (reachesPort) calls.confirm += 1
      return request(port, { path, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body })
    },
  }
}

const observed = new Map()
/** Every refusal the real HTTP answers must be one the descriptor declares, with its status. */
function declared(operationId, response) {
  const operation = noticesV1Descriptor().operations.find((one) => one.operationId === operationId)
  if (response.status === operation.success.status) return true
  const code = response.json?.error?.code
  if (!operation.errors.includes(code)) return false
  if (response.status !== NOTICES_V1_ERRORS[code].status) return false
  observed.set(`${operationId}:${code}`, { operationId, code, status: response.status })
  return true
}

// ---------------------------------------------------------------------------------------------
// Descriptor, mount and shape: what is published must be what is served.
// ---------------------------------------------------------------------------------------------
const descriptor = noticesV1Descriptor()
check('descriptor version', descriptor.version, '1')
check('descriptor mount', descriptor.mount, '/api/board')
check('exactly two operations', descriptor.operations.map((one) => one.operationId), ['pullNoticesV1', 'confirmNoticesV1'])
check('both operations are POST', descriptor.operations.map((one) => one.method), ['POST', 'POST'])
check('published paths are the mounted ones', descriptor.operations.map((one) => one.path), [PULL_MOUNTED, CONFIRM_MOUNTED])
check('accepted wait_ms bounds match the consumer', [descriptor.limits.wait_ms.min, descriptor.limits.wait_ms.max], CONSUMER.read.wait_ms)
check('accepted limit bounds match the consumer', [descriptor.limits.limit.min, descriptor.limits.limit.max], CONSUMER.read.limit)
check('byte limits match the consumer', {
  content_bytes: descriptor.limits.content_bytes,
  delivery_id_bytes: descriptor.limits.delivery_id_bytes,
  destination_bytes: descriptor.limits.destination_bytes,
  receipt_bytes: descriptor.limits.receipt_bytes,
  page_bytes: descriptor.limits.page_bytes,
}, CONSUMER.limits)
check('pull item fields are exactly the agreed five', descriptor.operations[0].success.schema.properties.items.items.required, CONSUMER.item)
check('confirm statuses are the agreed two', descriptor.operations[1].success.schema.properties.status.enum, CONSUMER.confirm.status)
check('pull requires exactly wait_ms and limit, with no extra field', [descriptor.operations[0].request.required, descriptor.operations[0].request.additionalProperties], [['wait_ms', 'limit'], false])
check('confirm requires exactly delivery_id and receipt, with no extra field', [descriptor.operations[1].request.required, descriptor.operations[1].request.additionalProperties], [['delivery_id', 'receipt'], false])
check('a page carries at most `limit` items', descriptor.operations[0].success.schema.properties.items.maxItems, CONSUMER.read.limit[1])
check('one transport security scheme', Object.keys(descriptor.securitySchemes), ['boardTransportIdentity'])
check('the port is declared pending, not implemented', descriptor.port.status, 'pending')
check('openapi publishes the same two POST paths', Object.entries(noticesV1OpenApi()).map(([path, item]) => [path, Object.keys(item)]), [
  [PULL_MOUNTED, ['post']],
  [CONFIRM_MOUNTED, ['post']],
])
// With the agreed per-item bounds, ten maximal items cannot reach the page cap: it is defensive.
check('the page cap cannot bind under the agreed per-item limits', 10 * (8192 + 128 + 256 + 1024 + 64) < 131072, true)

const closed = (args) => {
  try { createNoticesV1(args); return null } catch (error) { return error.code ?? error.name }
}
check('mount closed without dependencies', closed({}), 'notices_v1_closed')
check('mount closed without authenticate', closed({ board: { pull() {}, confirm() {} } }), 'notices_v1_closed')
check('mount closed without the board port', closed({ authenticate() {} }), 'notices_v1_closed')
check('mount closed with half a port', closed({ authenticate() {}, board: { pull() {} } }), 'notices_v1_closed')
check('mount closed with a header-shaped board', closed({ authenticate() {}, board: { pull: 'x', confirm: 'y' } }), 'notices_v1_closed')

// ---------------------------------------------------------------------------------------------
// The valid assignment: one principal, its own destination, order, and nothing foreign.
// ---------------------------------------------------------------------------------------------
const startedAt = Date.now()
const lease = startedAt + 600000
const mainConfig = {
  identities: [
    { token: TOKEN_A, principal: 'person:a' },
    { token: TOKEN_B, principal: 'person:b' },
    { token: TOKEN_C, principal: 'person:c' },
  ],
  assignments: { 'person:a': ['sesion:a1'], 'person:b': ['sesion:b1'] },
  deliveries: [
    { delivery_id: 'dlv-a-1', destination: 'sesion:a1', content: 'aviso uno', expiresAt: lease },
    { delivery_id: 'dlv-b-1', destination: 'sesion:b1', content: 'aviso de b', expiresAt: lease },
    { delivery_id: 'dlv-a-3', destination: 'sesion:a1', content: 'aviso dos', expiresAt: lease },
  ],
}
const main = await startChild(mainConfig)
const mainClient = client(main.port)

// No GET anywhere: both operations are POST, and the refusal names the allowed method.
for (const path of [PULL_MOUNTED, CONFIRM_MOUNTED]) {
  const response = await request(main.port, { method: 'GET', path, headers: { authorization: `Bearer ${TOKEN_A}` } })
  check(`GET ${path} is refused`, [response.status, response.headers.allow], [405, 'POST'])
  checkTrue(`GET ${path} is declared`, declared(path === PULL_MOUNTED ? 'pullNoticesV1' : 'confirmNoticesV1', response))
}

// The origin and the mount answer the same operation; discovery is the same document at either.
const mounted = await mainClient.pull({ wait_ms: 0, limit: 1 })
check('mounted pull answers 200', mounted.status, 200)
checkTrue('mounted pull status is declared', declared('pullNoticesV1', mounted))
const origin = await mainClient.pull({ wait_ms: 0, limit: 1 }, { path: PULL })
check('origin pull answers the same', [origin.status, origin.json?.items?.length], [200, 1])

// An identity comes only from the injected authenticator: no token, a foreign token, or a header
// that names an actor never become one.
const anonymous = await mainClient.pull({ wait_ms: 0, limit: 1 }, { token: null, reachesPort: false })
check('no transport identity is 401', [anonymous.status, anonymous.json?.error?.code], [401, 'unauthorized'])
checkTrue('no identity is declared', declared('pullNoticesV1', anonymous))
const foreignToken = await mainClient.pull({ wait_ms: 0, limit: 1 }, { token: 'not-a-token', reachesPort: false })
check('an unknown token is 401', foreignToken.status, 401)
const named = await mainClient.pull({ wait_ms: 0, limit: 10 }, { headers: { 'x-board-principal': 'person:b', 'x-board-destination': 'sesion:b1' } })
check('an actor-selecting header changes nothing', (named.json?.items ?? []).map((item) => item.destination), ['sesion:a1', 'sesion:a1'])

// The exact shape and bounds are validated before anything reaches Board.
const invalidPulls = [
  ['missing wait_ms', { limit: 1 }],
  ['missing limit', { wait_ms: 0 }],
  ['an extra destination selector', { wait_ms: 0, limit: 1, destination: 'sesion:b1' }],
  ['an extra principal selector', { wait_ms: 0, limit: 1, principal: 'person:b' }],
  ['wait_ms below zero', { wait_ms: -1, limit: 1 }],
  ['wait_ms above the bound', { wait_ms: 25001, limit: 1 }],
  ['a fractional wait_ms', { wait_ms: 0.5, limit: 1 }],
  ['a string wait_ms', { wait_ms: '5', limit: 1 }],
  ['limit zero', { wait_ms: 0, limit: 0 }],
  ['limit above the bound', { wait_ms: 0, limit: 11 }],
  ['a fractional limit', { wait_ms: 0, limit: 2.5 }],
]
for (const [name, body] of invalidPulls) {
  const response = await mainClient.pull(body, { reachesPort: false })
  check(`pull refuses ${name}`, [response.status, response.json?.error?.code], [400, 'invalid_request'])
  checkTrue(`pull ${name} is declared`, declared('pullNoticesV1', response))
}
const notJson = await mainClient.pull(undefined, { raw: 'no es json', reachesPort: false })
check('pull refuses a body that is not JSON', [notJson.status, notJson.json?.error?.code], [400, 'invalid_request'])
const arrayBody = await mainClient.pull([], { reachesPort: false })
check('pull refuses an array body', arrayBody.status, 400)
const tooLarge = await mainClient.pull(undefined, { raw: JSON.stringify({ wait_ms: 0, limit: 1, pad: 'x'.repeat(5000) }), reachesPort: false })
check('pull refuses a body over the cap', [tooLarge.status, tooLarge.json?.error?.code], [413, 'body_too_large'])
checkTrue('the oversized body is declared', declared('pullNoticesV1', tooLarge))

const invalidConfirms = [
  ['a missing receipt', { delivery_id: 'dlv-a-1' }],
  ['a missing delivery_id', { receipt: 'r-nada' }],
  ['an extra actor selector', { delivery_id: 'dlv-a-1', receipt: 'r-nada', principal: 'person:b' }],
  ['an empty receipt', { delivery_id: 'dlv-a-1', receipt: '' }],
  ['an oversized receipt', { delivery_id: 'dlv-a-1', receipt: 'r'.repeat(1025) }],
  ['an empty delivery_id', { delivery_id: '', receipt: 'r-nada' }],
]
for (const [name, body] of invalidConfirms) {
  const response = await mainClient.confirm(body, { reachesPort: false })
  check(`confirm refuses ${name}`, [response.status, response.json?.error?.code], [400, 'invalid_request'])
  checkTrue(`confirm ${name} is declared`, declared('confirmNoticesV1', response))
}

// Bounds accepted at their edges: empty wait, one item, and the maximum page.
const edge = await mainClient.pull({ wait_ms: 0, limit: 1 })
check('wait_ms 0 with limit 1 answers one item', [edge.status, edge.json.items.length, edge.json.items[0].delivery_id], [200, 1, 'dlv-a-1'])
const page = await mainClient.pull({ wait_ms: 25000, limit: 10 })
check('the maximum page answers the assigned deliveries in order', page.json.items.map((item) => item.delivery_id), ['dlv-a-1', 'dlv-a-3'])
check('the item carries exactly the agreed fields', Object.keys(page.json.items[0]).sort(), [...CONSUMER.item].sort())
check('the item keeps the content intact', page.json.items.map((item) => item.content), ['aviso uno', 'aviso dos'])
checkTrue('every delivered destination is the principal’s own', page.json.items.every((item) => item.destination === 'sesion:a1'))
checkTrue('every budget is a non-negative integer', page.json.items.every((item) => Number.isInteger(item.deliver_within_ms) && item.deliver_within_ms >= 0))
const noDestinations = await mainClient.pull({ wait_ms: 0, limit: 10 }, { token: TOKEN_C })
check('a principal with no assignment gets one empty page', [noDestinations.status, noDestinations.json], [200, { items: [] }])
const other = await mainClient.pull({ wait_ms: 0, limit: 10 }, { token: TOKEN_B })
check('another principal gets only its own delivery', other.json.items.map((item) => item.delivery_id), ['dlv-b-1'])

// ---------------------------------------------------------------------------------------------
// Confirm: its own delivery, principal and current attempt; nothing else is a success.
// ---------------------------------------------------------------------------------------------
const items = page.json.items
const receiptOf = (id) => items.find((item) => item.delivery_id === id).receipt
const confirmed = await mainClient.confirm({ delivery_id: 'dlv-a-1', receipt: receiptOf('dlv-a-1') })
check('the current receipt confirms', [confirmed.status, confirmed.json], [200, { delivery_id: 'dlv-a-1', status: 'confirmed' }])
checkTrue('the confirmation is declared', declared('confirmNoticesV1', confirmed))
const repeated = await mainClient.confirm({ delivery_id: 'dlv-a-1', receipt: receiptOf('dlv-a-1') })
check('repeating the confirmed receipt is durable', [repeated.status, repeated.json.status], [200, 'confirmed'])
const crossReceipt = await mainClient.confirm({ delivery_id: 'dlv-a-1', receipt: receiptOf('dlv-a-3') })
check('another delivery’s receipt does not confirm', [crossReceipt.status, crossReceipt.json], [200, { delivery_id: 'dlv-a-1', status: 'not_current' }])
const crossId = await mainClient.confirm({ delivery_id: 'dlv-a-3', receipt: receiptOf('dlv-a-1') })
check('a receipt does not confirm under another id', [crossId.status, crossId.json.status], [200, 'not_current'])
const foreign = await mainClient.confirm({ delivery_id: 'dlv-a-3', receipt: receiptOf('dlv-a-3') }, { token: TOKEN_B })
check('another principal does not confirm', [foreign.status, foreign.json.status], [200, 'not_current'])
const unknown = await mainClient.confirm({ delivery_id: 'dlv-que-no-existe', receipt: receiptOf('dlv-a-3') })
check('an unknown delivery is not_current', [unknown.status, unknown.json.status], [200, 'not_current'])
check('confirm answers only the agreed fields', Object.keys(confirmed.json).sort(), ['delivery_id', 'status'])

// Nothing else is mounted: no Board publication, inbox, watcher, share or v2 notices route.
const otherRoutes = [
  ['POST', '/api/board/messages'],
  ['GET', '/api/board/inbox/alguna/next'],
  ['GET', '/api/board/watchers/matches'],
  ['POST', '/api/board/babel/share'],
  ['POST', '/api/board/notices/v2/pull'],
  ['GET', '/api/board/notices/v1/pull/extra'],
]
for (const [method, path] of otherRoutes) {
  const response = await request(main.port, { method, path, headers: { authorization: `Bearer ${TOKEN_A}` }, body: method === 'POST' ? {} : undefined })
  check(`${method} ${path} is not mounted`, response.status, 404)
}

const mainStats = await stopChild(main)
check('only the authenticated, well-shaped calls reached Board', [mainStats.stats?.pull, mainStats.stats?.confirm], [mainClient.calls.pull, mainClient.calls.confirm])
check('the bank never logged a receipt or content', /r-dlv|aviso/.test(mainStats.stderr), false)
check('the boundary never threw', mainStats.stats?.threw ?? 0, 0)

// ---------------------------------------------------------------------------------------------
// An expired attempt: issued, then refused; expiry never authorizes a confirmation.
// ---------------------------------------------------------------------------------------------
const shortDeadline = Date.now() + 600
const expiry = await startChild({
  identities: [{ token: TOKEN_A, principal: 'person:a' }],
  assignments: { 'person:a': ['sesion:a1'] },
  deliveries: [{ delivery_id: 'dlv-a-corta', destination: 'sesion:a1', content: 'corto', expiresAt: shortDeadline }],
})
const expiryClient = client(expiry.port)
const offered = await expiryClient.pull({ wait_ms: 0, limit: 1 })
check('the short lease is offered before it expires', [offered.status, offered.json.items.length], [200, 1])
await new Promise((resolve) => setTimeout(resolve, Math.max(0, shortDeadline + 250 - Date.now())))
const expiredConfirm = await expiryClient.confirm({ delivery_id: 'dlv-a-corta', receipt: offered.json.items[0].receipt })
check('an expired attempt does not confirm', [expiredConfirm.status, expiredConfirm.json.status], [200, 'not_current'])
check('the expired attempt answered only the agreed fields', Object.keys(expiredConfirm.json).sort(), ['delivery_id', 'status'])
const expiryStats = await stopChild(expiry)
check('expiry reached Board for both operations', [expiryStats.stats?.pull, expiryStats.stats?.confirm], [1, 1])

// ---------------------------------------------------------------------------------------------
// The boundary fails closed when the port answers outside the contract or cannot answer.
// ---------------------------------------------------------------------------------------------
const variantConfig = (variant) => ({
  ...mainConfig,
  variant,
  identities: [{ token: TOKEN_A, principal: 'person:a' }],
  assignments: { 'person:a': ['sesion:a1'] },
  deliveries: [{ delivery_id: 'dlv-a-1', destination: 'sesion:a1', content: 'aviso uno', expiresAt: lease }],
})
const variants = [
  ['denied', async (port) => {
    const pull = await client(port).pull({ wait_ms: 0, limit: 1 })
    const confirm = await client(port).confirm({ delivery_id: 'dlv-a-1', receipt: 'r-nada' })
    return { pull, confirm }
  }],
  ['unavailable', async (port) => ({ pull: await client(port).pull({ wait_ms: 0, limit: 1 }) })],
  ['authenticator_throws', async (port) => ({ pull: await client(port).pull({ wait_ms: 0, limit: 1 }) })],
  ['content_over_limit', async (port) => ({ pull: await client(port).pull({ wait_ms: 0, limit: 1 }) })],
  ['too_many_items', async (port) => ({ pull: await client(port).pull({ wait_ms: 0, limit: 10 }) })],
  ['wrong_confirm_id', async (port) => {
    const pull = await client(port).pull({ wait_ms: 0, limit: 1 })
    const confirm = await client(port).confirm({ delivery_id: 'dlv-a-1', receipt: pull.json.items[0].receipt })
    return { pull, confirm }
  }],
  ['unknown_confirm_status', async (port) => {
    const pull = await client(port).pull({ wait_ms: 0, limit: 1 })
    const confirm = await client(port).confirm({ delivery_id: 'dlv-a-1', receipt: pull.json.items[0].receipt })
    return { pull, confirm }
  }],
]
// The variant fixes only the port's answer; a pull may still be valid where only the confirm lies.
const expectedVariant = {
  denied: { pull: [403, 'not_authorized'], confirm: [403, 'not_authorized'] },
  unavailable: { pull: [503, 'board_unavailable'] },
  authenticator_throws: { pull: [503, 'board_unavailable'] },
  content_over_limit: { pull: [502, 'board_malformed'] },
  too_many_items: { pull: [502, 'board_malformed'] },
  wrong_confirm_id: { pull: [200, null], confirm: [502, 'board_malformed'] },
  unknown_confirm_status: { pull: [200, null], confirm: [502, 'board_malformed'] },
}
for (const [variant, drive] of variants) {
  const entry = await startChild(variantConfig(variant))
  const answers = await drive(entry.port)
  for (const [operation, response] of Object.entries(answers)) {
    if (!response) continue
    const [status, code] = expectedVariant[variant][operation] ?? [null, null]
    if (status === null) continue
    check(`${variant}: ${operation} answers ${status} ${code ?? 'without an error code'}`, [response.status, response.json?.error?.code ?? null], [status, code])
    checkTrue(`${variant}: ${operation} answer is declared`, declared(operation === 'pull' ? 'pullNoticesV1' : 'confirmNoticesV1', response))
  }
  // Nothing malformed is delivered: the page is refused whole, so no item crosses the boundary.
  if (variant === 'content_over_limit' || variant === 'too_many_items') check(`${variant}: nothing is delivered`, answers.pull.json?.items, undefined)
  const stats = await stopChild(entry)
  check(`${variant}: the bank never logged a receipt or content`, /r-dlv|aviso/.test(stats.stderr), false)
}

const failed = checks.filter((one) => !one.ok)
process.stdout.write(`${JSON.stringify({
  bench: 'notices-v1',
  descriptorVersion: descriptor.version,
  consumerPin: 'dd5ed31c5d034117750523a0bd296dce3d19fe6f',
  checks: checks.length,
  passed: checks.length - failed.length,
  failed,
  observedRefusals: [...observed.values()],
}, null, 2)}\n`)
process.exit(failed.length === 0 ? 0 : 1)
