// Preview D2 entrypoint (#6553). This is the only process that wires the trial gate, the D2
// verifier, its durable one-use ledger and the Board ACL together. `server.mjs` neither imports
// this file nor reads its configuration, so an ordinary deployment can never enable it with an
// environment variable.
//
// The raw Node request is the frontier: one signed Access assertion is consumed as the door, the
// rest of the raw headers and the bounded body are verified as the D2 request, and only the
// verified method, target, body and media types become a Board `Request`. The verified D1
// principal reaches Board through a private WeakMap keyed by that exact `Headers` object, never
// through a header, a bearer token, `app.as` or an administrator shortcut. There is no fallback
// to the legacy verifier when the trial gate or D2 fails, and no inspector, sync, attachment or
// share route: anything the trial config does not name is denied before Board sees it.
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { board, markVerified } from '@vercel/board/local-server'
import { local } from '@vercel/board/backend-local'
import { cloudflareAccess } from './access.mjs'
import { ensureAccessGrants } from './grants.mjs'
import { shareGrantPolicy } from './share.mjs'
import { acceptRequest } from './d2/accept.mjs'
import { collectRequest } from './d2/verify.mjs'
import { loadPreviewConfig } from './d2/preview-config.mjs'
import { initPreviewLedger, openPreviewLedger } from './d2/preview-ledger.mjs'

const MODES = new Set(['init', 'open'])
const ACCESS_HEADER = 'cf-access-jwt-assertion'

function required(name) {
  const value = process.env[name]
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) throw new TypeError(`${name} is required`)
  return value
}

function previewPort() {
  const raw = required('BOARD_PREVIEW_PORT')
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('BOARD_PREVIEW_PORT must be a TCP port')
  return port
}

/**
 * One signed assertion, from the header only. Duplicates, a joined value or a cookie make the door
 * ambiguous, so they deny instead of choosing one.
 */
function singleAssertion(rawHeaders) {
  if (!Array.isArray(rawHeaders) || rawHeaders.length % 2 !== 0) return null
  let assertion = null
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index]
    if (typeof name !== 'string') return null
    const lower = name.toLowerCase()
    if (lower === 'cookie') return null
    if (lower !== ACCESS_HEADER) continue
    if (assertion !== null) return null
    const value = rawHeaders[index + 1]
    if (typeof value !== 'string' || value.length === 0 || value.includes(',')) return null
    assertion = value
  }
  return assertion
}

/** Keep every raw header pair except the consumed access assertion and the declared edge transport. */
function projectHeaders(rawHeaders, transitHeaders) {
  const kept = []
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const lower = String(rawHeaders[index]).toLowerCase()
    if (lower === ACCESS_HEADER || transitHeaders.has(lower)) continue
    kept.push(rawHeaders[index], rawHeaders[index + 1])
  }
  return kept
}

const reply = (outgoing, status, code) => {
  if (outgoing.headersSent) return outgoing.destroy()
  outgoing.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  outgoing.end(`${JSON.stringify({ error: { code } })}\n`)
}

