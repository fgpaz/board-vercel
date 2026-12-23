import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { BOARD_OPERATIONS, boardOperationScope } from '../src/board-operations.mjs'

const ORIGIN = 'https://board.contedi.com'
const RESOURCE = `${ORIGIN}/api/board`
const METADATA_PATH = '/.well-known/oauth-protected-resource/api/board'
const ISSUER = 'https://identidad.contedi.com'
const TENANT = 'ten_receiver'
const PHOTO_DESTINATION = `${ORIGIN}/api/v1/board/membership/photo`
const PHOTO_CLIENT = 'svc_photo_receiver'
const PHOTO_SUB = 'svc_photo_subject'
const PHOTO_DEVICE = 'published-node'
const ACCESS_ISSUER = 'https://fixture.cloudflareaccess.com'

const tokenKeys = await generateKeyPair('RS256')
const tokenJwk = { ...(await exportJWK(tokenKeys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
const foreignKeys = await generateKeyPair('RS256')
const foreignJwk = { ...(await exportJWK(foreignKeys.publicKey)), kid: 'k2', alg: 'RS256', use: 'sig' }
const proofKeys = await generateKeyPair('ES256')
const proofPublic = await exportJWK(proofKeys.publicKey)
const proofJkt = await calculateJwkThumbprint(proofPublic, 'sha256')

let sequence = 0
const nextJti = (prefix) => `${prefix}_${++sequence}_${randomBytes(6).toString('hex')}`

async function startJwks() {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/jwks') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ keys: [tokenJwk, foreignJwk] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/jwks`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function signToken({
  iss = ISSUER, aud = RESOURCE, tenant = TENANT, clientId = 'caverna-executor',
  sub = 'u_1', scope = 'board:read board:write', device = 'laptop',
  cnf = { jkt: proofJkt }, jti = nextJti('token'), iat = Math.floor(Date.now() / 1000),
  exp = iat + 180, key = tokenKeys.privateKey, kid = 'k1',
} = {}) {
  const payload = { sub, jti, tenant, client_id: clientId, scope, cnf }
  if (device !== undefined) payload.device = device
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', kid })
    .setIssuer(iss)
    .setAudience(aud)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(key)
}

async function dpopProof(token, { method = 'GET', htu, iat = Math.floor(Date.now() / 1000), jti = nextJti('proof') } = {}) {
  const payload = {
    htm: method,
    htu,
    iat,
    jti,
    ath: createHash('sha256').update(token).digest('base64url'),
  }
  return new SignJWT(payload)
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: proofPublic })
    .sign(proofKeys.privateKey)
}

function photoBody(nowMs = Date.now()) {
  return Buffer.from(JSON.stringify({
    schema: 'caverna.membership/v0',
    kind: 'project',
    destination: 'board',
    tenant: TENANT,
    project: 'project_receiver',
    epoch: 'epoch_1',
    revision: 1,
    issued_at: new Date(nowMs).toISOString(),
    people: [
      { access_iss: ACCESS_ISSUER, access_sub: 'access_sub_1', subject: 'u_1', role: 'owner' },
      { access_iss: ACCESS_ISSUER, access_sub: 'access_sub_2', subject: 'u_2', role: 'member' },
    ],
  }))
}

async function request(base, path, {
  method = 'GET', scope, body, tokenOptions = {}, proof = true,
  scheme = 'DPoP', tokenOverride, noToken = false,
} = {}) {
  const headers = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (!noToken) {
    const token = tokenOverride ?? await signToken({ scope, ...tokenOptions })
    const methodUse = method
    const htu = `${ORIGIN}${path.split('?')[0]}`
    if (scheme === 'DPoP') {
      headers.authorization = `DPoP ${token}`
      if (proof) headers.dpop = await dpopProof(token, { method: methodUse, htu })
    } else {
      headers.authorization = `Bearer ${token}`
    }
  }
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* SSE or plain */ }
  return { status: response.status, headers: response.headers, text, json }
}

