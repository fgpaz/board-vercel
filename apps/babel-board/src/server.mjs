import { createServer } from 'node:http'
import { registro } from './registro.mjs'
import {matchWindow} from './match-window.mjs'
import { legacyPosts } from './legacy-posts.mjs'
import { directFiles } from './direct-files.mjs'
import { messageEvidence } from './message-evidence.mjs'
import { grupos } from './grupos.mjs'
import { grantWriter } from './grant-writer.mjs'
import { requestTargets } from './request-target.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { DatabaseSync, backup } from 'node:sqlite'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { inspector } from '@vercel/board/inspect'
import { accessAssertion, cloudflareAccess, parseBoardInstallations, parseBoardPeople } from './access.mjs'
import { cavernaApiAuth } from './caverna-auth.mjs'

import { ensureAccessGrants } from './grants.mjs'
import { attachmentReceipts } from './attachments.mjs'
import { sensitiveNotices } from './notices.mjs'
import { boardInbox, personOf, readConfig, startDigest } from './inbox.mjs'
import { labelPolicy } from './label-policy.mjs'
import { DELIVERY_PATH, DELIVERY_ROUTE, deliveryOf, deliveryOpenApi, DeliveryError } from './delivery.mjs'
import { projectProjection } from './project-projection.mjs'
import { PROJECTION_PATH, projectionPublicationConfig, projectionReceiver } from './project-receiver.mjs'
import { protectedResource } from './protected-resource.mjs'
import { boardOperationScope } from './board-operations.mjs'
import { boardMcp, boardTools, MCP_PATHS } from './mcp.mjs'
import { createMcpObserver } from './mcp-observe.mjs'
import { closeBoard, pendingWork } from './close-board.mjs'
import { idempotentWrites } from './idempotency.mjs'
import { executorThreadMount } from './executor-thread-mount.mjs'
import { observationStore } from './observation-store.mjs'
import { MEMBERSHIP_PATH, membershipPhotoConfig, membershipRoute } from './board-membership-route.mjs'
import { createDeviceReaderGate } from './device-reader.mjs'
import { startPrivateListener } from './private-listener.mjs'
import { fixedCanaryRead } from './notices-v1/canary-port.mjs'
import { canaryNoticesV1Config, createCanaryNoticesV1 } from './notices-v1/canary-mount.mjs'
import { SHARE_PATH, ShareError, shareOpenApi, sharePeople, shareRequester } from './share.mjs'

const port = Number(process.env.PORT ?? 3000)
const dataDir = process.env.BOARD_DATA_DIR ?? '/data'
const publicUrl = process.env.BOARD_URL
const teamDomain = process.env.CLOUDFLARE_ACCESS_TEAM_DOMAIN
const audience = process.env.CLOUDFLARE_ACCESS_AUD
const people = parseBoardPeople(process.env.BOARD_PEOPLE)
const installations = parseBoardInstallations(process.env.BOARD_INSTALLATIONS, people)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('PORT must be a valid TCP port')
if (!publicUrl || !teamDomain || !audience) throw new TypeError('BOARD_URL, CLOUDFLARE_ACCESS_TEAM_DOMAIN, and CLOUDFLARE_ACCESS_AUD are required')
const boardUrl = new URL(publicUrl)
if (boardUrl.protocol !== 'https:' || boardUrl.username || boardUrl.password || boardUrl.pathname !== '/' || boardUrl.search || boardUrl.hash)
  throw new TypeError('BOARD_URL must be the public https origin of the Board')
// The immutable selector is deployment configuration, never request input.
const noticesCanary = canaryNoticesV1Config(process.env)

const issuer = new URL(teamDomain.includes('://') ? teamDomain : `https://${teamDomain}`).origin
// Project projections add access to what the grants give; Board 0.89.0 only lets a host narrow it.
if ((process.env.BOARD_CAVERNA ?? 'off') !== 'off' || (process.env.BOARD_CAVERNA_PUBLICATION ?? 'off') !== 'off')
  throw new Error('This release does not serve project projections')
