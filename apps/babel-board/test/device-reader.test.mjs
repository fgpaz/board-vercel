import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import https from 'node:https'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { board } from '@vercel/board/local-server'
import { local } from '@vercel/board/backend-local'
import { cavernaApiAuth } from '../src/caverna-auth.mjs'
import { createDeviceReaderGate, validDeviceReaderResult } from '../src/device-reader.mjs'
import { startPrivateListener } from '../src/private-listener.mjs'

const issuer = 'https://identidad.contedi.com'
const audience = 'https://board.contedi.com/api/board'
const origin = new URL(audience).origin
const routeRef = 'executor-board-reader-v1'
const channel = 'bots/gabriel'
const subject = `service-reader:${routeRef}`
const principalId = `oidc:${new URL(issuer).host.toLowerCase()}:${subject}`

const tokenKeys = await generateKeyPair('RS256')
const tokenJwk = { ...(await exportJWK(tokenKeys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
const esKeys = await generateKeyPair('ES256')
const esPublic = await exportJWK(esKeys.publicKey)
const esJkt = await calculateJwkThumbprint(esPublic, 'sha256')
const instKeys = await generateKeyPair('ES256')
const instPublic = await exportJWK(instKeys.publicKey)
const instJkt = await calculateJwkThumbprint(instPublic, 'sha256')
const fetchJwks = async () => Response.json({ keys: [tokenJwk] })
const deviceRow = { subject: 'u_1', device: 'node_1', jkt: esJkt, installation: 'alice@node', routeRef, destination: audience, channel }
let tokenSequence = 0
let proofSequence = 0

const nowSeconds = () => Math.floor(Date.now() / 1000)

async function accessToken({ exp = nowSeconds() + 200, scope = 'board:read', clientId = 'mi-mcp-dispositivo', device = 'node_1', sub = 'u_1', jkt = esJkt } = {}) {
  const issued = nowSeconds()
  return new SignJWT({ sub, jti: `device_j_${++tokenSequence}`, tenant: 'ten_x', client_id: clientId, scope, device, cnf: { jkt } })
    .setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' })
    .setIssuer(issuer).setAudience(audience).setIssuedAt(issued).setExpirationTime(exp)
    .sign(tokenKeys.privateKey)
}

async function dpopProof(token, { htm = 'GET', htu, iat = nowSeconds(), jti = `p_${++proofSequence}`, privateKey = esKeys.privateKey, publicJwk = esPublic } = {}) {
  return new SignJWT({
    htm, htu, iat, jti,
    ath: createHash('sha256').update(token).digest('base64url'),
  }).setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk }).sign(privateKey)
}

const writer = { id: 'local:user:bob', kind: 'person', handle: 'bob' }

function request(token, proof, { method = 'GET', url = `${audience}/me` } = {}) {
  const headers = new Headers()
  if (token !== null) headers.set('authorization', `DPoP ${token}`)
  if (proof !== null && proof !== undefined) headers.set('dpop', proof)
  return new Request(url, { method, headers })
}

function keepAliveDuring(promise, ms) {
  const keepAlive = setTimeout(() => {}, ms)
  return promise.finally(() => clearTimeout(keepAlive))
}

function makeAuth({ allowInstallationDevices = true, allowReaderDevices = true, bindings = [deviceRow], access = async (request) => request.headers?.has?.('x-test-bob') ? writer : null } = {}) {
  return cavernaApiAuth({
    env: {
      BOARD_CAVERNA_API: 'on',
      BOARD_CAVERNA_API_ISSUER: issuer,
      BOARD_CAVERNA_API_JWKS_URI: `${issuer}/jwks`,
      BOARD_CAVERNA_API_AUDIENCE: audience,
      BOARD_CAVERNA_API_TENANT: 'ten_x',
      BOARD_CAVERNA_API_CLIENT_ID: 'caverna-executor',
      BOARD_CAVERNA_PERSON_BINDINGS: 'u_access_1=alice',
      BOARD_CAVERNA_DEVICE_BINDINGS: JSON.stringify(bindings),
    },
    access,
    custody: {
      resolveCavernaSubject: ({ tenant, subject: tokenSubject }) => tokenSubject === 'u_1' && tenant === 'ten_x'
        ? { access: { iss: issuer, sub: 'u_access_1' } } : null,
    },
    teamDomain: issuer,
    installations: new Map([
      ['alice@node', { name: 'alice@node', person: 'alice', machine: 'node' }],
      ['alice@node2', { name: 'alice@node2', person: 'alice', machine: 'node2' }],
    ]),
    people: new Map([['alice', { name: 'alice', email: 'alice@example.com', admin: false }]]),
    fetch: fetchJwks,
    allowInstallationDevices,
    allowReaderDevices,
  })
}

const finalAccess = async (principal, access) => {
  const reader = principal.facts?.deviceReader
  return reader ? access.narrow({ [reader.channel]: ['read'] }) : access
}

async function makeReplica(_t, { dir = null } = {}) {
  const dataDir = dir ?? await mkdtemp(join(tmpdir(), 'board-reader-'))
  const backend = local({ dir: dataDir })
  const auth = makeAuth({ allowReaderDevices: true })
  const gate = createDeviceReaderGate({ trust: backend.trust })
  const app = board({ backend, authenticate: gate.wrapAuthenticate(auth), url: origin, finalAccess })
  return { dataDir, backend, app, gate, auth }
}

async function writerPost(app, path, body, extra = {}) {
  return app.fetch(new Request(`${origin}/api/board${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-bob': '1', ...extra },
    body: JSON.stringify(body),
  }))
}

async function currentGeneration(backend, sub = subject, can = { [channel]: ['read'] }) {
  const grants = await backend.trust.grants()
  const matching = grants.filter(grant => grant.principals.length === 1
    && grant.principals[0].kind === 'oidc' && grant.principals[0].issuer === issuer
    && grant.principals[0].claims.sub === sub && JSON.stringify(grant.can) === JSON.stringify(can))
  assert.equal(matching.length, 1)
  return backend.trust.grantGeneration(matching[0].id)
}

async function readerFetch({ gate, app, token, generation, path = '/me', method = 'GET', headers = {} }) {
  const url = audience + path
  const proof = await dpopProof(token, { htm: method, htu: new URL(url).origin + new URL(url).pathname })
  return gate.fetch(app, new Request(url, {
    method,
    headers: {
      authorization: `DPoP ${token}`,
      dpop: proof,
      'x-board-grant-generation': generation,
      ...headers,
    },
  }))
}

async function seedFixture(t, replica) {
  const { app, backend } = replica
  await app.createGrants([
    { principals: [{ kind: 'user', userId: 'bob' }], can: { '*': 'all' } },
    { principals: [{ kind: 'oidc', issuer, claims: { sub: subject } }], can: { [channel]: ['read'] } },
  ])
  const visible = await writerPost(app, '/messages', { channel, text: 'visible fixture words' })
  assert.equal(visible.status, 201)
  const visibleId = (await visible.json()).message.id
  const secret = await writerPost(app, '/messages', { channel: 'project/secret', text: 'SECRET words' })
  assert.equal(secret.status, 201)
  const secretId = (await secret.json()).message.id
  const child = await writerPost(app, '/messages', { channel: `${channel}/child`, text: 'CHILD words' })
  assert.equal(child.status, 201)
  const task = await writerPost(app, '/tasks', { channel, text: 'reader task' })
  assert.equal(task.status, 201)
  const taskId = (await task.json()).task?.id ?? (await task.clone?.json?.())?.message?.id
  const generated = await currentGeneration(backend)
  return { visibleId, secretId, task, taskId, generation: generated.generation, grantId: generated.grant.id }
}

test('reader contract positive snapshots: dedicated principal, fixed channel, ISO expiry and generation', async t => {
  const replica = await makeReplica(t)
  t.after(async () => { await replica.backend.close(); await rm(replica.dataDir, { recursive: true, force: true }) })
  const { app, backend, gate } = replica
  const exp = nowSeconds() + 200
  const token = await accessToken({ exp })

  // No grant exists yet: the dedicated identity gets no default installation or person grant.
  assert.equal((await readerFetch({ gate, app, token, generation: 'g1.r1', path: '/me' })).status, 401)

  const seeded = await seedFixture(t, replica)
  const send = (path, options = {}) => readerFetch({ gate, app, token, generation: seeded.generation, path, ...options })

  const me = await send('/me')
  assert.equal(me.status, 200)
  assert.equal(me.headers.get('x-board-grant-generation'), seeded.generation)
  assert.equal(me.headers.get('cache-control'), 'no-store')
  const body = await me.json()
  assert.equal(body.principal, principalId)
  assert.equal(body.actor, principalId)
  assert.equal(body.kind, 'workflow')
  assert.equal(body.profile, null)
  assert.equal(body.handle, routeRef)
  assert.equal(body.expiresAt, new Date(exp * 1000).toISOString())
  assert.match(body.expiresAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  assert.ok(Date.parse(body.expiresAt) <= exp * 1000)
  assert.notEqual(body.principal, 'oidc:identidad.contedi.com:installation:alice:node')
  assert.doesNotMatch(body.principal, /installation:|alice/)

  const channels = await send('/channels')
  assert.equal(channels.status, 200)
  assert.equal(channels.headers.get('x-board-grant-generation'), seeded.generation)
  assert.deepEqual((await channels.json()).channels.map(c => c.path), [channel])

  const events = await send('/events?after=0&wait=0')
  assert.equal(events.status, 200)
  const feed = await events.json()
  assert.equal(typeof feed.cursor, 'string')
  assert.match(JSON.stringify(feed.events), /visible fixture words/)
  assert.doesNotMatch(JSON.stringify(feed.events), /SECRET words|CHILD words/)

  const tasks = await send('/tasks')
  assert.equal(tasks.status, 200)
  const taskBody = await tasks.json()
  assert.equal(typeof taskBody.cursor, 'string')
  assert.equal(taskBody.tasks.length, 1)
  assert.equal(taskBody.tasks[0].message.channel, channel)

  const message = await send(`/messages/${seeded.visibleId}`)
  assert.equal(message.status, 200)
  const view = await message.json()
  assert.equal(view.message.channel, channel)
  assert.equal(view.message.id, String(seeded.visibleId))
  assert.doesNotMatch(JSON.stringify(view), /SECRET words|CHILD words/)

  // The response gate validates /me.expiresAt strictly: null, non-canonical or later than exp are denied.
  const directIdentity = {
    id: principalId, kind: 'workflow', handle: routeRef,
    facts: { issuer: 'oidc', iss: issuer, claims: { sub: subject }, deviceReader: { routeRef, destination: audience, channel } },
    expiresAt: new Date((nowSeconds() + 10) * 1000),
  }
  const validMe = { principal: principalId, kind: 'workflow', actor: principalId, profile: null, expiresAt: directIdentity.expiresAt.toISOString() }
  assert.equal(validDeviceReaderResult('/me', validMe, directIdentity, Date.now()), true)
  assert.equal(validDeviceReaderResult('/me', { ...validMe, expiresAt: null }, directIdentity, Date.now()), false)
  assert.equal(validDeviceReaderResult('/me', { ...validMe, expiresAt: '2026-12-22T11:00:00Z' }, directIdentity, Date.now()), false)
  assert.equal(validDeviceReaderResult('/me', { ...validMe, expiresAt: new Date(directIdentity.expiresAt.getTime() + 1000).toISOString() }, directIdentity, Date.now()), false)
})

test('AC-04 denies writes, another channel or descendant, profile, wrong audience/peer and public ingress', async t => {
  const replica = await makeReplica(t)
  t.after(async () => { await replica.backend.close(); await rm(replica.dataDir, { recursive: true, force: true }) })
  const { app, backend, gate } = replica
  const seeded = await seedFixture(t, replica)
  const token = await accessToken()
  const send = (path, options = {}) => readerFetch({ gate, app, token, generation: seeded.generation, path, ...options })

  for (const [path, method] of [['/messages', 'POST'], ['/tasks', 'POST'], ['/tasks/1/claim', 'POST'], ['/channels', 'POST']]) {
    const response = await send(path, { method })
    assert.equal(response.status, 401, `${method} ${path}`)
    assert.equal(response.headers.get('x-board-grant-generation'), null)
    assert.equal((await response.text()).includes('fixture'), false)
  }
  const postEvents = await send('/events', { method: 'POST' })
  assert.ok([401, 404].includes(postEvents.status))
  assert.equal(postEvents.headers.get('x-board-grant-generation'), null)
  assert.equal((await postEvents.text()).includes('fixture'), false)
  for (const path of [
    `/events?channel=project%2Fsecret`, `/events?channel=${encodeURIComponent(`${channel}/child`)}`,
    `/channels?prefix=project%2Fsecret`, `/channels?prefix=${encodeURIComponent(`${channel}/child`)}`,
  ]) {
    const response = await send(path)
    assert.equal(response.status, 401, path)
    assert.equal(response.headers.get('x-board-grant-generation'), null)
  }
  for (const id of [seeded.secretId]) {
    const response = await send(`/messages/${id}`)
    assert.ok([403, 404].includes(response.status))
    assert.equal(response.headers.get('x-board-grant-generation'), null)
    assert.doesNotMatch(await response.text(), /SECRET/)
  }
  const withProfile = await send('/me', { headers: { 'x-board-profile': 'executor-board-reader' } })
  assert.equal(withProfile.status, 401)

  const wrongAudience = await (async () => {
    const payload = { sub: 'u_1', jti: `wa_${++tokenSequence}`, tenant: 'ten_x', client_id: 'mi-mcp-dispositivo', scope: 'board:read', device: 'node_1', cnf: { jkt: esJkt }, aud: 'https://other.example/api/board' }
    return new SignJWT(payload).setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' })
      .setIssuer(issuer).setAudience('https://other.example/api/board').setIssuedAt(nowSeconds()).setExpirationTime(nowSeconds() + 200)
      .sign(tokenKeys.privateKey)
  })()
  assert.equal((await readerFetch({ gate, app, token: wrongAudience, generation: seeded.generation, path: '/me' })).status, 401)

  // Wrong DPoP peer key: proof signed by another key cannot satisfy cnf.jkt.
  const otherKeys = await generateKeyPair('ES256')
  const otherJwk = await exportJWK(otherKeys.publicKey)
  const wrongProof = await new SignJWT({
    htm: 'GET', htu: `${audience}/me`, iat: nowSeconds(), jti: `wp_${++proofSequence}`,
    ath: createHash('sha256').update(token).digest('base64url'),
  }).setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: otherJwk }).sign(otherKeys.privateKey)
  const wrongPeerResponse = await gate.fetch(app, new Request(`${audience}/me`, {
    headers: { authorization: `DPoP ${token}`, dpop: wrongProof, 'x-board-grant-generation': seeded.generation },
  }))
  assert.equal(wrongPeerResponse.status, 401)

  // Public ingress never admits the device client even if the grant and binding exist.
  const publicDir = await mkdtemp(join(tmpdir(), 'board-reader-public-'))
  const publicBackend = local({ dir: publicDir })
  const publicAuth = makeAuth({ allowReaderDevices: false })
  const publicGate = createDeviceReaderGate({ trust: publicBackend.trust })
  const publicApp = board({ backend: publicBackend, authenticate: publicGate.wrapAuthenticate(publicAuth), url: origin, finalAccess })
  t.after(async () => { await publicBackend.close(); await rm(publicDir, { recursive: true, force: true }) })
  await publicApp.createGrants([{ principals: [{ kind: 'oidc', issuer, claims: { sub: subject } }], can: { [channel]: ['read'] } }])
  const publicResponse = await readerFetch({ gate: publicGate, app: publicApp, token, generation: (await currentGeneration(publicBackend)).generation, path: '/me' })
  assert.equal(publicResponse.status, 401)
  assert.equal(publicResponse.headers.get('x-board-grant-generation'), null)
  assert.doesNotMatch(await publicResponse.text(), /visible fixture|principal/)
})

test('AC-03 in-flight expiry and revocation/regrant ABA withhold body, cursor and generation', async t => {
  const replica = await makeReplica(t)
  t.after(async () => { await replica.backend.close(); await rm(replica.dataDir, { recursive: true, force: true }) })
  const { app, backend, gate } = replica
  const seeded = await seedFixture(t, replica)

  // Find the current head cursor so a wait poll has no events to deliver.
  const baseToken = await accessToken()
  const headResponse = await readerFetch({ gate, app, token: baseToken, generation: seeded.generation, path: '/events?after=0&wait=0' })
  assert.equal(headResponse.status, 200)
  const head = (await headResponse.json()).cursor

  // Expiry in flight: token valid at admission, expires before the poll resolves.
  const shortExp = nowSeconds() + 2
  const shortToken = await accessToken({ exp: shortExp })
  const expiring = await keepAliveDuring(readerFetch({ gate, app, token: shortToken, generation: seeded.generation, path: `/events?after=${head}&wait=3` }), 4000)
  assert.equal(expiring.status, 403)
  assert.equal(expiring.headers.get('x-board-grant-generation'), null)
  assert.equal(await expiring.text(), '')

  // Revocation/regrant during a poll: the generation is read before and after; ABA never reuses it.
  const liveToken = await accessToken()
  const poll = keepAliveDuring(readerFetch({ gate, app, token: liveToken, generation: seeded.generation, path: `/events?after=${head}&wait=1` }), 2500)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.deepEqual(await app.revokeGrant(seeded.grantId), { revoked: true })
  await app.createGrants([{ principals: [{ kind: 'oidc', issuer, claims: { sub: subject } }], can: { [channel]: ['read'] } }])
  const newGeneration = await currentGeneration(backend)
  assert.notEqual(newGeneration.generation, seeded.generation)
  const denied = await poll
  assert.equal(denied.status, 403)
  assert.equal(denied.headers.get('x-board-grant-generation'), null)
  assert.equal(await denied.text(), '')

  const oldHeader = await readerFetch({ gate, app, token: liveToken, generation: seeded.generation, path: '/me' })
  assert.equal(oldHeader.status, 401)
  assert.equal(oldHeader.headers.get('x-board-grant-generation'), null)
  const newHeader = await readerFetch({ gate, app, token: liveToken, generation: newGeneration.generation, path: '/me' })
  assert.equal(newHeader.status, 200)
  assert.equal(newHeader.headers.get('x-board-grant-generation'), newGeneration.generation)
})

test('AC-03 denial persists after reopening SQLite with the same reader identity', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'board-reader-reopen-'))
  t.after(async () => { await rm(dir, { recursive: true, force: true }) })
  const first = await makeReplica(t, { dir })
  const seeded = await seedFixture(t, first)
  const token = await accessToken()
  const ok = await readerFetch({ gate: first.gate, app: first.app, token, generation: seeded.generation, path: '/me' })
  assert.equal(ok.status, 200)
  assert.deepEqual(await first.app.revokeGrant(seeded.grantId), { revoked: true })
  await first.backend.close()

  const reopenedBackend = local({ dir })
  const reopenedGate = createDeviceReaderGate({ trust: reopenedBackend.trust })
  const reopenedAuth = makeAuth({ allowReaderDevices: true })
  const reopenedApp = board({ backend: reopenedBackend, authenticate: reopenedGate.wrapAuthenticate(reopenedAuth), url: origin, finalAccess })
  t.after(async () => { await reopenedBackend.close() })
  const denied = await readerFetch({ gate: reopenedGate, app: reopenedApp, token, generation: seeded.generation, path: '/me' })
  assert.equal(denied.status, 401)
  assert.equal(denied.headers.get('x-board-grant-generation'), null)
  const deniedBody = await denied.text()
  assert.doesNotMatch(deniedBody, /visible fixture|principal|cursor/)
})

test('reader and installation device lanes coexist and neither widens the other', async () => {
  const installationRow = { subject: 'u_1', device: 'inst_1', jkt: instJkt, installation: 'alice@node' }
  const readerRow = { ...deviceRow, device: 'node_1', installation: 'alice@node2' }
  const auth = makeAuth({ bindings: [installationRow, readerRow] })

  const installationToken = await accessToken({ device: 'inst_1', jkt: instJkt, scope: 'board:read board:write' })
  const installationProof = (token, method, path) => dpopProof(token, {
    htm: method, htu: audience + path, privateKey: instKeys.privateKey, publicJwk: instPublic,
  })
  const installationMe = await auth(request(installationToken, await installationProof(installationToken, 'GET', '/me'), { method: 'GET', url: audience + '/me' }))
  assert.equal(installationMe?.kind, 'workflow')
  assert.equal(installationMe.handle, 'alice@node')
  assert.equal(installationMe.facts.claims.sub, 'installation:alice:node')
  assert.doesNotMatch(installationMe.id, /service-reader/)
  assert.equal(installationMe.facts.deviceReader, undefined)
  // Existing installation lane keeps its write ceiling and broader read routes.
  const installationPost = await auth(request(installationToken, await installationProof(installationToken, 'POST', '/messages'), { method: 'POST', url: audience + '/messages' }))
  assert.equal(installationPost?.handle, 'alice@node')
  const installationOpenapi = await auth(request(installationToken, await installationProof(installationToken, 'GET', '/openapi.json'), { method: 'GET', url: audience + '/openapi.json' }))
  assert.equal(installationOpenapi?.handle, 'alice@node')

  const readerToken = await accessToken({ device: 'node_1', jkt: esJkt, scope: 'board:read' })
  const readerProof = (token, method, path) => dpopProof(token, { htm: method, htu: audience + path })
  const readerMe = await auth(request(readerToken, await readerProof(readerToken, 'GET', '/me'), { method: 'GET', url: audience + '/me' }))
  assert.equal(readerMe?.kind, 'workflow')
  assert.equal(readerMe.handle, routeRef)
  assert.equal(readerMe.id, principalId)
  assert.equal(readerMe.facts.claims.sub, subject)
  assert.doesNotMatch(readerMe.id, /installation:/)
  assert.equal(readerMe.facts.claims.email, undefined)
  assert.equal(readerMe.facts.claims.person, undefined)
  // Reader cannot write even if an issued token names board:write, and cannot reach installation-only routes.
  const readerWriteToken = await accessToken({ device: 'node_1', jkt: esJkt, scope: 'board:read board:write' })
  assert.equal(await auth(request(readerWriteToken, await readerProof(readerWriteToken, 'POST', '/messages'), { method: 'POST', url: audience + '/messages' })), null)
  assert.equal(await auth(request(readerWriteToken, await readerProof(readerWriteToken, 'GET', '/me'), { method: 'GET', url: audience + '/me' })), null)
  assert.equal(await auth(request(readerToken, await readerProof(readerToken, 'GET', '/openapi.json'), { method: 'GET', url: audience + '/openapi.json' })), null)
  assert.equal(await auth(request(readerToken, await readerProof(readerToken, 'GET', '/events?channel=project%2Fsecret'), { method: 'GET', url: audience + '/events?channel=project%2Fsecret' })), null)

  // Public ingress keeps the installation lane but still refuses the dedicated reader lane.
  const publicAuth = makeAuth({ bindings: [installationRow, readerRow], allowReaderDevices: false })
  assert.equal((await publicAuth(request(installationToken, await installationProof(installationToken, 'GET', '/me'), { method: 'GET', url: audience + '/me' })))?.handle, 'alice@node')
  assert.equal(await publicAuth(request(readerToken, await readerProof(readerToken, 'GET', '/me'), { method: 'GET', url: audience + '/me' })), null)
})

function privateIPv4() {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address)) return entry.address
    }
  }
  return null
}

function openssl(args, cwd) {
  execFileSync('openssl', args, { cwd, stdio: 'ignore' })
}

async function makeCertificates(dir) {
  const config = join(dir, 'server.ext')
  await writeFile(config, 'subjectAltName=DNS:board-reader.internal\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n')
  openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=Board Reader Test CA'], dir)
  openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=board-reader.internal'], dir)
  openssl(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '2', '-extfile', 'server.ext'], dir)
  openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'client.key', '-out', 'client.csr', '-subj', '/CN=executor-board-reader'], dir)
  openssl(['x509', '-req', '-in', 'client.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'client.crt', '-days', '2'], dir)
  const certs = {}
  for (const name of ['ca', 'server', 'client']) {
    certs[name] = await readFile(join(dir, `${name}.crt`))
    certs[`${name}Key`] = await readFile(join(dir, `${name}.key`))
  }
  return { ...certs, clientFingerprint: new X509Certificate(certs.client).fingerprint256 }
}

test('private listener terminates authenticated mTLS/TLS 1.3 and is off by default', async t => {
  const off = await startPrivateListener({ env: {}, app: null, gate: null, deviceAuth: null, origin, context: null })
  assert.equal(off, null)
  await assert.rejects(() => startPrivateListener({ env: { BOARD_PRIVATE_READER: 'on', BOARD_PRIVATE_READER_BIND: '127.0.0.1' }, app: {}, gate: {}, deviceAuth: async () => null, origin, context: new AsyncLocalStorage() }), /explicit private IPv4/)
  const host = privateIPv4()
  if (!host) return t.skip('no private IPv4 interface in this replica')
  const certDir = await mkdtemp(join(tmpdir(), 'board-reader-cert-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'board-reader-listener-'))
  const backend = local({ dir: dataDir })
  t.after(async () => { await backend.close(); await rm(dataDir, { recursive: true, force: true }); await rm(certDir, { recursive: true, force: true }) })
  const certs = await makeCertificates(certDir)
  const context = new AsyncLocalStorage()
  const deviceAuth = makeAuth({ allowInstallationDevices: false, allowReaderDevices: true })
  const gate = createDeviceReaderGate({ trust: backend.trust })
  const internalApp = board({
    backend,
    url: origin,
    finalAccess,
    authenticate: gate.wrapAuthenticate(async (request) => {
      const capability = context.getStore()
      if (capability && request.credential === capability.credential) return capability.principal
      return request.headers?.has?.('x-test-bob') ? writer : null
    }),
  })
  await internalApp.createGrants([
    { principals: [{ kind: 'user', userId: 'bob' }], can: { '*': 'all' } },
    { principals: [{ kind: 'oidc', issuer, claims: { sub: subject } }], can: { [channel]: ['read'] } },
  ])
  assert.equal((await writerPost(internalApp, '/messages', { channel, text: 'private listener words' })).status, 201)
  const generation = (await currentGeneration(backend)).generation
  const server = await startPrivateListener({
    env: {
      BOARD_PRIVATE_READER: 'on',
      BOARD_PRIVATE_READER_BIND: host,
      BOARD_PRIVATE_READER_PEER_SHA256: certs.clientFingerprint,
      BOARD_PRIVATE_READER_TLS_KEY_FILE: join(certDir, 'server.key'),
      BOARD_PRIVATE_READER_TLS_CERT_FILE: join(certDir, 'server.crt'),
      BOARD_PRIVATE_READER_TLS_CA_FILE: join(certDir, 'ca.crt'),
      BOARD_CAVERNA_API_AUDIENCE: audience,
    },
    app: internalApp,
    gate,
    deviceAuth,
    origin,
    context,
    port: 0,
  })
  t.after(async () => { await new Promise(resolve => server.close(resolve)) })
  const { port } = server.address()
  const exp = nowSeconds() + 200
  const token = await accessToken({ exp })
  const proof = await dpopProof(token, { htm: 'GET', htu: `${audience}/me` })
  const requestListener = (path, proof) => new Promise((resolve, reject) => {
    const req = https.request({
      host, port, servername: 'board-reader.internal', ca: certs.ca, cert: certs.client, key: certs.clientKey,
      method: 'GET', path,
      headers: { authorization: `DPoP ${token}`, dpop: proof, 'x-board-grant-generation': generation, accept: 'application/json' },
    }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
  const response = await requestListener('/api/board/me', proof)
  assert.equal(response.status, 200)
  assert.equal(response.headers['x-board-grant-generation'], generation)
  assert.equal(response.headers['cache-control'], 'no-store')
  const body = JSON.parse(response.body)
  assert.equal(body.principal, principalId)
  assert.equal(body.kind, 'workflow')
  assert.equal(body.profile, null)
  assert.equal(body.expiresAt, new Date(exp * 1000).toISOString())
  const queryProof = await dpopProof(token, { htm: 'GET', htu: `${audience}/events` })
  const events = await requestListener(`/api/board/events?channel=${encodeURIComponent(channel)}&after=0&wait=0`, queryProof)
  assert.equal(events.status, 200)
  assert.equal(events.headers['x-board-grant-generation'], generation)
  assert.match(events.body, /private listener words/)
})