test('isolated Board HTTP receptor: operation matrix, PRM and exclusions', async (t) => {
  const jwks = await startJwks()
  t.after(() => jwks.close())
  const dir = await mkdtemp(join(tmpdir(), 'board-receiver-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const preload = join(dir, 'jwks-redirect.mjs')
  await writeFile(preload, `const original = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url === '${ISSUER}/jwks') return original(process.env.TEST_JWKS_REDIRECT, init)
  return original(input, init)
}
`)

  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'src/server.mjs'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      PORT: String(port),
      BOARD_URL: ORIGIN,
      BOARD_DATA_DIR: join(dir, 'data'),
      CLOUDFLARE_ACCESS_TEAM_DOMAIN: ACCESS_ISSUER,
      CLOUDFLARE_ACCESS_AUD: 'human-aud',
      BOARD_PEOPLE: 'alice=alice@example.com,bob=bob@example.com',
      BOARD_INSTALLATIONS: 'alice@node=client123.access',
      BOARD_MEMBERSHIP_PHOTO: 'on',
      BOARD_MEMBERSHIP_TENANT: TENANT,
      BOARD_MEMBERSHIP_PROJECT: 'project_receiver',
      BOARD_MEMBERSHIP_EPOCH: 'epoch_1',
      BOARD_MEMBERSHIP_CAVERNA: 'on',
      BOARD_MEMBERSHIP_CAVERNA_ISSUER: ISSUER,
      BOARD_MEMBERSHIP_CAVERNA_JWKS_URI: `${ISSUER}/jwks`,
      BOARD_MEMBERSHIP_CAVERNA_AUDIENCE: PHOTO_DESTINATION,
      BOARD_MEMBERSHIP_CAVERNA_TENANT: TENANT,
      BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID: PHOTO_CLIENT,
      BOARD_MEMBERSHIP_CAVERNA_SUB: PHOTO_SUB,
      BOARD_MEMBERSHIP_CAVERNA_DEVICE: PHOTO_DEVICE,
      BOARD_CAVERNA_API: 'on',
      BOARD_CAVERNA_API_ISSUER: ISSUER,
      BOARD_CAVERNA_API_JWKS_URI: `${ISSUER}/jwks`,
      BOARD_CAVERNA_API_AUDIENCE: RESOURCE,
      BOARD_CAVERNA_API_TENANT: TENANT,
      BOARD_CAVERNA_API_CLIENT_ID: 'caverna-executor',
      BOARD_CAVERNA_PERSON_BINDINGS: 'access_sub_1=alice,access_sub_2=bob',
      TEST_JWKS_REDIRECT: jwks.url,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  t.after(async () => {
    if (!child.killed) {
      child.kill('SIGTERM')
      await new Promise((resolve) => child.once('exit', resolve))
    }
  })

  let healthy = false
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`server exited early: ${stderr}`)
    try {
      const response = await fetch(`${base}/healthz`)
      if (response.status === 200) { healthy = true; break }
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(healthy, true, `server did not become healthy: ${stderr}`)

  // Seed custody through the real membership photo receiver with its own service token + DPoP.
  const photoToken = await signToken({
    aud: PHOTO_DESTINATION, clientId: PHOTO_CLIENT, sub: PHOTO_SUB,
    scope: 'membership:write', device: PHOTO_DEVICE,
  })
  const photoProof = await dpopProof(photoToken, { method: 'POST', htu: PHOTO_DESTINATION })
  const seeded = await fetch(`${base}/api/v1/board/membership/photo`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `DPoP ${photoToken}`,
      dpop: photoProof,
    },
    body: photoBody(),
  })
  assert.equal(seeded.status, 200, await seeded.clone().text())

  const mcp = await request(base, '/mcp', { method: 'POST', noToken: true })
  assert.equal(mcp.status, 401)
  assert.equal(mcp.headers.get('www-authenticate'), `Bearer resource_metadata="${ORIGIN}${METADATA_PATH}", scope="board:read"`)

  // PRM is exact and differs from a nonexistent well-known route.
  const prm = await request(base, METADATA_PATH, { noToken: true })
  assert.equal(prm.status, 200)
  assert.deepEqual(prm.json, {
    resource: RESOURCE,
    authorization_servers: [ISSUER],
    scopes_supported: ['board:read', 'board:write'],
    bearer_methods_supported: ['header'],
  })
  const missingPrm = await request(base, `${METADATA_PATH}/missing`, { noToken: true })
  assert.notDeepEqual(missingPrm.json, prm.json)
  assert.notEqual(missingPrm.status === 200 && missingPrm.json?.resource === RESOURCE, true)

  // Public discovery stays public; /events is outside the nine-operation scope list.
  const openapi = await request(base, '/openapi.json', { noToken: true })
  assert.equal(openapi.status, 200)
  assert.ok(openapi.json?.paths?.['/me'])
  const mountedOpenapi = await request(base, '/api/board/openapi.json', { noToken: true })
  assert.equal(mountedOpenapi.status, 200)
  assert.ok(mountedOpenapi.json?.paths?.['/me'])
  const events = await request(base, '/api/board/events?after=0&wait=0', { scope: 'board:read' })
  assert.equal(events.status, 403)
  assert.equal(events.json?.error?.code, 'insufficient_scope')
  const unmounted = await request(base, '/me', { scope: 'board:read' })
  assert.equal(unmounted.status, 403)
  assert.equal(unmounted.json?.error?.code, 'insufficient_scope')

  // Establish one message for the parameterized reads and label writes.
  const created = await request(base, '/api/board/messages', {
    method: 'POST', scope: 'board:write', body: { channel: 'babel', text: 'receiver matrix seed' },
  })
  assert.equal(created.status, 201, created.text)
  const messageId = created.json?.message?.id ?? created.json?.id
  assert.ok(messageId)

  assert.equal(BOARD_OPERATIONS.length, 18)
  assert.equal(new Set(BOARD_OPERATIONS.map((op) => `${op.method} ${op.path}`)).size, 18)
  assert.equal(boardOperationScope('GET', '/api/board/posts/example'), 'board:read')
  const missingPost = await request(base, '/api/board/posts/example', { scope: 'board:read' })
  assert.equal(missingPost.status, 404)
  assert.equal(missingPost.json?.error?.code, 'post_not_found')
  assert.equal(boardOperationScope('GET', '/api/board/me'), 'board:read')
  assert.equal(boardOperationScope('POST', `/api/board/messages/${messageId}/labels`), 'board:write')
  assert.equal(boardOperationScope('GET', '/me'), null)
  assert.equal(boardOperationScope('POST', '/messages'), null)
  assert.equal(boardOperationScope('DELETE', '/api/board/me'), null)
  assert.equal(boardOperationScope('GET', '/api/board/events?channel=x&wait=0'), null)
  assert.equal(boardOperationScope('GET', '/api/board/messages?channel=babel'), 'board:read')

  const operations = [
    { method: 'GET', path: '/api/board/me', scope: 'board:read', success: 200 },
    { method: 'GET', path: '/api/board/channels', scope: 'board:read', success: 200 },
    { method: 'GET', path: '/api/board/actors', scope: 'board:read', success: 200 },
    { method: 'GET', path: '/api/board/messages?channel=babel', scope: 'board:read', success: 200 },
    { method: 'GET', path: '/api/board/threads?channel=babel', scope: 'board:read', success: 200 },
    { method: 'GET', path: `/api/board/messages/${messageId}`, scope: 'board:read', success: 200 },
    { method: 'GET', path: '/api/board/tasks', scope: 'board:read', success: 200 },
    { method: 'POST', path: '/api/board/messages', scope: 'board:write', success: 201, body: ({ text: 'matrix message' }) },
    { method: 'POST', path: `/api/board/messages/${messageId}/labels`, scope: 'board:write', success: 200, body: ({ set: { probe: 'ok' } }) },
    { method: 'POST', path: '/api/board/tasks', scope: 'board:write', success: 201, body: ({ text: 'matrix task' }) },
  ]
  const matrix = []
  for (const op of operations) {
    const body = op.body ? { channel: 'babel', ...op.body } : undefined
    const required = op.scope
    const wrong = required === 'board:read' ? 'board:write' : 'board:read'
    const challenge = `Bearer resource_metadata="${ORIGIN}${METADATA_PATH}", scope="${required}"`
    const row = { method: op.method, path: op.path, scope: required }

    const noToken = await request(base, op.path, { method: op.method, body, noToken: true })
    assert.equal(noToken.status, 401, `${op.method} ${op.path} no token: ${noToken.text}`)
    assert.equal(noToken.headers.get('www-authenticate'), challenge, `${op.method} ${op.path} challenge`)
    row.noToken = '401 challenge'

    const originAud = await request(base, op.path, {
      method: op.method, body, scope: required, tokenOptions: { aud: ORIGIN },
    })
    assert.equal(originAud.status, 401, `${op.method} ${op.path} origin audience: ${originAud.text}`)
    row.originAudience = '401'

    const userOnly = await request(base, op.path, { method: op.method, body, scope: 'user' })
    assert.equal(userOnly.status, 403, `${op.method} ${op.path} user only: ${userOnly.text}`)
    assert.equal(userOnly.json?.error?.code, 'insufficient_scope')
    row.userOnly = '403 insufficient_scope'

    const wrongScope = await request(base, op.path, { method: op.method, body, scope: wrong })
    assert.equal(wrongScope.status, 403, `${op.method} ${op.path} wrong scope: ${wrongScope.text}`)
    assert.equal(wrongScope.json?.error?.code, 'insufficient_scope')
    row.wrongScope = '403 insufficient_scope'

    const foreignIssuer = await request(base, op.path, {
      method: op.method, body, scope: required, tokenOptions: { iss: 'https://foreign.example' },
    })
    assert.equal(foreignIssuer.status, 401, `${op.method} ${op.path} foreign issuer: ${foreignIssuer.text}`)
    row.foreignIssuer = '401'

    const foreignSignature = await request(base, op.path, {
      method: op.method, body, scope: required,
      tokenOptions: { key: foreignKeys.privateKey, kid: 'k3' },
    })
    assert.equal(foreignSignature.status, 401, `${op.method} ${op.path} foreign signature: ${foreignSignature.text}`)
    row.foreignSignature = '401'

    const now = Math.floor(Date.now() / 1000)
    const expired = await request(base, op.path, {
      method: op.method, body, scope: required,
      tokenOptions: { iat: now - 500, exp: now - 200 },
    })
    assert.equal(expired.status, 401, `${op.method} ${op.path} expired: ${expired.text}`)
    assert.equal(expired.headers.get('www-authenticate'), challenge, `${op.method} ${op.path} expired challenge`)
    row.expired = '401 challenge'

    const overlong = await request(base, op.path, {
      method: op.method, body, scope: required,
      tokenOptions: { iat: now, exp: now + 300 },
    })
    assert.equal(overlong.status, 401, `${op.method} ${op.path} overlong lifetime: ${overlong.text}`)
    row.overlongLifetime = '401'

    const valid = await request(base, op.path, { method: op.method, body, scope: required })
    assert.equal(valid.status, op.success, `${op.method} ${op.path} valid ${required}: ${valid.text}`)
    row.valid = `${valid.status} ok`

    matrix.push(row)
  }
  const postTask = async (path, body, options = {}) => request(base, path, { method: 'POST', scope: 'board:write', body, ...options })
  const makeTask = async (channel) => {
    const made = await postTask('/api/board/tasks', { channel, text: 'isolated claim fixture' })
    assert.equal(made.status, 201, made.text)
    return made.json.task.id
  }
  const id = await makeTask('babel')
  const otherId = await makeTask('babel')
  const privateId = await makeTask('bots/alice')
  const path = (task, action) => `/api/board/tasks/${task}/${action}`
  for (const action of ['claim', 'renew', 'release', 'complete', 'block']) {
    const route = path(id, action)
    assert.equal(boardOperationScope('POST', route), 'board:write')
    const noToken = await postTask(route, {}, { noToken: true })
    assert.equal(noToken.status, 401, `${action}: ${noToken.text}`)
    const wrong = await postTask(route, {}, { scope: 'board:read' })
    assert.equal(wrong.status, 403, `${action}: ${wrong.text}`)
    assert.equal(wrong.json?.error?.code, 'insufficient_scope')
  }
  const held = await postTask(path(id, 'claim'), { lease: 60 })
  assert.equal(held.status, 200, held.text)
  const otherHeld = await postTask(path(otherId, 'claim'), { lease: 60 })
  assert.equal(otherHeld.status, 200, otherHeld.text)
  const claim = { epoch: held.json.claim.epoch, token: held.json.claim.token }
  const otherClaim = { epoch: otherHeld.json.claim.epoch, token: otherHeld.json.claim.token }
  const bob = { tokenOptions: { sub: 'u_2' } }
  const busy = await postTask(path(id, 'claim'), { lease: 60 }, bob)
  assert.equal(busy.status, 409, busy.text)
  for (const action of ['renew', 'release', 'complete', 'block']) {
    const extra = action === 'block' ? { reason: 'fixture hold' } : {}
    const alien = await postTask(path(id, action), { ...otherClaim, ...extra }, bob)
    assert.equal(alien.status, 409, `${action} other person: ${alien.text}`)
    const wrongClaim = await postTask(path(id, action), { ...otherClaim, ...extra })
    assert.equal(wrongClaim.status, 409, `${action} other task claim: ${wrongClaim.text}`)
    const noChannel = await postTask(path(privateId, action), { ...claim, ...extra }, bob)
    assert.equal(noChannel.status, 404, `${action} no channel: ${noChannel.text}`)
  }
  const noChannelClaim = await postTask(path(privateId, 'claim'), { lease: 60 }, bob)
  assert.equal(noChannelClaim.status, 404, noChannelClaim.text)
  // Board's native fence is a bearer capability: another channel member holding the
  // exact claim proof can renew it. Do not mistake a foreign proof for that case.
  const borrowed = await postTask(path(id, 'renew'), { ...claim, lease: 60 }, bob)
  assert.equal(borrowed.status, 200, borrowed.text)
  const renewed = await postTask(path(id, 'renew'), { ...claim, lease: 60 })
  assert.equal(renewed.status, 200, renewed.text)
  const released = await postTask(path(id, 'release'), claim)
  assert.equal(released.status, 200, released.text)
  const reclaimed = await postTask(path(id, 'claim'), { lease: 60 })
  assert.equal(reclaimed.status, 200, reclaimed.text)
  const completed = await postTask(path(id, 'complete'), { epoch: reclaimed.json.claim.epoch, token: reclaimed.json.claim.token, result: 'done' })
  assert.equal(completed.status, 200, completed.text)
  const blocked = await postTask(path(otherId, 'block'), { ...otherClaim, reason: 'fixture hold' })
  assert.equal(blocked.status, 200, blocked.text)
  assert.equal(boardOperationScope('POST', '/api/board/tasks/1/cancel'), null)
  assert.equal(boardOperationScope('POST', '/api/board/tasks/1/claim/extra'), null)
  console.log('RECEIVER_MATRIX ' + JSON.stringify(matrix))
})
