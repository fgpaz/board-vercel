// Synthetic bank for the project copy, end to end through `src/server.mjs`: an in-process issuer
// publishes over HTTP with its own DPoP key and people read through Board's own API. No real
// tenant, secret or network. Run with `npm run test:projection` after building @vercel/board.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { digestOf, PROJECTION_SCHEMA } from '../src/project-projection.mjs'
import { PROJECTION_PATH } from '../src/project-receiver.mjs'

const ORIGIN = 'https://board.invalid'
const ISSUER = 'https://issuer.invalid'
const TEAM = 'https://fixture.cloudflareaccess.com'
const TENANT = 'ten_bank'
const API = `${ORIGIN}/api/board`
const PHOTO = `${ORIGIN}/api/v1/board/membership/photo`
const PUBLISH = `${ORIGIN}${PROJECTION_PATH}`
const nowS = () => Math.floor(Date.now() / 1000)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const keys = await generateKeyPair('RS256')
const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
// One proof key per caller: nothing is a shared secret, the issuer only pins each thumbprint.
async function holder() {
  const pair = await generateKeyPair('ES256')
  const pub = await exportJWK(pair.publicKey)
  return { key: pair.privateKey, jwk: pub, jkt: await calculateJwkThumbprint(pub, 'sha256') }
}
const publisher = await holder()
const person = await holder()
const stranger = await holder()

async function token({ aud, clientId, sub, scope, device, by }) {
  return new SignJWT({ sub, jti: randomUUID(), tenant: TENANT, client_id: clientId, scope, device, cnf: { jkt: by.jkt } })
    .setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' })
    .setIssuer(ISSUER).setAudience(aud).setIssuedAt(nowS()).setExpirationTime(nowS() + 180).sign(keys.privateKey)
}
async function dpop(value, by, htm, htu) {
  return new SignJWT({ htm, htu, iat: nowS(), jti: randomUUID(), ath: createHash('sha256').update(value).digest('base64url') })
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: by.jwk }).sign(by.key)
}

let jwksCalls = 0
const jwks = http.createServer((req, res) => {
  if (req.url === '/issuer') jwksCalls += 1
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ keys: [jwk] }))
})
await new Promise((resolve) => jwks.listen(0, '127.0.0.1', resolve))
const probe = net.createServer()
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const base = `http://127.0.0.1:${port}`
const dir = await mkdtemp(join(tmpdir(), 'board-projection-'))
const preload = join(dir, 'redirect.mjs')
await writeFile(preload, `const original = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = String(input?.url ?? input)
  const path = url === '${ISSUER}/jwks' ? 'issuer' : url === '${TEAM}/cdn-cgi/access/certs' ? 'access' : null
  return path
    ? original('http://127.0.0.1:${jwks.address().port}/' + path, init) : original(input, init)
}
`)

