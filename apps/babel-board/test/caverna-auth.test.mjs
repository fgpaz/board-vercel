import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { cavernaApiAuth } from '../src/caverna-auth.mjs'
import { deviceOperation } from '../src/caverna-installations.mjs'

const issuer = 'https://identidad.contedi.com'
const audience = 'https://board.contedi.com/api/board'
const target = 'https://board.contedi.com/api/board/tasks'
const requestUrl = `${target}?limit=5`
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { board } from '@vercel/board'
import { requestTargets } from '../src/request-target.mjs'
import { local } from '@vercel/board/backend-local'

test('installation catalog preserves main routes and the WIP post receipt addition', () => {
  const read = ['me', 'openapi.json', 'actors', 'threads', 'tasks', 'messages', 'messages/42', 'events', 'channels', 'posts/key']
  const write = ['messages', 'tasks', ...['claim', 'renew', 'release', 'complete', 'block'].map(a => `tasks/42/${a}`)]
  for (const path of read) assert.equal(deviceOperation('GET', `${audience}/${path}`, 'board:read', audience), true, path)
  for (const path of write) {
    assert.equal(deviceOperation('POST', `${audience}/${path}`, 'board:read board:write', audience), true, path)
    assert.equal(deviceOperation('POST', `${audience}/${path}`, 'board:read', audience), false, path)
  }
  for (const [method, path] of [['POST', 'messages/42/labels'], ['POST', 'tasks/abc/claim'], ['POST', 'tasks/42/cancel'], ['GET', 'messages/abc'], ['GET', 'me/']])
    assert.equal(deviceOperation(method, `${audience}/${path}`, 'board:read board:write', audience), false, path)
})

const now = Math.floor(Date.now() / 1000)

