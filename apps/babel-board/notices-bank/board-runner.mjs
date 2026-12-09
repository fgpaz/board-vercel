// Isolated acceptance runner for the real-board notices bank (#14661).
//
// It starts one persistent Board on a throwaway directory with the product's local backend, posts
// one real message through `POST /api/board/messages` as an independent synthetic publisher, and
// pulls/confirms it through the two notices v1 POSTs as a separate synthetic transport. The notice
// source is Board's own read API over the persisted message, never a synthetic port and never
// Board's SQL. Delivery state lives in the bank's own SQLite file: no message body, no receipt
// value, no Board table touched.
//
// Usage: node apps/babel-board/notices-bank/board-runner.mjs
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const childPath = join(here, 'real-board-child.mjs')
const CHANNEL = 'bots/bank'
const DESTINATION = 'session:bank-a'
const ISSUER = 'https://bank.example.com'
const TEXT = 'aviso real desde un Board local persistente'

const checks = []
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  checks.push({ name, ok, ...(ok ? {} : { expected, actual }) })
  if (!ok) process.stderr.write(`FAIL ${name}\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}\n`)
  return ok
}
const checkTrue = (name, actual) => check(name, actual === true, true)

function request(port, { method = 'GET', path, token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const sent = { ...headers }
    let payload
    if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body), 'utf8')
      sent['content-type'] = 'application/json'
      sent['content-length'] = String(payload.length)
    }
    if (token) sent.authorization = `Bearer ${token}`
    const outgoing = http.request({ host: '127.0.0.1', port, method, path, headers: sent }, (response) => {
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
    outgoing.end(payload)
  })
}

function startChild(configPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [childPath, configPath], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`the bank did not start: ${stderr.slice(-800)}`)), 20000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      const newline = stdout.indexOf('\n')
      if (newline < 0) return
      clearTimeout(timer)
      let ready
      try { ready = JSON.parse(stdout.slice(0, newline)) } catch (error) {
        reject(new Error(`unreadable ready line: ${error.message}`))
        return
      }
      if (ready.ready !== true) {
        reject(new Error(`the bank refused to start: ${ready.error ?? 'unknown'}`))
        return
      }
      resolve({ child, port: ready.port, ready, stderr: () => stderr, stdout: () => stdout })
    })
    child.on('exit', (code) => { clearTimeout(timer); if (!stdout.includes('\n')) reject(new Error(`the bank exited ${code}: ${stderr.slice(-800)}`)) })
  })
}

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

const root = await mkdtemp(join(tmpdir(), 'babel-board-notices-real-'))
const dataDir = join(root, 'board')
const publisherToken = randomBytes(32).toString('base64url')
const transportToken = randomBytes(32).toString('base64url')
const config = {
  dataDir,
  deliveryDb: join(root, 'bank', 'deliveries.db'),
  issuer: ISSUER,
  channel: CHANNEL,
  destination: DESTINATION,
  identities: [
    { role: 'publisher', token: publisherToken, sub: 'publisher', handle: 'publisher@bank' },
    { role: 'transport', token: transportToken, sub: 'transport', handle: 'transport@bank' },
  ],
}
const configPath = join(root, 'child.json')
await writeFile(configPath, JSON.stringify(config), { mode: 0o600 })

const bank = await startChild(configPath)
await unlink(configPath)
const { port } = bank
let observedMessageId = null
const publisher = (options) => request(port, { ...options, token: publisherToken })
const transport = (options) => request(port, { ...options, token: transportToken })