const privateMode = process.env.BOARD_PRIVATE_READER ?? 'off'
if (!['off', 'on'].includes(privateMode)) throw new TypeError('BOARD_PRIVATE_READER is off or on')
const backend = grantWriter(local({ dir: dataDir }), dataDir, issuer)
const access = cloudflareAccess({ teamDomain, audience, people, installations })
const membershipPhoto = membershipPhotoConfig(process.env, {
  dir: dataDir, origin: boardUrl.origin, teamDomain, humanAudience: audience,
})
const membership = membershipPhoto === null ? null : membershipRoute(membershipPhoto)
const publicAuthenticate = cavernaApiAuth({ env: process.env, access, custody: membership?.readers, teamDomain, people, installations, allowInstallationDevices: true, allowReaderDevices: false })
const mcpContext = new AsyncLocalStorage()
const targets = requestTargets()
const verifyTarget = targets.wrap(publicAuthenticate)
async function serve(request) {
  const res = await targets.fetch(app, request)
  const path = mountRelative(new URL(request.url).pathname)
  if (!res.ok || request.method !== 'GET' || !/^\/(messages(?:\/[0-9]+)?|threads|tasks)$/.test(path)
      || !res.headers.get('content-type')?.startsWith('application/json')) return res
  const headers = new Headers(res.headers)
  for (const key of ['content-length','etag','digest']) headers.delete(key)
  return Response.json(messageEvidence(dataDir, await res.json()), {status: res.status, headers})
}
// The private reader's requests carry only the listener's one-time credential, through its gate.
const privateContext = privateMode === 'on' ? new AsyncLocalStorage() : null
const readerGate = privateMode === 'on' ? createDeviceReaderGate({ trust: backend.trust }) : null
const privateAuthenticate = readerGate?.wrapAuthenticate((request) => {
  const capability = privateContext.getStore()
  return capability && request.credential === capability.credential ? capability.principal : null
})
async function authenticate(request) {
  if (privateContext?.getStore()) return privateAuthenticate(request)
  const capability = mcpContext.getStore()
  if (capability && request.credential === capability.credential) return capability.principal
  if (typeof request.credential === 'string' && request.credential.startsWith('board-private-')) return null
  return verifyTarget(request)
}
const protectedBoard = (process.env.BOARD_CAVERNA_API ?? 'off') === 'on'
  ? protectedResource({
    origin: boardUrl.origin,
    issuer: process.env.BOARD_CAVERNA_API_ISSUER,
  })
  : null
const challengeFor = (incoming) => {
  const scope = boardOperationScope(incoming?.method ?? 'GET', incoming?.url ?? '/')
  return scope === null ? protectedBoard.challenge : protectedBoard.challengeFor(scope)
}
const unauthorizedHeaders = (incoming) => ({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  ...(protectedBoard ? { 'www-authenticate': challengeFor(incoming) } : {}),
})
const files = directFiles({ dir: dataDir, origin: boardUrl.origin, send: serve })
await files.sweep()
const work = pendingWork()
const cleanupTimer = setInterval(() => work.run(() => files.sweep()).catch(() => console.error('Board upload cleanup failed')), 15 * 60 * 1000).unref()
const receipts = attachmentReceipts({ dataDir, directFiles: files })
// A sensitive `config` key tells its administrators at once; every other watcher keeps its own channel.
const notices = sensitiveNotices({ people })
// Each person's inbox: immediate entries as messages arrive, and the digest on this process's timer.
const inbox = boardInbox({ people, boardUrl: boardUrl.origin })
// Caverna's project copy, off by default: with it off, nothing reads its store and no request changes.
// Turned on, it only adds `project/<slug>/` to the Access a person resolves, and a deployment with no
// copy keeps that family as closed as it is now. A snapshot arrives by HTTP only with
// BOARD_CAVERNA_PUBLICATION=on, which is off by default too (see project-receiver.mjs).
const cavernaMode = (process.env.BOARD_CAVERNA ?? 'off').trim().toLowerCase()
if (cavernaMode !== 'off' && cavernaMode !== 'on') throw new TypeError('BOARD_CAVERNA is off or on')
const publication = projectionPublicationConfig(process.env, { origin: boardUrl.origin })
const projection = cavernaMode === 'off' ? null : projectProjection({
  dir: dataDir,
  tenant: process.env.BOARD_CAVERNA_TENANT ?? '',
  leaseMs: Number(process.env.BOARD_CAVERNA_LEASE_MS),
  known: (userId) => people.has(userId),
  publication: publication?.binding,
})
const publicationReceiver = publication === null ? null : projectionReceiver({ ...publication, projection })
// C5 bot reader (#37655): off by default, private listener only.
const executorReader = executorThreadMount({ env: process.env, trust: backend.trust })
const app = board({
  backend,
  authenticate: executorReader.wrapAuthenticate(authenticate),
  url: boardUrl.origin,
  middleware: [labelPolicy({ readPolicy: async (internal) => {
    const record = await readConfig(internal, 'config', 'board.label-schemas')
    if (!record) return null
    if (record.value === null) throw new Error('invalid board.label-schemas configuration')
    return record.value
  } })],
  watch: { ...receipts.watch, ...notices.watch, ...inbox.watch },
})
// The canary shares the membership photo's read face, never its write; without a current photo to
// authenticate against, it refuses to be composed at all (complete configuration or fail closed).
const noticesV1 = noticesCanary === null ? null : createCanaryNoticesV1({
  config: noticesCanary,
  dataDir,
  origin: boardUrl.origin,
  custody: membership?.readers ?? null,
  readCanary: fixedCanaryRead(app, noticesCanary.selector),
})
receipts.start(app)
// This deployment is one long-running container (compose.yaml, one replica): a timer here is the
// server-side schedule. Each person's effective `board.inbox` decides when their digest sends.
startDigest(app, { people, boardUrl: boardUrl.origin, delivered: inbox.delivered })