const tokenKeys = await generateKeyPair('RS256')
const tokenJwk = { ...(await exportJWK(tokenKeys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
const esKeys = await generateKeyPair('ES256')
const esPublic = await exportJWK(esKeys.publicKey)
const esPrivateJwk = { ...esPublic, d: 'private' }
const esJkt = await calculateJwkThumbprint(esPublic, 'sha256')
const edKeys = await generateKeyPair('EdDSA')
const edPublic = await exportJWK(edKeys.publicKey)
const edJkt = await calculateJwkThumbprint(edPublic, 'sha256')

const fetchJwks = async (url, init) => {
  assert.equal(url, `${issuer}/jwks`)
  assert.equal(init.redirect, 'error')
  return Response.json({ keys: [tokenJwk] })
}

const fallback = { id: 'fallback', kind: 'person', handle: 'access' }

function fixture({ nowMs = now * 1000, env = {}, current = () => true, access = async () => fallback } = {}) {
  const auth = cavernaApiAuth({
    env: {
      BOARD_CAVERNA_API: 'on',
      BOARD_CAVERNA_API_ISSUER: issuer,
      BOARD_CAVERNA_API_JWKS_URI: `${issuer}/jwks`,
      BOARD_CAVERNA_API_AUDIENCE: audience,
      BOARD_CAVERNA_API_TENANT: 'ten_x',
      BOARD_CAVERNA_API_CLIENT_ID: 'caverna-executor',
      BOARD_CAVERNA_PERSON_BINDINGS: 'u_access_1=alice',
      ...env,
    },
    access,
    custody: {
      resolveCavernaSubject: ({ tenant, subject }) => current() && subject === 'u_1' && tenant === 'ten_x'
        ? { access: { iss: issuer, sub: 'u_access_1' } }
        : null,
    },
    teamDomain: issuer,
    installations: new Map([['example', { name: 'alice@node', person: 'alice', machine: 'node' }]]),
    people: new Map([['alice', { name: 'alice', email: 'alice@example.com', admin: false }]]),
    fetch: fetchJwks,
    clock: () => nowMs,
  })
  return { auth }
}

async function accessToken({ cnf, sub = 'u_1', jti = 'j_1', clientId = 'caverna-executor', scope = 'board:write', device = 'tesla' } = {}) {
  const payload = { sub, jti, tenant: 'ten_x', client_id: clientId, scope, device }
  if (cnf !== undefined) payload.cnf = cnf
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' })
    .setIssuer(issuer).setAudience(audience).setIssuedAt(now).setExpirationTime(now + 200)
    .sign(tokenKeys.privateKey)
}

let proofSequence = 0

async function dpopProof(token, {
  alg = 'ES256', privateKey = esKeys.privateKey, publicJwk = esPublic,
  htm = 'POST', htu = target, iat = now, jti = `p_${++proofSequence}`,
  ath, header = {}, claims = {},
} = {}) {
  const payload = {
    htm, htu, iat, jti,
    ath: ath ?? createHash('sha256').update(token).digest('base64url'),
    ...claims,
  }
  for (const [key, value] of Object.entries(payload)) if (value === undefined) delete payload[key]
  const protectedHeader = { typ: 'dpop+jwt', alg, jwk: publicJwk, ...header }
  for (const [key, value] of Object.entries(protectedHeader)) if (value === undefined) delete protectedHeader[key]
  return new SignJWT(payload).setProtectedHeader(protectedHeader).sign(privateKey)
}

function request(token, proof, { method = 'POST', url = requestUrl, scheme = 'DPoP' } = {}) {
  const headers = new Headers()
  if (token !== null) headers.set('authorization', `${scheme} ${token}`)
  if (proof !== null && proof !== undefined) headers.set('dpop', proof)
  return new Request(url, { method, headers })
}

test('DPoP accepts ES256 and EdDSA proofs bound to cnf.jkt', async () => {
  const { auth } = fixture()

  const esToken = await accessToken({ cnf: { jkt: esJkt } })
  const esResult = await auth(request(esToken, await dpopProof(esToken)))
  assert.equal(esResult?.kind, 'person')
  assert.equal(esResult?.handle, 'alice')

  const edToken = await accessToken({ cnf: { jkt: edJkt } })
  const edProof = await dpopProof(edToken, {
    alg: 'EdDSA', privateKey: edKeys.privateKey, publicJwk: edPublic, htu: requestUrl,
  })
  const edResult = await auth(request(edToken, edProof))
  assert.equal(edResult?.handle, 'alice')
})

test('DPoP rejects a cnf token sent as Bearer and a cnf token without a valid proof', async () => {
  const { auth } = fixture()
  const token = await accessToken({ cnf: { jkt: esJkt } })
  const proof = await dpopProof(token)

  assert.equal(await auth(request(token, null, { scheme: 'Bearer' })), null)
  assert.equal(await auth(request(token, null)), null)
  assert.equal(await auth(request(token, 'not-a-jwt')), null)
  assert.equal(await auth(request(token, proof, { scheme: 'Bearer' })), null)
})

test('DPoP rejects a proof signed by a key whose thumbprint differs from cnf.jkt', async () => {
  const { auth } = fixture()
  const token = await accessToken({ cnf: { jkt: edJkt } })
  const proof = await dpopProof(token, { alg: 'ES256', privateKey: esKeys.privateKey, publicJwk: esPublic })
  assert.equal(await auth(request(token, proof)), null)
})

test('DPoP requires typ dpop+jwt, an allowed alg, and a public JWK', async () => {
  const { auth } = fixture()
  const token = await accessToken({ cnf: { jkt: esJkt } })

  const wrongTyp = await dpopProof(token, { header: { typ: 'jwt' } })
  assert.equal(await auth(request(token, wrongTyp)), null)

  const disallowedAlg = await dpopProof(token, {
    alg: 'RS256', privateKey: tokenKeys.privateKey, publicJwk: tokenJwk,
  })
  assert.equal(await auth(request(token, disallowedAlg)), null)

  const privateJwk = await dpopProof(token, { publicJwk: esPrivateJwk })
  assert.equal(await auth(request(token, privateJwk)), null)
})

test('DPoP binds the proof to htm, htu, iat, jti and ath', async () => {
  const { auth } = fixture()
  const token = await accessToken({ cnf: { jkt: esJkt } })

  assert.equal(await auth(request(token, await dpopProof(token, { htm: 'GET' }))), null)
  assert.equal(await auth(request(token, await dpopProof(token, { htu: 'https://board.contedi.com/api/board/other' }))), null)
  assert.equal(await auth(request(token, await dpopProof(token, { ath: 'wrong' }))), null)
  assert.equal(await auth(request(token, await dpopProof(token, { iat: now - 61 }))), null)
  assert.equal(await auth(request(token, await dpopProof(token, { iat: now + 61 }))), null)
  assert.equal(await auth(request(token, await dpopProof(token, { claims: { jti: undefined } }))), null)
  assert.equal(await auth(request(token, await dpopProof(token, { claims: { htm: undefined } }))), null)

  const freshEdge = await dpopProof(token, { iat: now - 60 })
  assert.equal((await auth(request(token, freshEdge)))?.handle, 'alice')
})

test('DPoP rejects a replayed jti and accepts a new jti', async () => {
  const { auth } = fixture()
  const token = await accessToken({ cnf: { jkt: esJkt } })
  const proof = await dpopProof(token, { jti: 'replay_1' })

  assert.equal((await auth(request(token, proof)))?.handle, 'alice')
  assert.equal(await auth(request(token, proof)), null)
  assert.equal((await auth(request(token, await dpopProof(token, { jti: 'replay_2' }))))?.handle, 'alice')
})

test('DPoP fail closed when request method or URL is unavailable', async () => {
  const { auth } = fixture()
  const token = await accessToken({ cnf: { jkt: esJkt } })
  const proof = await dpopProof(token)
  const headers = new Headers({ authorization: `DPoP ${token}`, dpop: proof })
  assert.equal(await auth({ headers }), null)
})

test('Bearer person tokens without cnf keep working and no Authorization keeps Access', async () => {
  const { auth } = fixture()
  const token = await accessToken()

  const bearer = await auth(request(token, null, { scheme: 'Bearer' }))
  assert.equal(bearer?.handle, 'alice')

  const dpopUnbound = await auth(request(token, await dpopProof(token)))
  assert.equal(dpopUnbound, null)

  const noAuth = await auth(request(null, null))
  assert.equal(noAuth, fallback)
})

test('malformed or missing cnf.jkt is rejected', async () => {
  const { auth } = fixture()
  for (const cnf of [null, {}, { jkt: 'short' }]) {
    const token = await accessToken({ cnf })
    assert.equal(await auth(request(token, null, { scheme: 'Bearer' })), null)
    assert.equal(await auth(request(token, await dpopProof(token))), null)
  }
})

test('mi-mcp-dispositivo DPoP tokens are not admitted through the person client lane', async () => {
  const { auth } = fixture()

  const deviceToken = await accessToken({
    cnf: { jkt: esJkt }, clientId: 'mi-mcp-dispositivo',
    scope: 'board:read board:write offline_access', device: 'node_1',
  })
  assert.equal(await auth(request(deviceToken, await dpopProof(deviceToken))), null)

  // Even a user-scoped token from the device client must not become a person identity.
  const userScoped = await accessToken({ cnf: { jkt: esJkt }, clientId: 'mi-mcp-dispositivo', scope: 'user' })
  assert.equal(await auth(request(userScoped, await dpopProof(userScoped))), null)
  assert.equal(await auth(request(userScoped, null, { scheme: 'Bearer' })), null)
})

test('bound device reaches the mounted Board as a workflow, limited by scopes and local grants', async t => {
  const row = { subject: 'u_1', device: 'node_1', installation: 'alice@node', jkt: esJkt }
  let fresh = true
  const configured = (...rows) => fixture({ current: () => fresh, env: { BOARD_CAVERNA_DEVICE_BINDINGS: JSON.stringify(rows) } }).auth
  const auth = configured(row)
  const dir = await mkdtemp(join(tmpdir(), 'board-device-'))
  const backend = local({ dir })
  const targets = requestTargets()
  const app = board({ backend, authenticate: targets.wrap(auth), url: new URL(audience).origin })
  t.after(async () => { await backend.close(); await rm(dir, { recursive: true, force: true }) })
  const claims = { cnf: { jkt: esJkt }, clientId: 'mi-mcp-dispositivo', scope: 'board:read board:write', device: 'node_1' }
  const token = await accessToken(claims)
  const identity = await auth(request(token, await dpopProof(token)))
  assert.equal(identity?.kind, 'workflow')
  assert.equal(identity.handle, row.installation)
  assert.equal(identity.facts.claims.sub, 'installation:alice:node')
  const send = async (credential, method, channel) => {
    const htu = audience + '/messages'
    const proof = await dpopProof(credential, { htm: method, htu })
    const writing = method === 'POST'
    const req = request(credential, proof, { method, url: htu + (writing ? '' : '?channel=' + channel) })
    req.headers.set('content-type', 'application/json')
    return targets.fetch(app, writing ? new Request(req, { body: JSON.stringify({ channel, text: 'fixture' }) }) : req)
  }
  await app.createGrants([{ principals: [{ kind: 'oidc', issuer, claims: { sub: identity.facts.claims.sub } }],
    can: { 'fixture/': ['read', 'post'], 'readonly/': ['read'] } }])
  assert.equal((await send(token, 'POST', 'fixture')).status, 201)
  assert.equal((await send(token, 'POST', 'readonly')).status, 403)
  const read = await accessToken({ ...claims, scope: 'board:read' })
  assert.equal((await send(read, 'GET', 'fixture')).status, 200)
  assert.equal((await send(read, 'POST', 'fixture')).status, 401)
  assert.equal(await auth(request(token, null)), null)
  assert.equal(await auth(request(token, null, { scheme: 'Bearer' })), null)
  for (const override of [{ device: 'unknown' }, { sub: 'unknown' }, { scope: 'user' }]) {
    const other = await accessToken({ ...claims, ...override })
    assert.equal(await auth(request(other, await dpopProof(other))), null)
  }
  for (const override of [{ jkt: edJkt }, { subject: 'other' }]) {
    assert.equal(await configured({ ...row, ...override })(request(token, await dpopProof(token))), null)
  }
  fresh = false
  assert.equal(await auth(request(token, await dpopProof(token))), null)
  assert.throws(() => configured(row, row), /ambiguous/)
  assert.throws(() => configured({ ...row, installation: 'missing' }), /invalid/)
})

test('bound device reads events and channels only inside its grants and adds no writes', async t => {
  const row = { subject: 'u_1', device: 'node_1', installation: 'alice@node', jkt: esJkt }
  const bob = { id: 'local:user:bob', kind: 'person', handle: 'bob' }
  const auth = fixture({
    env: { BOARD_CAVERNA_DEVICE_BINDINGS: JSON.stringify([row]) },
    access: async (incoming) => incoming.headers.has('x-test-bob') ? bob : null,
  }).auth
  const dir = await mkdtemp(join(tmpdir(), 'board-device-read-'))
  const backend = local({ dir })
  const targets = requestTargets()
  const app = board({ backend, authenticate: targets.wrap(auth), url: new URL(audience).origin })
  t.after(async () => { await backend.close(); await rm(dir, { recursive: true, force: true }) })
  const claims = { cnf: { jkt: esJkt }, clientId: 'mi-mcp-dispositivo', scope: 'board:read board:write', device: 'node_1' }
  const token = await accessToken(claims)
  const identity = await auth(request(token, await dpopProof(token)))
  assert.equal(identity?.kind, 'workflow')
  await app.createGrants([
    { principals: [{ kind: 'oidc', issuer, claims: { sub: identity.facts.claims.sub } }], can: { 'fixture/': ['read', 'post'], 'readonly/': ['read'] } },
    { principals: [{ kind: 'user', userId: 'bob' }], can: { 'secret/': ['read', 'post'] } },
  ])
  const call = async (credential, method, path, { query = '', body } = {}) => {
    const htu = audience + path
    const proof = await dpopProof(credential, { htm: method, htu })
    const req = request(credential, proof, { method, url: htu + (query ? `?${query}` : '') })
    if (body === undefined) return targets.fetch(app, req)
    req.headers.set('content-type', 'application/json')
    return targets.fetch(app, new Request(req, { body: JSON.stringify(body) }))
  }
  assert.equal((await call(token, 'POST', '/messages', { body: { channel: 'fixture', text: 'visible fixture words' } })).status, 201)
  const secret = await app.fetch(new Request(`${new URL(audience).origin}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-bob': '1' },
    body: JSON.stringify({ channel: 'secret', text: 'SECRET words' }),
  }))
  assert.equal(secret.status, 201)

  const channels = await call(token, 'GET', '/channels')
  assert.equal(channels.status, 200)
  const paths = (await channels.json()).channels.map((channel) => channel.path)
  assert.deepEqual(paths, ['fixture'])

  const events = await call(token, 'GET', '/events', { query: 'after=0&wait=0' })
  assert.equal(events.status, 200)
  const feed = await events.json()
  assert.match(JSON.stringify(feed.events), /visible fixture words/)
  assert.doesNotMatch(JSON.stringify(feed.events), /SECRET words/)

  const filtered = await call(token, 'GET', '/events', { query: 'after=0&wait=0&channel=secret' })
  assert.equal(filtered.status, 200)
  assert.deepEqual((await filtered.json()).events, [])

  const writeOnly = await accessToken({ ...claims, scope: 'board:write' })
  assert.equal((await call(writeOnly, 'GET', '/events', { query: 'after=0&wait=0' })).status, 401)
  assert.equal((await call(writeOnly, 'GET', '/channels')).status, 401)
  const direct = async (method, path) => auth(request(token, await dpopProof(token, { htm: method, htu: audience + path }), { method, url: audience + path }))
  assert.equal(await direct('POST', '/events'), null)
  assert.equal(await direct('POST', '/channels'), null)
  assert.notEqual((await call(token, 'POST', '/events', { body: { channel: 'fixture' } })).status, 201)
  assert.equal((await call(token, 'POST', '/channels', { body: { path: 'new-channel' } })).status, 401)
})

test('person token scope is admitted per operation and missing scope is 403 insufficient_scope', async () => {
  const { auth } = fixture()
  const getMe = (token, proof) => request(token, proof, { method: 'GET', url: `${audience}/me` })
  const postTask = (token, proof) => request(token, proof, { method: 'POST', url: `${audience}/tasks` })

  const bound = { cnf: { jkt: esJkt } }
  const read = await accessToken({ ...bound, scope: 'board:read' })
  assert.equal((await auth(getMe(read, await dpopProof(read, { htm: 'GET', htu: `${audience}/me` }))))?.handle, 'alice')

  const user = await accessToken({ ...bound, scope: 'user' })
  await assert.rejects(auth(getMe(user, await dpopProof(user, { htm: 'GET', htu: `${audience}/me` }))), (error) => error.status === 403 && error.code === 'insufficient_scope')

  const write = await accessToken({ ...bound, scope: 'board:write' })
  assert.equal((await auth(postTask(write, await dpopProof(write, { htm: 'POST', htu: `${audience}/tasks` }))))?.handle, 'alice')
  await assert.rejects(auth(getMe(write, await dpopProof(write, { htm: 'GET', htu: `${audience}/me` }))), (error) => error.status === 403 && error.code === 'insufficient_scope')
  await assert.rejects(auth(postTask(read, await dpopProof(read, { htm: 'POST', htu: `${audience}/tasks` }))), (error) => error.status === 403 && error.code === 'insufficient_scope')

  const events = await accessToken({ ...bound, scope: 'board:read' })
  await assert.rejects(auth(request(events, await dpopProof(events, { htm: 'GET', htu: `${audience}/events` }), { method: 'GET', url: `${audience}/events` })), (error) => error.status === 403 && error.code === 'insufficient_scope')
})

test('configuring mi-mcp-dispositivo as the person client refuses startup', () => {
  assert.throws(
    () => fixture({ env: { BOARD_CAVERNA_API_CLIENT_ID: 'mi-mcp-dispositivo' } }),
    /BOARD_CAVERNA_API_CLIENT_ID must name the person client, not mi-mcp-dispositivo/,
  )
})