async function main() {
  const configPath = required('BOARD_PREVIEW_CONFIG')
  const dataDir = required('BOARD_PREVIEW_DATA_DIR')
  const mode = required('BOARD_PREVIEW_LEDGER_MODE')
  if (!MODES.has(mode)) throw new TypeError('BOARD_PREVIEW_LEDGER_MODE must be init or open')
  const port = mode === 'open' ? previewPort() : null
  const config = loadPreviewConfig({ configPath, dataDir })

  if (mode === 'init') {
    const { ledger, continuity } = initPreviewLedger({ path: config.ledger.path, ledgerId: config.ledger.id, continuityPath: config.ledger.continuityPath })
    ledger.close()
    process.stdout.write(`${JSON.stringify({ initialized: true, ledgerId: continuity.ledgerId, initializedAt: continuity.initializedAt })}\n`)
    return
  }

  const { ledger } = openPreviewLedger({ path: config.ledger.path, ledgerId: config.ledger.id, continuityPath: config.ledger.continuityPath })
  const access = cloudflareAccess({
    teamDomain: config.teamDomain,
    audience: config.legacyAudience,
    people: config.people,
    installations: new Map(),
    trialGate: config.gate,
  })
  if (typeof access.checkTrialGate !== 'function') throw new TypeError('the trial gate is not bound')

  const principal = markVerified(config.principal)
  // The exact `Headers` object Board passes to `authenticate` is the only key to this principal.
  const verifiedHeaders = new WeakMap()
  const backend = local({ dir: dataDir })
  const app = board({
    backend,
    authenticate: async ({ headers }) => verifiedHeaders.get(headers) ?? null,
    url: config.origin,
    // The same grant frontier as the ordinary deployment: no `shared/v2/` grant but a share's own.
    grantPolicy: shareGrantPolicy({ issuer: config.issuer }),
  })
  // Ordinary upstream grants, reconciled on the preview's own volume: the trial principal gets
  // what the tenant's seed already gives that installation, nothing more.
  await ensureAccessGrants(app, config.issuer, config.people, new Map())

  const receive = async (incoming, outgoing) => {
    try {
      if (incoming.method !== 'GET' && incoming.method !== 'POST') return reply(outgoing, 405, 'method_not_admitted')
      const assertion = singleAssertion(incoming.rawHeaders)
      if (!assertion) return reply(outgoing, 401, 'door_not_admitted')
      const doorHeaders = new Headers()
      doorHeaders.set(ACCESS_HEADER, assertion)
      const gate = await access.checkTrialGate(doorHeaders).catch(() => null)
      if (!gate || gate.audience !== config.gate.audience) return reply(outgoing, 401, 'door_not_admitted')

      const collected = await collectRequest(incoming, { maxBodyBytes: config.limits.maxBodyBytes })
      if (!collected.ok) return reply(outgoing, collected.code === 'body_too_large' ? 413 : 400, collected.code)
      const request = collected.request
      if (!Array.isArray(request.rawHeaders)) return reply(outgoing, 401, 'headers_unreadable')
      request.rawHeaders = projectHeaders(request.rawHeaders, config.transitHeaders)

      const facts = {
        access: { admitted: true },
        destination: config.destination,
        registry: { ...config.registry, active: true },
        now: Math.floor(Date.now() / 1000),
        scope: config.scope,
      }
      const accepted = acceptRequest({ request, facts, limits: config.limits, ledger })
      if (!accepted.ok) return reply(outgoing, accepted.code === 'body_too_large' ? 413 : 401, accepted.code)
      const verified = accepted.verified
      if (verified.principal !== principal.id) return reply(outgoing, 401, 'principal_mismatch')

      const target = new URL(verified.target, config.origin)
      if (target.origin !== config.origin) return reply(outgoing, 401, 'origin_mismatch')
      const headers = new Headers({ accept: verified.accept })
      if (verified.contentType !== null) headers.set('content-type', verified.contentType)
      const init = verified.method === 'GET'
        ? { method: verified.method, headers }
        : { method: verified.method, headers, body: verified.body }
      const boardRequest = new Request(target, init)
      verifiedHeaders.set(boardRequest.headers, principal)

      const response = await app.fetch(boardRequest)
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing)
      else outgoing.end()
    } catch {
      reply(outgoing, 500, 'internal_error')
    }
  }

  const server = createServer({ maxHeaderSize: 16 * 1024 }, (incoming, outgoing) => { void receive(incoming, outgoing) })
  server.listen(port, '0.0.0.0')

  let closing = false
  const close = () => {
    if (closing) return
    closing = true
    server.close(async () => {
      ledger.close()
      await backend.close().catch(() => {})
      process.exit(0)
    })
  }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}

main().catch((error) => {
  const code = typeof error?.code === 'string' ? error.code : (error?.name ?? 'preview_unavailable')
  const message = code === 'TypeError' || code === 'Error' ? String(error?.message ?? '').slice(0, 240) : undefined
  process.stderr.write(`${JSON.stringify({ ready: false, error: code, ...(message ? { message } : {}) })}\n`)
  process.exit(1)
})