// These are ordinary upstream grants; the board does not implement a second authorization engine.
await ensureAccessGrants(app, issuer, people, installations)
const shareGroup = grupos(app, issuer)

// Board's own tool list for the common connector: there only with the Caverna API on.
const history = protectedBoard ? legacyPosts(dataDir) : null
const postLedger = registro(join(dataDir, 'mcp-posts.sqlite'))
const writes = idempotentWrites({ ledger: postLedger, path: request => mountRelative(new URL(request.url).pathname) })
// Opt-in test outbox; this fixture is not a production telemetry receiver.
const matchTrial = process.env.BOARD_TEST_MATCHES==='on'
const observations = protectedBoard && process.env.BOARD_TEST_OBSERVATIONS === 'on'
  ? observationStore(join(dataDir,'mcp-test-events.sqlite')) : null
const observed = observations
  ? createMcpObserver({
      service:'board', environment:'trial', version:'0.89.0', traffic:'test',
      tools:boardTools(matchTrial).map(tool => tool.name), store:observations,
      emit:async () => { throw new Error('no external receiver configured for the trial') },
    }) : null
const mcp = protectedBoard
  ? boardMcp({
    app,
    authenticate: publicAuthenticate,
    reservePost: postLedger.reservePost,
    historicalPost: history.find,
    remaining:matchTrial?(owner,matches)=>matchWindow(dataDir,owner,matches):undefined,
    observer: observed,
    send: async (request) => receipts.gone(request, await files.fetch(request), app),
    context: mcpContext,
    origin: boardUrl.origin,
  })
  : null

// The upstream inspector keeps its own-board proxy; this wrapper sends that proxy through the
// same Access verifier as every other API request, without modifying upstream inspector code.
const inspectorContext = new AsyncLocalStorage()
const inspectorBoard = new Proxy(app, {
  get(target, key) {
    if (key === 'request') return async (path, init = {}) => {
      const incoming = inspectorContext.getStore()
      if (!incoming) throw new Error('inspector request context missing')
      const { as, ...requestInit } = init
      const headers = new Headers(requestInit.headers)
      const { assertion } = accessAssertion(incoming.headers)
      if (assertion) headers.set('cf-access-jwt-assertion', assertion)
      const profile = incoming.headers.get('x-board-profile')
      if (as !== null && as !== undefined && profile) headers.set('x-board-profile', profile)
      const request = new Request(new URL(path, boardUrl.origin), { ...requestInit, headers })
      const checked = await editBodyGuard(request)
      return checked instanceof Response ? checked : receipts.gone(checked, await writes(checked, r => files.fetch(r)), app)
    }
    const value = Reflect.get(target, key, target)
    return typeof value === 'function' ? value.bind(target) : value
  },
})
const inspect = inspector({ board: inspectorBoard, basePath: '/inspect' })