try {
  // The published boundary is the versioned descriptor, not an invented surface.
  check('descriptor version', bank.ready.descriptor.version, '1')
  check('descriptor publishes exactly the two POSTs', bank.ready.descriptor.operations.map((one) => [one.method, one.path]), [
    ['POST', '/api/board/notices/v1/pull'],
    ['POST', '/api/board/notices/v1/confirm'],
  ])
  check('the pending product port stays declared pending', bank.ready.descriptor.port.status, 'pending')
  const served = await request(port, { path: '/__bank/descriptor' })
  check('the bank serves the same descriptor', [served.status, served.json?.descriptor?.version], [200, '1'])

  // Two independent synthetic identities, each verified by Board's injected authenticator.
  const publisherMe = await publisher({ path: '/api/board/me' })
  const transportMe = await transport({ path: '/api/board/me' })
  check('the publisher is a verified independent principal', publisherMe.status, 200)
  check('the transport is a verified independent principal', transportMe.status, 200)
  check('the two identities differ', publisherMe.json?.principal === transportMe.json?.principal, false)
  const transportPost = await transport({
    method: 'POST',
    path: '/api/board/messages',
    body: { channel: CHANNEL, text: 'not allowed', labels: { to: DESTINATION, kind: 'request' } },
  })
  check('the transport cannot publish', transportPost.status, 403)

  // The real fact: one message persisted by the running Board through its normal API.
  const posted = await publisher({
    method: 'POST',
    path: '/api/board/messages',
    body: { channel: CHANNEL, text: TEXT, labels: { to: DESTINATION, kind: 'request' }, idempotencyKey: 'bank-14661-fact-1' },
  })
  check('the real Board accepts the publication', posted.status, 201)
  const messageId = posted.json?.message?.id
  observedMessageId = messageId ?? null
  checkTrue('the publication has a Board message ID', typeof messageId === 'string' && messageId.length > 0)
  check('the persisted message keeps its explicit labels', posted.json?.message?.labels, { to: DESTINATION, kind: 'request' })

  // The source is the persisted message; the transport has no public history access.
  const reread = await publisher({ path: `/api/board/messages/${encodeURIComponent(messageId)}` })
  check('the publisher reads the persisted message', [reread.status, reread.json?.message?.id, reread.json?.message?.text], [200, messageId, TEXT])
  check('the transport cannot access history', (await transport({ path: '/api/board/messages' })).status, 403)

  // First pull: a stable delivery ID and a receipt bound to this attempt.
  const first = await transport({ method: 'POST', path: '/api/board/notices/v1/pull', body: { wait_ms: 0, limit: 5 } })
  check('pull answers one item', [first.status, first.json?.items?.length], [200, 1])
  const deliveryId = first.json?.items?.[0]?.delivery_id
  const firstReceipt = first.json?.items?.[0]?.receipt
  check('the item carries the persisted content and destination', [first.json?.items?.[0]?.content, first.json?.items?.[0]?.destination], [TEXT, DESTINATION])
  checkTrue('the delivery ID is stable-shaped and opaque', typeof deliveryId === 'string' && deliveryId.startsWith('dlv-') && deliveryId.length <= 128)

  // Second pull: the same delivery, a new attempt and a new receipt.
  const second = await transport({ method: 'POST', path: '/api/board/notices/v1/pull', body: { wait_ms: 0, limit: 5 } })
  check('the same delivery is reissued under the same ID', [second.status, second.json?.items?.[0]?.delivery_id], [200, deliveryId])
  const secondReceipt = second.json?.items?.[0]?.receipt
  check('a new attempt carries a new receipt', firstReceipt === secondReceipt, false)

  // The previous attempt is no longer current; only the current one confirms.
  const stale = await transport({ method: 'POST', path: '/api/board/notices/v1/confirm', body: { delivery_id: deliveryId, receipt: firstReceipt } })
  check('a replaced attempt does not confirm', [stale.status, stale.json?.status], [200, 'not_current'])
  const confirmed = await transport({ method: 'POST', path: '/api/board/notices/v1/confirm', body: { delivery_id: deliveryId, receipt: secondReceipt } })
  check('the current attempt confirms once', [confirmed.status, confirmed.json], [200, { delivery_id: deliveryId, status: 'confirmed' }])
  const repeated = await transport({ method: 'POST', path: '/api/board/notices/v1/confirm', body: { delivery_id: deliveryId, receipt: secondReceipt } })
  check('repeating the confirmed receipt answers confirmed', [repeated.status, repeated.json?.status], [200, 'confirmed'])
  const wrongReceipt = await transport({ method: 'POST', path: '/api/board/notices/v1/confirm', body: { delivery_id: deliveryId, receipt: 'not-the-receipt' } })
  check('another receipt does not confirm a confirmed delivery', [wrongReceipt.status, wrongReceipt.json?.status], [200, 'not_current'])
  const foreign = await publisher({ method: 'POST', path: '/api/board/notices/v1/confirm', body: { delivery_id: deliveryId, receipt: secondReceipt } })
  check('another principal cannot confirm', [foreign.status, foreign.json?.error?.code], [403, 'not_authorized'])

  // A confirmed delivery is not handed out again.
  const after = await transport({ method: 'POST', path: '/api/board/notices/v1/pull', body: { wait_ms: 0, limit: 5 } })
  check('the confirmed delivery is not redelivered', [after.status, after.json?.items?.length], [200, 0])

  // Explicit labels: a message with no `to` never becomes a notice.
  const unaddressed = await publisher({
    method: 'POST',
    path: '/api/board/messages',
    body: { channel: CHANNEL, text: 'sin destino', labels: { kind: 'request' }, idempotencyKey: 'bank-14661-fact-2' },
  })
  check('an unaddressed message is accepted by Board', unaddressed.status, 201)
  const unaddressedPull = await transport({ method: 'POST', path: '/api/board/notices/v1/pull', body: { wait_ms: 0, limit: 5 } })
  check('no explicit destination, no notice', [unaddressedPull.status, unaddressedPull.json?.items?.length], [200, 0])

  // Read-only proof by delivery ID, from the bank's own store: state and IDs, never content or a receipt.
  const proof = await request(port, { path: `/__bank/receipt/${encodeURIComponent(deliveryId)}`, token: publisherToken })
  check('the receipt by ID is readable', proof.status, 200)
  check('the proof names the Board message, destination and state', [proof.json?.message_id, proof.json?.destination, proof.json?.state], [messageId, DESTINATION, 'confirmed'])
  check('the proof keeps no content or receipt value', ['content', 'receipt', 'text'].filter((key) => Object.hasOwn(proof.json ?? {}, key)), [])
  check('the proof records one durable confirmation', proof.json?.confirmed_attempt, 2)
  check('the proof counts the two attempts', proof.json?.attempts, 2)

  // Board's persisted fact is untouched by the notice flow.
  const finalFact = await publisher({ path: `/api/board/messages/${encodeURIComponent(messageId)}` })
  check('the persisted message is unchanged', [finalFact.json?.message?.text, finalFact.json?.message?.labels], [TEXT, { to: DESTINATION, kind: 'request' }])
} catch (error) {
  checks.push({ name: 'runner', ok: false, error: String(error?.stack ?? error) })
} finally {
  const stopped = await stopChild(bank)
  check('the bank never logged a receipt or content', /aviso real|c2VjcmV0|receipt/.test(stopped.stderr), false)
  const stored = [config.deliveryDb, `${config.deliveryDb}-wal`, `${config.deliveryDb}-shm`]
  const bytes = (await Promise.all(stored.map((path) => readFile(path).catch(() => Buffer.alloc(0))))).reduce((all, one) => Buffer.concat([all, one]), Buffer.alloc(0))
  check('the delivery store keeps no message body', bytes.includes(Buffer.from(TEXT, 'utf8')), false)
  await rm(root, { recursive: true, force: true })
}

const failed = checks.filter((one) => !one.ok)
const report = {
  bench: 'notices-v1-real-board',
  front: '14661',
  base: '0b6b80d0920f7bc97d8ba3ca39df03612692d958',
  board: 'real local persistent Board (local backend, throwaway directory)',
  source: 'Board read API over the persisted message, not Board SQL',
  deliveryState: 'bank-owned SQLite, no message body and no receipt value',
  descriptor: bank.ready.descriptor,
  instructions: {
    start: 'node apps/babel-board/notices-bank/board-runner.mjs',
    publish: 'POST /api/board/messages with the publisher Bearer token from the throwaway child config, body {channel,text,labels:{to,kind}}',
    readReceiptById: 'GET /__bank/receipt/<delivery_id> (read-only; state, Board message ID, attempts and confirmation; no content, no receipt value)',
    descriptor: 'GET /__bank/descriptor',
  },
  checks: checks.length,
  passed: checks.length - failed.length,
  failed,
  observed: {
    messageId: observedMessageId,
  },
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
process.exit(failed.length === 0 ? 0 : 1)