const env = {
  PATH: process.env.PATH,
  PORT: String(port), BOARD_URL: ORIGIN, BOARD_DATA_DIR: join(dir, 'data'),
  CLOUDFLARE_ACCESS_TEAM_DOMAIN: TEAM, CLOUDFLARE_ACCESS_AUD: 'human-aud',
  BOARD_PEOPLE: 'alice=alice@example.com,bob=bob@example.com',
  BOARD_INSTALLATIONS: 'alice@node=client123.access',
  BOARD_MEMBERSHIP_PHOTO: 'on', BOARD_MEMBERSHIP_TENANT: TENANT,
  BOARD_MEMBERSHIP_PROJECT: 'project_bank', BOARD_MEMBERSHIP_EPOCH: 'epoch_1',
  BOARD_MEMBERSHIP_CAVERNA: 'on', BOARD_MEMBERSHIP_CAVERNA_ISSUER: ISSUER,
  BOARD_MEMBERSHIP_CAVERNA_JWKS_URI: `${ISSUER}/jwks`, BOARD_MEMBERSHIP_CAVERNA_AUDIENCE: PHOTO,
  BOARD_MEMBERSHIP_CAVERNA_TENANT: TENANT, BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID: 'svc_photo',
  BOARD_MEMBERSHIP_CAVERNA_SUB: 'svc_photo_sub', BOARD_MEMBERSHIP_CAVERNA_DEVICE: 'photo-node',
  BOARD_CAVERNA_API: 'on', BOARD_CAVERNA_API_ISSUER: ISSUER, BOARD_CAVERNA_API_JWKS_URI: `${ISSUER}/jwks`,
  BOARD_CAVERNA_API_AUDIENCE: API, BOARD_CAVERNA_API_TENANT: TENANT, BOARD_CAVERNA_API_CLIENT_ID: 'caverna-executor',
  BOARD_CAVERNA_PERSON_BINDINGS: 'access_sub_1=alice,access_sub_2=bob',
  BOARD_CAVERNA: 'on', BOARD_CAVERNA_TENANT: TENANT, BOARD_CAVERNA_LEASE_MS: '300000',
  BOARD_CAVERNA_PUBLICATION: 'on', BOARD_CAVERNA_PUBLICATION_ISSUER: ISSUER,
  BOARD_CAVERNA_PUBLICATION_JWKS_URI: `${ISSUER}/jwks`, BOARD_CAVERNA_PUBLICATION_CLIENT_ID: 'svc_projects',
  BOARD_CAVERNA_PUBLICATION_SUB: 'svc_projects_sub', BOARD_CAVERNA_PUBLICATION_DEVICE: 'projects-node',
  BOARD_CAVERNA_PUBLICATION_EPOCH: 'epoch_1',
}

let child
let stderr = ''
async function start(extra = {}) {
  stderr = ''
  child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'src/server.mjs'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...env, ...extra }, stdio: ['ignore', 'ignore', 'pipe'],
  })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) throw new Error(`server exited early: ${stderr}`)
    try { if ((await fetch(`${base}/healthz`)).ok) return } catch { /* not listening yet */ }
    await sleep(50)
  }
  throw new Error('server did not start')
}
async function stop() {
  if (!child || child.exitCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGTERM')
  await exited
}

async function post(path, url, caller, body) {
  const by = caller.by ?? publisher
  const value = await token({ aud: url, scope: 'membership:write', ...caller, by })
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { authorization: `DPoP ${value}`, dpop: await dpop(value, by, 'POST', url) },
    body: JSON.stringify(body),
  })
  return { status: response.status, json: await response.json().catch(() => null) }
}
const PUBLISHER = { clientId: 'svc_projects', sub: 'svc_projects_sub', device: 'projects-node', by: publisher }

const member = (userId) => ({ userId, permissions: ['read', 'post'] })
function delivery(version, { p = ['alice'], q = ['alice', 'bob'], pState = 'active', issuedAt = Date.now() - 5, ttl = 60_000, ...over } = {}) {
  const snapshot = {
    schema: PROJECTION_SCHEMA, tenant: TENANT, epoch: 'epoch_1', version,
    projects: [
      { id: 'p', channel: 'project/p', state: pState, members: p.map(member) },
      { id: 'q', channel: 'project/q', state: 'active', members: q.map(member) },
    ],
    ...over,
  }
  snapshot.digest = digestOf(snapshot)
  return { issuedAt, validUntil: issuedAt + ttl, snapshot }
}
const publish = (body, caller = PUBLISHER) => post(PROJECTION_PATH, PUBLISH, caller, body)