// Inspect only the edit body, bounded independently of Content-Length. Preserve the bytes for
// Board's own parser and authorization; the inspector's internal requests cross this same seam.
async function editBodyGuard(request) {
  const path = mountRelative(new URL(request.url).pathname)
  if (request.method !== 'POST' || !/^\/messages\/[^/]+\/edit$/.test(path) || !request.body) return request
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > 64 * 1024) {
      await reader.cancel().catch(() => {})
      return Response.json({ error: { code: 'invalid_request', message: 'edit body too large' } }, { status: 413 })
    }
    chunks.push(value)
  }
  const bytes = Buffer.concat(chunks, size)
  let body
  try { body = JSON.parse(bytes.toString('utf8')) } catch { /* Board reports malformed JSON. */ }
  if (body !== null && typeof body === 'object' && Object.hasOwn(body, 'labels')) {
    return Response.json({ error: { code: 'invalid_request', message: 'labels are not allowed in an edit' } }, { status: 400 })
  }
  return new Request(request.url, { method: request.method, headers: request.headers, signal: request.signal, body: bytes, duplex: 'half' })
}

const dbFile = join(dataDir, 'local.db')
const backupDir = join(dataDir, 'backups')
let initialBackupAttempted = false

let activeBackup, backupTimer, stopping = false
function backupForToday() {
  activeBackup ??= work.run(writeBackup).finally(() => { activeBackup = null })
  return activeBackup
}
async function writeBackup() {
  try {
    await stat(dbFile)
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }

  await mkdir(backupDir, { recursive: true, mode: 0o700 })
  const day = new Date().toISOString().slice(0, 10)
  const destination = join(backupDir, `board-${day}.sqlite`)
  try {
    await stat(destination)
    return true
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  const temporary = `${destination}.${process.pid}.tmp`
  const source = new DatabaseSync(dbFile, { readOnly: true })
  try {
    await backup(source, temporary)
    await rename(temporary, destination)
    return true
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  } finally {
    source.close()
  }
}

function scheduleDailyBackup() {
  if (stopping) return
  const now = new Date()
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
  backupTimer = setTimeout(async () => {
    try {
      await backupForToday()
    } catch {
      process.stderr.write('[board] daily backup failed\n')
    }
    scheduleDailyBackup()
  }, next.getTime() - now.getTime())
  backupTimer.unref()
}
scheduleDailyBackup()

/** A share request's JSON body, up to 64 KB: a set of names, and nothing else to read. */
async function readJson(incoming) {
  const chunks = []
  let size = 0
  for await (const chunk of incoming) {
    size += chunk.length
    if (size > 64 * 1024) throw new ShareError(413, 'body_too_large', 'the body is at most 64 KB')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ShareError(400, 'invalid_json', 'the body is JSON')
  }
}

// Clients reach this board under one mount, `/api/board` (upstream Board's own convention); the
// wrapper's routes below answer at the origin and under that exact mount, never under a prefix a
// caller picks. The rest of the request path reaches upstream untouched, which already serves it.
const MOUNT = '/api/board'

/** A request's path as this wrapper's routes name it: at the origin, or under the board's mount. */
function mountRelative(url) {
  const target = url ?? '/'
  if (target === MOUNT) return '/'
  return target.startsWith(`${MOUNT}/`) ? target.slice(MOUNT.length) : target
}

// This boundary receives Node's unconsumed request and the configured public origin before
// any local handler or URL normalization. It does not authenticate or alter the request.
async function dispatch(incoming, outgoing, origin) {
  // Never let a private reader capability reach the native credential cache from public ingress.
  if (incoming.rawHeaders.some((value, index) => index % 2 === 1 && /board-private-/i.test(value))) {
    outgoing.writeHead(403, { 'cache-control': 'no-store' }); outgoing.end(); return
  }
  if (incoming.url === MEMBERSHIP_PATH && incoming.method === 'POST') {
    if (membership) return membership.receive(incoming, outgoing)
    outgoing.writeHead(404); outgoing.end(); return
  }
  if (publicationReceiver && incoming.url === PROJECTION_PATH && incoming.method === 'POST')
    return publicationReceiver(incoming, outgoing)
  // The notices canary answers only its two literal paths, before any Board handler and before
  // URL normalization. With it off there is no route here and the request reaches Board as before.
  if (noticesV1 && noticesV1.paths.includes((incoming.url ?? '').split('?')[0])) {
    try {
      const response = await noticesV1.handle(incoming)
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing)
      else outgoing.end()
    } catch {
      if (!outgoing.headersSent) {
        outgoing.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        outgoing.end('{"error":"internal_error"}\n')
      } else outgoing.destroy()
    }
    return
  }
  if (incoming.method === 'GET' && incoming.url === '/healthz') {
    outgoing.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    outgoing.end('ok\n')
    return
  }
  const wellKnown = (incoming.url ?? '').split('?')[0]
  if (mcp && MCP_PATHS.includes(wellKnown)) {
    try {
      const headers = new Headers()
      for (const name of ['authorization', 'dpop', 'x-board-can']) if (typeof incoming.headers[name] === 'string') headers.set(name, incoming.headers[name])
      const method = incoming.method ?? 'GET'
      const response = await mcp(new Request(new URL(incoming.url, origin), {
        method,
        headers,
        ...(method === 'GET' || method === 'HEAD' ? {} : { body: Readable.toWeb(incoming), duplex: 'half' }),
      }))
      const responseHeaders = Object.fromEntries(response.headers)
      if (response.status === 401) responseHeaders['www-authenticate'] = protectedBoard.challenge
      outgoing.writeHead(response.status, responseHeaders)
      outgoing.end(Buffer.from(await response.arrayBuffer()))
    } catch {
      if (!outgoing.headersSent) {
        outgoing.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        outgoing.end('{"error":"internal_error"}\n')
      } else outgoing.destroy()
    }
    return
  }
  if (protectedBoard && incoming.method === 'GET'
    && (wellKnown === '/.well-known/oauth-protected-resource' || wellKnown === protectedBoard.metadataPath)) {
    outgoing.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    outgoing.end(`${JSON.stringify(protectedBoard.metadata)}\n`)
    return
  }
  // Why Access does or doesn't make this request someone: names and checks only, no values.
  if (incoming.method === 'GET' && incoming.url === '/people') {
    const headers = new Headers()
    for (const name of ['cf-access-jwt-assertion', 'cookie']) if (typeof incoming.headers[name] === 'string') headers.set(name, incoming.headers[name])
    try {
      const identity = await access({ headers })
      if (!identity) {
        outgoing.writeHead(401, unauthorizedHeaders(incoming))
        outgoing.end('{"error":"unauthorized"}\n')
        return
      }
      const result = [...people.values()].map(({ name, email, admin }) => ({ name, email, admin }))
      outgoing.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      outgoing.end(JSON.stringify(result))
    } catch {
      outgoing.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      outgoing.end('{"error":"internal_error"}\n')
    }
    return
  }
  if (incoming.method === 'GET' && incoming.url === '/access-check') {
    const headers = new Headers()
    for (const name of ['cf-access-jwt-assertion', 'cookie']) if (typeof incoming.headers[name] === 'string') headers.set(name, incoming.headers[name])
    const result = await access.diagnose(headers).catch((error) => ({ error: String(error?.code ?? error?.name ?? 'error') }))
    // The same request as the board sees it: /me as yourself and as a profile. Status and error only.
    const forwarded = new Headers()
    for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === 'string') forwarded.set(name, value)
    const probe = async (profile) => {
      const h = new Headers(forwarded)
      if (profile) h.set('x-board-profile', profile)
      const response = await app.fetch(new Request(new URL('/me', boardUrl.origin), { headers: h }))
      const body = await response.json().catch(() => null)
      return { status: response.status, error: body?.error ?? null, kind: body?.kind ?? null }
    }
    result.me = await probe(null).catch((error) => ({ thrown: String(error?.message ?? error) }))
    result.meAsProfile = await probe('probe').catch((error) => ({ thrown: String(error?.message ?? error) }))
    outgoing.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    outgoing.end(JSON.stringify(result))
    return
  }
  // A person opening the board's address in a browser lands on the inspector; clients keep discovery at /.
  if (incoming.method === 'GET' && incoming.url === '/' && (incoming.headers.accept ?? '').includes('text/html')) {
    outgoing.writeHead(302, { location: '/inspect', 'cache-control': 'no-store' })
    outgoing.end()
    return
  }
  // Everything from here answers where the request names the board itself: the origin, or its mount.
  const path = mountRelative(incoming.url)
  // Discovery publishes the share route too, so a client that admits only published routes reaches it.
  // Its paths stay relative to the mount, so the same document is true at either address.
  if (incoming.method === 'GET' && path === '/openapi.json') {
    try {
      const document = await (await app.request('/openapi.json')).json()
      document.paths = { ...document.paths, [SHARE_PATH]: shareOpenApi, [DELIVERY_PATH]: deliveryOpenApi }
      // Only when the canary is on does discovery name its two operations, and nothing else.
      if (noticesV1) {
        const extra = noticesV1.openapi()
        document.paths = { ...document.paths, ...extra.paths }
        document.components = {
          ...(document.components ?? {}),
          securitySchemes: { ...(document.components?.securitySchemes ?? {}), ...extra.securitySchemes },
        }
      }
      outgoing.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      outgoing.end(`${JSON.stringify(document)}\n`)
    } catch {
      outgoing.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      outgoing.end('{"error":"internal_error"}\n')
    }
    return
  }
  // Anyone shares with anyone here: the caller names the people, and the board grants the set with
  // its own authority, since the design closes shared/ even to administrators.
  if (incoming.method === 'POST' && path === '/babel/share') {
    const reply = (status, body) => {
      outgoing.writeHead(status, status === 401
        ? unauthorizedHeaders(incoming)
        : { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      outgoing.end(`${JSON.stringify(body)}\n`)
    }
    try {
      const headers = new Headers()
      for (const name of ['authorization', 'cf-access-jwt-assertion', 'cookie']) if (typeof incoming.headers[name] === 'string') headers.set(name, incoming.headers[name])
      const identity = await authenticate({ headers, method: incoming.method ?? 'GET', url: new URL(incoming.url ?? '/', origin).href })
      if (!identity) {
        reply(401, { error: { code: 'unauthorized', message: 'unauthenticated' } })
        return
      }
      const caller = shareRequester(identity, people)
      if (!caller) {
        reply(403, { error: { code: 'no_person', message: `${identity.handle} is not a configured person` } })
        return
      }
      reply(200, await shareGroup(sharePeople(await readJson(incoming), caller, people)))
    } catch (error) {
      if (error instanceof ShareError) reply(error.status, { error: { code: error.code, message: error.message } })
      else reply(500, { error: { code: 'internal_error', message: 'internal error' } })
    }
    return
  }

  // A sender reads what its own message delivered, per recipient: the states only, never the
  // recipient's inbox. Board derives them from the entry, an ack on the original and the closure.
  const deliveryId = DELIVERY_ROUTE.exec(path.split('?')[0])
  if (incoming.method === 'GET' && deliveryId) {
    const reply = (status, body) => {
      outgoing.writeHead(status, status === 401
        ? unauthorizedHeaders(incoming)
        : { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      outgoing.end(`${JSON.stringify(body)}\n`)
    }
    try {
      const headers = new Headers()
      for (const name of ['authorization', 'cf-access-jwt-assertion', 'cookie']) if (typeof incoming.headers[name] === 'string') headers.set(name, incoming.headers[name])
      const identity = await authenticate({ headers, method: incoming.method ?? 'GET', url: new URL(incoming.url ?? '/', origin).href })
      if (!identity) {
        reply(401, { error: { code: 'unauthorized', message: 'unauthenticated' } })
        return
      }
      const id = decodeURIComponent(deliveryId[1])
      // The caller's own read of the message: Board's ACL decides whether it can see it at all.
      const seen = await app.fetch(new Request(new URL(`/messages/${encodeURIComponent(id)}`, boardUrl.origin), { headers }))
      if (!seen.ok) {
        reply(seen.status === 403 ? 403 : 404, { error: { code: 'message_not_found', message: 'no message you can read has that id' } })
        return
      }
      const view = await seen.json().catch(() => null)
      const message = view?.message
      const sender = shareRequester(identity, people)
      const author = personOf(message?.author, [...people.keys()])
      const own = (sender !== null && sender === author) || (message?.by?.principal !== undefined && identity.id === message.by.principal)
      if (!own) {
        reply(403, { error: { code: 'not_sender', message: 'only the sender reads the delivery state of a message' } })
        return
      }
      reply(200, await deliveryOf(app, message, { people }))
    } catch (error) {
      if (error instanceof DeliveryError) reply(error.status, { error: { code: error.code, message: error.message } })
      else reply(500, { error: { code: 'internal_error', message: 'internal error' } })
    }
    return
  }

  const controller = new AbortController()
  outgoing.once('close', () => controller.abort(new Error('client disconnected')))
  try {
    const headers = new Headers()
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) for (const item of value) headers.append(name, item)
      else if (value !== undefined) headers.set(name, value)
    }
    const method = incoming.method ?? 'GET'
    const init = { method, headers, signal: controller.signal }
    if (method !== 'GET' && method !== 'HEAD') {
      init.body = Readable.toWeb(incoming)
      init.duplex = 'half'
    }
    const parsedTarget = new URL(incoming.url ?? '/', 'http://board.internal')
    const target = new URL(`${parsedTarget.pathname}${parsedTarget.search}`, origin)
    const request = new Request(target, init)
    const response = target.pathname === '/inspect' || target.pathname.startsWith('/inspect/')
      ? await inspectorContext.run(request, () => inspect(request))
      : await (async () => {
        const checked = await editBodyGuard(request)
        return checked instanceof Response ? checked : receipts.gone(checked, await writes(checked, r => files.fetch(r)), app)
      })()
    const responseHeaders = Object.fromEntries(response.headers)
    if (response.status === 401 && protectedBoard && !responseHeaders['www-authenticate'])
      responseHeaders['www-authenticate'] = challengeFor(incoming)
    outgoing.writeHead(response.status, responseHeaders)
    if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing)
    else outgoing.end()
    void work.run(() => receipts.served(request, response.status, app)).catch(() => process.stderr.write('[board] attachment receipt failed\n'))

    if (!initialBackupAttempted) {
      initialBackupAttempted = true
      void backupForToday().then((saved) => {
        initialBackupAttempted = saved
      }, () => {
        initialBackupAttempted = false
        process.stderr.write('[board] initial backup failed\n')
      })
    }
  } catch {
    if (!outgoing.headersSent) {
      outgoing.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      outgoing.end('{"error":"internal_error"}\n')
    } else outgoing.destroy()
  }
}

// The response socket can finish before its receipt or first backup is queued.
const requests = pendingWork()
const privateServer = privateMode === 'on'
  ? await startPrivateListener({
    env: process.env, app, origin: boardUrl.origin, context: privateContext,
    gate: { fetch: (board, request) => requests.run(() => readerGate.fetch(board, request)) },
    deviceAuth: cavernaApiAuth({ env: process.env, access, custody: membership?.readers, teamDomain, people, installations, allowInstallationDevices: false, allowReaderDevices: true }),
  })
  : null
const server = createServer({ maxHeaderSize: 16 * 1024 }, (incoming, outgoing) => {
  // A reused connection must not bring new work once shutdown started.
  if (stopping) { outgoing.writeHead(503, { connection: 'close', 'retry-after': '30' }); outgoing.end(); return }
  void requests.run(() => dispatch(incoming, outgoing, boardUrl.origin)).catch(() => {
    if (!outgoing.headersSent) outgoing.writeHead(500)
    outgoing.end()
  })
})
server.listen(port, '0.0.0.0')
const executorListener = await executorReader.start(app)

const close = closeBoard({
  server, files, postLedger, backend, observations, history, membership, projection,
  drain: async () => {
    try { await requests.drain() } finally { await work.drain() }
  },
  exit: code => process.exit(code), log: message => console.error(message),
})
function stop() {
  stopping = true
  privateServer?.close()
  privateServer?.closeAllConnections()
  executorListener?.close()
  executorListener?.closeIdleConnections()
  clearTimeout(backupTimer)
  clearInterval(cleanupTimer)
  return close()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