async function call(sub, method, path, body) {
  const value = await token({ aud: API, clientId: 'caverna-executor', sub, scope: 'board:read board:write', device: 'laptop', by: person })
  const response = await fetch(`${base}/api/board${path}`, {
    method,
    headers: { authorization: `DPoP ${value}`, dpop: await dpop(value, person, method, `${API}${path.split('?')[0]}`), 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  })
  return { status: response.status, json: await response.json().catch(() => null) }
}
async function installation(path) {
  const assertion = await new SignJWT({ common_name: 'client123.access' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(TEAM).setAudience('human-aud').setIssuedAt(nowS()).setExpirationTime(nowS() + 180).sign(keys.privateKey)
  const response = await fetch(`${base}/api/board${path}`, { headers: { 'cf-access-jwt-assertion': assertion } })
  return { status: response.status, json: await response.json().catch(() => null) }
}
const ALICE = 'u_1'
const BOB = 'u_2'
const roots = {}
// A list a caller may not read answers 200 and empty, so access is what the caller can actually see.
const visible = (answer) => answer.status === 200 && answer.json.messages.length > 0
const read = async (who, channel) => visible(await call(who, 'GET', `/messages?channel=${channel}`))
const write = async (who, project) => (await call(who, 'POST', '/messages', { channel: `project/${project}`, text: 'bank' })).status
/** `[alice P, alice Q, bob P, bob Q, alice babel]`: who sees the channel's messages. */
const matrix = async () => [await read(ALICE, 'project/p'), await read(ALICE, 'project/q'),
  await read(BOB, 'project/p'), await read(BOB, 'project/q'), await read(ALICE, 'babel')]
const CLOSED = [false, false, false, false, true]
const MEMBERS = [true, true, false, true, true]
const Q_ONLY = [false, true, false, true, true]
const pass = (name) => console.log('PASS', name)

try {
  await start()
  const seeded = await post('/api/v1/board/membership/photo', PHOTO,
    { clientId: 'svc_photo', sub: 'svc_photo_sub', device: 'photo-node' }, {
      schema: 'caverna.membership/v0', kind: 'project', destination: 'board', tenant: TENANT, project: 'project_bank',
      epoch: 'epoch_1', revision: 1, issued_at: new Date().toISOString(),
      people: [
        { access_iss: TEAM, access_sub: 'access_sub_1', subject: ALICE, role: 'owner' },
        { access_iss: TEAM, access_sub: 'access_sub_2', subject: BOB, role: 'member' },
      ],
    })
  assert.equal(seeded.status, 200)
  assert.equal((await call(ALICE, 'POST', '/messages', { channel: 'babel', text: 'unrelated' })).status, 201)
  assert.equal(await write(ALICE, 'p'), 403)
  assert.deepEqual(await matrix(), CLOSED)
  pass('no copy: project/ closed, unrelated channel open')

  const first = delivery(1)
  for (const [name, caller, status] of [
    ['other client', { ...PUBLISHER, clientId: 'svc_photo' }, 401],
    ['other subject', { ...PUBLISHER, sub: 'svc_other' }, 403],
    ['other device', { ...PUBLISHER, device: 'other' }, 403],
    ['other scope', { ...PUBLISHER, scope: 'board:write' }, 401],
    ['other audience', { ...PUBLISHER, aud: PHOTO }, 401],
  ]) assert.equal((await publish(first, caller)).status, status, name)
  const unbound = await token({ aud: PUBLISH, scope: 'membership:write', ...PUBLISHER })
  for (const headers of [{}, { authorization: `Bearer ${unbound}` },
    { authorization: `DPoP ${unbound}`, dpop: await dpop(unbound, stranger, 'POST', PUBLISH) }])
    assert.equal((await fetch(`${base}${PROJECTION_PATH}`, { method: 'POST', headers, body: JSON.stringify(first) })).status, 401)
  assert.equal((await publish({ ...first, snapshot: { ...first.snapshot, version: 2 } })).status, 409)
  assert.equal((await publish(delivery(1, { tenant: 'ten_other' }))).status, 400)
  assert.equal((await publish(delivery(1, { epoch: 'epoch_2' }))).status, 409)
  assert.equal((await publish(delivery(1, { ttl: 300_001 }))).status, 400)
  assert.equal((await publish(delivery(1, { issuedAt: Date.now() + 60_000 }))).status, 400)
  assert.deepEqual(await matrix(), CLOSED)
  pass('publisher boundary: identity, scope, proof, tenant, epoch, digest and validity refusals apply nothing')

  const ack = await publish(first)
  assert.equal(ack.status, 200)
  assert.equal(ack.json.version, 1)
  assert.equal(ack.json.digest, first.snapshot.digest)
  assert.equal(ack.json.tenant, TENANT)
  assert.equal(ack.json.audience, PUBLISH)
  assert.equal(Date.parse(ack.json.expiresAt), first.validUntil)
  assert.ok(!JSON.stringify(ack.json).includes('alice'))
  for (const project of ['p', 'q']) {
    const made = await call(ALICE, 'POST', '/messages', { channel: `project/${project}`, text: 'bank' })
    assert.equal(made.status, 201)
    roots[project] = made.json.message?.id ?? made.json.id
  }
  const calls = jwksCalls
  assert.deepEqual(await matrix(), MEMBERS)
  assert.equal((await call(ALICE, 'GET', `/messages/${roots.p}`)).status, 200)
  const bobP = await call(BOB, 'GET', `/messages/${roots.p}`)
  assert.ok([403, 404].includes(bobP.status), `bob reads P by id: ${bobP.status}`)
  assert.equal(await write(BOB, 'p'), 403)
  assert.equal(visible(await installation('/messages?channel=babel')), true)
  for (const project of ['p', 'q']) {
    assert.equal(visible(await installation(`/messages?channel=project/${project}`)), false)
    assert.ok([403, 404].includes((await installation(`/messages/${roots[project]}`)).status))
  }
  assert.equal(jwksCalls, calls)
  pass('receipt; member and second project allowed/denied; installation is not the person; no issuer call per request')

  assert.equal((await publish(delivery(2, { p: [] }))).status, 200)
  assert.deepEqual(await matrix(), Q_ONLY)
  assert.equal(await write(ALICE, 'p'), 403)
  assert.equal((await publish(first)).status, 409)
  assert.equal((await publish(delivery(2))).status, 409)
  assert.deepEqual(await matrix(), Q_ONLY)
  pass('removal keeps unrelated access; stale replay and same-version change refused')

  assert.equal((await publish(delivery(3, { pState: 'archived' }))).status, 200)
  assert.deepEqual(await matrix(), Q_ONLY)
  pass('archived project denied')

  const short = delivery(4, { ttl: 2500 })
  assert.equal((await publish(short)).status, 200)
  assert.deepEqual(await matrix(), MEMBERS)
  await stop()
  await start()
  await sleep(Math.max(0, short.validUntil - Date.now()) + 50)
  assert.equal((await publish(short)).status, 200)
  assert.deepEqual(await matrix(), CLOSED)
  pass('missing update: expiry closes project/ across restart and resend, unrelated access stays')

  assert.equal((await publish(delivery(5))).status, 200)
  assert.deepEqual(await matrix(), MEMBERS)
  assert.equal((await publish(delivery(6, { issuedAt: Date.now() - 301_000, ttl: 300_000 }))).status, 200)
  assert.deepEqual(await matrix(), CLOSED)
  assert.equal((await publish(delivery(7))).status, 200)
  assert.deepEqual(await matrix(), MEMBERS)
  pass('late expired higher version fences the old copy; newer version recovers')

  await stop()
  await start({ BOARD_CAVERNA_PUBLICATION: 'off', BOARD_CAVERNA: 'off', ...Object.fromEntries(
    Object.keys(env).filter((key) => key.startsWith('BOARD_CAVERNA_PUBLICATION_')).map((key) => [key, undefined])) })
  assert.equal((await publish(delivery(8))).status === 200, false)
  assert.deepEqual(await matrix(), CLOSED)
  pass('rollback: both switches off, no receiver and project/ closed with the copy on disk')
} finally {
  await stop()
  jwks.close()
  await rm(dir, { recursive: true, force: true })
}
