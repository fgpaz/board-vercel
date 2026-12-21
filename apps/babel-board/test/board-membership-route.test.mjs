import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { MEMBERSHIP_PATH, MEMBERSHIP_SCOPE, membershipPhotoConfig, membershipRoute } from '../src/board-membership-route.mjs'

const ORIGIN = 'https://board.contedi.com'
const DESTINATION = `${ORIGIN}${MEMBERSHIP_PATH}`
const TENANT = 'ten_membership'
const PROJECT = 'project_membership'
const EPOCH = 'epoch_1'
const CLIENT_ID = 'svc_board_photo_publisher'
const SUBJECT = 'svc_board_photo_publisher_service'
const DEVICE = 'publisher_node_1'
const ACCESS_ISSUER = 'https://fixture.cloudflareaccess.com'
const ACCESS_CLIENT_ID = 'publisher-access-id'
const ACCESS_AUDIENCE = 'photo-access-aud'
const HUMAN_AUDIENCE = 'human-access-aud'

const tokenKeys = await generateKeyPair('RS256')
const tokenJwk = { ...(await exportJWK(tokenKeys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
const rs512Keys = await generateKeyPair('RS512')
const proofKeys = await generateKeyPair('ES256')
const proofPublic = await exportJWK(proofKeys.publicKey)
const proofPrivateJwk = { ...proofPublic, d: 'private' }
const proofJkt = await calculateJwkThumbprint(proofPublic, 'sha256')
const otherProofKeys = await generateKeyPair('ES256')
const otherProofPublic = await exportJWK(otherProofKeys.publicKey)
const otherProofJkt = await calculateJwkThumbprint(otherProofPublic, 'sha256')
const accessKeys = await generateKeyPair('RS256')
const accessJwk = { ...(await exportJWK(accessKeys.publicKey)), kid: 'access1', alg: 'RS256', use: 'sig' }

let tokenSequence = 0
let proofSequence = 0

async function startJwks(keys = [tokenJwk]) {
  let fetches = 0
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/jwks') {
      fetches += 1
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ keys }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const issuer = `http://127.0.0.1:${server.address().port}`
  return {
    issuer,
    jwksUri: `${issuer}/jwks`,
    fetches: () => fetches,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function startReceiver(membership) {
  const server = http.createServer((req, res) => {
    if (req.url !== MEMBERSHIP_PATH) {
      res.writeHead(404)
      res.end()
      return
    }
    membership.receive(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500)
        res.end()
      } else res.destroy()
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}${MEMBERSHIP_PATH}`
  const send = (body, { headers = {}, method = 'POST' } = {}) => new Promise((resolve, reject) => {
    const request = http.request(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
    }, (response) => {
      let text = ''
      response.on('data', (chunk) => { text += chunk })
      response.on('end', () => {
        let json = null
        try { json = JSON.parse(text) } catch { /* plain or empty body */ }
        resolve({ status: response.statusCode, text, json })
      })
    })
    request.on('error', reject)
    request.end(body)
  })
  return { send, url, close: () => new Promise((resolve) => server.close(resolve)) }
}

function cavernaEnv(issuer, overrides = {}) {
  return {
    BOARD_MEMBERSHIP_PHOTO: 'on',
    BOARD_MEMBERSHIP_CAVERNA: 'on',
    BOARD_MEMBERSHIP_TENANT: TENANT,
    BOARD_MEMBERSHIP_PROJECT: PROJECT,
    BOARD_MEMBERSHIP_EPOCH: EPOCH,
    BOARD_MEMBERSHIP_CAVERNA_ISSUER: issuer,
    BOARD_MEMBERSHIP_CAVERNA_JWKS_URI: `${issuer}/jwks`,
    BOARD_MEMBERSHIP_CAVERNA_AUDIENCE: DESTINATION,
    BOARD_MEMBERSHIP_CAVERNA_TENANT: TENANT,
    BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID: CLIENT_ID,
    BOARD_MEMBERSHIP_CAVERNA_SUB: SUBJECT,
    BOARD_MEMBERSHIP_CAVERNA_DEVICE: DEVICE,
    ...overrides,
  }
}

function accessEnv(overrides = {}) {
  return {
    BOARD_MEMBERSHIP_PHOTO: 'on',
    BOARD_MEMBERSHIP_TENANT: TENANT,
    BOARD_MEMBERSHIP_PROJECT: PROJECT,
    BOARD_MEMBERSHIP_EPOCH: EPOCH,
    BOARD_MEMBERSHIP_ACCESS_AUD: ACCESS_AUDIENCE,
    BOARD_MEMBERSHIP_ACCESS_CLIENT_ID: ACCESS_CLIENT_ID,
    ...overrides,
  }
}

function configContext(dir) {
  return { dir, origin: ORIGIN, teamDomain: ACCESS_ISSUER, humanAudience: HUMAN_AUDIENCE }
}

function photoBody({ nowMs = Date.now(), revision = 1, issuedAt = new Date(nowMs).toISOString() } = {}) {
  return Buffer.from(JSON.stringify({
    schema: 'caverna.membership/v0',
    kind: 'project',
    destination: 'board',
    tenant: TENANT,
    project: PROJECT,
    epoch: EPOCH,
    revision,
    issued_at: issuedAt,
    people: [{
      access_iss: ACCESS_ISSUER,
      access_sub: 'u_access_1',
      subject: 'u_subject_1',
      role: 'owner',
    }],
  }))
}

async function serviceToken({
  issuer, now, sub = SUBJECT, clientId = CLIENT_ID, device = DEVICE,
  scope = MEMBERSHIP_SCOPE, audience = DESTINATION, tenant = TENANT,
  jti = `token_${++tokenSequence}`, cnf = { jkt: proofJkt },
  iat = now, exp = now + 200, alg = 'RS256', typ = 'at+jwt', kid = 'k1',
} = {}) {
  const payload = {}
  for (const [key, value] of Object.entries({ sub, tenant, client_id: clientId, device, scope, jti, cnf })) {
    if (value === undefined || value === null) delete payload[key]
    else payload[key] = value
  }
  const jwt = new SignJWT(payload)
    .setProtectedHeader({ alg, typ, kid })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
  return jwt.sign(alg === 'RS512' ? rs512Keys.privateKey : tokenKeys.privateKey)
}

async function dpopProof(token, {
  htm = 'POST', htu = DESTINATION, iat, jti = `proof_${++proofSequence}`,
  ath = createHash('sha256').update(token).digest('base64url'),
  alg = 'ES256', privateKey = proofKeys.privateKey, publicJwk = proofPublic,
  typ = 'dpop+jwt', claims = {},
} = {}) {
  const payload = { htm, htu, iat, jti, ath, ...claims }
  for (const [key, value] of Object.entries(payload)) if (value === undefined || value === null) delete payload[key]
  const protectedHeader = { typ, alg, jwk: publicJwk }
  return new SignJWT(payload).setProtectedHeader(protectedHeader).sign(privateKey)
}

function routeFor(env, dir, extra = {}) {
  const config = membershipPhotoConfig(env, configContext(dir))
  assert.ok(config, 'expected an enabled membership config')
  return membershipRoute({ ...config, ...extra })
}

test('membership config keeps Access as the default and refuses incomplete or mixed Caverna configuration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'board-membership-config-'))
  try {
    assert.equal(membershipPhotoConfig({ ...accessEnv(), BOARD_MEMBERSHIP_PHOTO: 'off' }, configContext(dir)), null)
    const access = membershipPhotoConfig(accessEnv(), configContext(dir))
    assert.equal(access.teamDomain, ACCESS_ISSUER)
    assert.equal(access.caverna, undefined)
    assert.doesNotThrow(() => membershipRoute(access))

    assert.throws(() => membershipPhotoConfig(accessEnv({ BOARD_MEMBERSHIP_PHOTO: 'yes' }), configContext(dir)), /BOARD_MEMBERSHIP_PHOTO/)
    assert.throws(() => membershipPhotoConfig(accessEnv({ BOARD_MEMBERSHIP_CAVERNA: 'maybe' }), configContext(dir)), /BOARD_MEMBERSHIP_CAVERNA/)

    const issuer = 'https://identidad.contedi.com'
    const base = cavernaEnv(issuer)
    for (const key of ['BOARD_MEMBERSHIP_ACCESS_AUD', 'BOARD_MEMBERSHIP_ACCESS_CLIENT_ID']) {
      assert.throws(() => membershipPhotoConfig({ ...base, [key]: 'mixed' }, configContext(dir)), /cannot be combined/)
    }
    for (const key of [
      'BOARD_MEMBERSHIP_CAVERNA_ISSUER', 'BOARD_MEMBERSHIP_CAVERNA_JWKS_URI',
      'BOARD_MEMBERSHIP_CAVERNA_AUDIENCE', 'BOARD_MEMBERSHIP_CAVERNA_TENANT',
      'BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID', 'BOARD_MEMBERSHIP_CAVERNA_SUB',
      'BOARD_MEMBERSHIP_CAVERNA_DEVICE',
    ]) {
      assert.throws(() => membershipPhotoConfig({ ...accessEnv(), [key]: 'mixed' }, configContext(dir)), /cannot be combined/)
    }
    for (const key of [
      'BOARD_MEMBERSHIP_TENANT', 'BOARD_MEMBERSHIP_PROJECT', 'BOARD_MEMBERSHIP_EPOCH',
      'BOARD_MEMBERSHIP_CAVERNA_ISSUER', 'BOARD_MEMBERSHIP_CAVERNA_JWKS_URI',
      'BOARD_MEMBERSHIP_CAVERNA_AUDIENCE', 'BOARD_MEMBERSHIP_CAVERNA_TENANT',
      'BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID', 'BOARD_MEMBERSHIP_CAVERNA_SUB',
      'BOARD_MEMBERSHIP_CAVERNA_DEVICE',
    ]) {
      const env = { ...base }
      delete env[key]
      assert.throws(() => membershipPhotoConfig(env, configContext(dir)), new RegExp(key))
      assert.throws(() => membershipPhotoConfig({ ...base, [key]: '' }, configContext(dir)), new RegExp(key))
    }
    assert.throws(() => membershipPhotoConfig({ ...base, BOARD_MEMBERSHIP_CAVERNA_AUDIENCE: 'https://board.contedi.com/api/board' }, configContext(dir)), /must equal/)
    assert.throws(() => membershipPhotoConfig({ ...base, BOARD_MEMBERSHIP_CAVERNA_TENANT: 'other_tenant' }, configContext(dir)), /TENANT/)
    for (const bad of ['photo_publisher', 'mi-mcp-dispositivo', 'caverna-executor', 'svc_', 'svc_bad space']) {
      assert.throws(() => membershipPhotoConfig({ ...base, BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID: bad }, configContext(dir)), /svc_/)
    }

    const caverna = membershipPhotoConfig(base, configContext(dir))
    assert.equal(caverna.caverna.audience, DESTINATION)
    assert.throws(() => membershipRoute({ ...access, caverna: caverna.caverna }), /cannot combine/)
    assert.throws(() => membershipRoute({
      ...caverna,
      caverna: { ...caverna.caverna, audience: 'https://board.contedi.com/api/board' },
    }), /must equal/)
    assert.throws(() => membershipRoute({
      ...caverna,
      caverna: { ...caverna.caverna, issuer: 'https://identidad.contedi.com/' },
    }), /issuer/)
    assert.throws(() => membershipRoute({
      ...caverna,
      caverna: { ...caverna.caverna, jwksUri: 'https://other.example/jwks' },
    }), /jwksUri/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Caverna mode receives and ACKs a valid service token + DPoP proof, reopens custody, and caches JWKS', async (t) => {
  const jwks = await startJwks()
  t.after(() => jwks.close())
  const dir = await mkdtemp(join(tmpdir(), 'board-membership-caverna-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const nowMs = Date.now()
  const now = Math.floor(nowMs / 1000)
  const route = routeFor(cavernaEnv(jwks.issuer), dir, { clock: () => nowMs })
  const receiver = await startReceiver(route)
  t.after(() => receiver.close())

  const body = photoBody({ nowMs, revision: 1 })
  const token = await serviceToken({ issuer: jwks.issuer, now })
  const proof = await dpopProof(token, { iat: now })
  const accepted = await receiver.send(body, {
    headers: { authorization: `DPoP ${token}`, dpop: proof },
  })
  assert.equal(accepted.status, 200, accepted.text)
  assert.equal(accepted.json.kind, 'project')
  assert.equal(accepted.json.tenant, TENANT)
  assert.equal(accepted.json.destination, 'board')
  assert.equal(accepted.json.epoch, EPOCH)
  assert.equal(accepted.json.applied_revision, 1)
  assert.equal(accepted.json.applied_digest, createHash('sha256').update(body).digest('hex'))
  assert.equal(jwks.fetches(), 1)

  // Replaying the same proof jti is denied without touching custody or refetching JWKS.
  const replay = await receiver.send(body, {
    headers: { authorization: `DPoP ${token}`, dpop: proof },
  })
  assert.equal(replay.status, 401)
  assert.equal(replay.json.error, 'unauthorized')
  assert.equal(jwks.fetches(), 1)

  // Reopen custody from the same directory with a fresh route instance.
  const reopened = routeFor(cavernaEnv(jwks.issuer), dir, { clock: () => nowMs })
  const binding = reopened.readers.resolveCavernaSubject({ tenant: TENANT, subject: 'u_subject_1' })
  assert.equal(binding.subject, 'u_subject_1')
  assert.equal(binding.role, 'owner')
  assert.equal(binding.photo.revision, 1)
  assert.equal(binding.photo.digest, accepted.json.applied_digest)
  assert.equal(jwks.fetches(), 1)
})

test('Caverna mode rejects the negative matrix with zero custody mutation and safe statuses', async (t) => {
  const jwks = await startJwks()
  t.after(() => jwks.close())
  const dir = await mkdtemp(join(tmpdir(), 'board-membership-negative-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const nowMs = Date.now()
  const now = Math.floor(nowMs / 1000)
  const route = routeFor(cavernaEnv(jwks.issuer), dir, { clock: () => nowMs })
  const receiver = await startReceiver(route)
  t.after(() => receiver.close())
  const body = photoBody({ nowMs, revision: 1 })
  const make = (tokenOptions = {}) => serviceToken({ issuer: jwks.issuer, now, ...tokenOptions })
  const caseRequest = async ({ tokenOptions = {}, proofOptions = {}, scheme = 'DPoP', omitToken = false, omitProof = false, extraHeaders = {}, bodyOverride = body }) => {
    const token = omitToken ? null : await make(tokenOptions)
    const headers = { ...extraHeaders }
    if (token !== null) headers.authorization = `${scheme} ${token}`
    if (!omitProof) headers.dpop = await dpopProof(token ?? 'missing-token', { iat: now, ...proofOptions })
    return { body: bodyOverride, headers }
  }

  const validToken = await make()
  const invalidCases = [
    { name: 'missing Authorization', expected: 401, request: async () => ({ body, headers: { dpop: await dpopProof(validToken, { iat: now }) } }) },
    { name: 'Bearer for bound token', expected: 401, request: async () => {
      const token = await make()
      return { body, headers: { authorization: `Bearer ${token}`, dpop: await dpopProof(token, { iat: now }) } }
    } },
    { name: 'missing DPoP proof', expected: 401, request: async () => {
      const token = await make()
      return { body, headers: { authorization: `DPoP ${token}` } }
    } },
    { name: 'copied token with another proof key', expected: 401, request: async () => {
      const token = await make()
      const proof = await dpopProof(token, {
        iat: now, privateKey: otherProofKeys.privateKey, publicJwk: otherProofPublic,
      })
      return { body, headers: { authorization: `DPoP ${token}`, dpop: proof } }
    } },
    { name: 'token cnf.jkt differs from proof key', expected: 401, request: async () => {
      const token = await make({ cnf: { jkt: otherProofJkt } })
      return { body, headers: { authorization: `DPoP ${token}`, dpop: await dpopProof(token, { iat: now }) } }
    } },
    { name: 'proof signed by a different key than its JWK', expected: 401, request: async () => {
      const token = await make()
      const proof = await dpopProof(token, {
        iat: now, privateKey: otherProofKeys.privateKey, publicJwk: proofPublic,
      })
      return { body, headers: { authorization: `DPoP ${token}`, dpop: proof } }
    } },
    { name: 'wrong htm', expected: 401, request: () => caseRequest({ proofOptions: { htm: 'GET' } }) },
    { name: 'wrong htu host', expected: 401, request: () => caseRequest({ proofOptions: { htu: 'https://evil.example/api/v1/board/membership/photo' } }) },
    { name: 'wrong htu path', expected: 401, request: () => caseRequest({ proofOptions: { htu: `${ORIGIN}/api/v1/board/membership/other` } }) },
    { name: 'wrong audience', expected: 401, request: () => caseRequest({ tokenOptions: { audience: `${ORIGIN}/api/board` } }) },
    { name: 'wrong scope', expected: 401, request: () => caseRequest({ tokenOptions: { scope: 'user' } }) },
    { name: 'extra scope', expected: 401, request: () => caseRequest({ tokenOptions: { scope: `${MEMBERSHIP_SCOPE} board:read` } }) },
    { name: 'duplicate scope', expected: 401, request: () => caseRequest({ tokenOptions: { scope: `${MEMBERSHIP_SCOPE} ${MEMBERSHIP_SCOPE}` } }) },
    { name: 'missing scope', expected: 401, request: () => caseRequest({ tokenOptions: { scope: null } }) },
    { name: 'wrong tenant', expected: 401, request: () => caseRequest({ tokenOptions: { tenant: 'other_tenant' } }) },
    { name: 'wrong client_id', expected: 401, request: () => caseRequest({ tokenOptions: { clientId: 'svc_other_publisher' } }) },
    { name: 'wrong device', expected: 403, request: () => caseRequest({ tokenOptions: { device: 'other_device' } }) },
    { name: 'wrong subject', expected: 403, request: () => caseRequest({ tokenOptions: { sub: 'svc_other_subject' } }) },
    { name: 'expired token', expected: 401, request: () => caseRequest({ tokenOptions: { iat: now - 100, exp: now - 1 } }) },
    { name: 'lifetime over 299 seconds', expected: 401, request: () => caseRequest({ tokenOptions: { exp: now + 300 } }) },
    { name: 'future iat', expected: 401, request: () => caseRequest({ tokenOptions: { iat: now + 1, exp: now + 200 } }) },
    { name: 'missing jti', expected: 401, request: () => caseRequest({ tokenOptions: { jti: null } }) },
    { name: 'empty jti', expected: 401, request: () => caseRequest({ tokenOptions: { jti: '' } }) },
    { name: 'missing cnf', expected: 401, request: () => caseRequest({ tokenOptions: { cnf: null } }) },
    { name: 'malformed cnf.jkt', expected: 401, request: () => caseRequest({ tokenOptions: { cnf: { jkt: 'short' } } }) },
    { name: 'wrong token typ', expected: 401, request: () => caseRequest({ tokenOptions: { typ: 'jwt' } }) },
    { name: 'wrong token alg', expected: 401, request: () => caseRequest({ tokenOptions: { alg: 'RS512' } }) },
    { name: 'stale proof iat', expected: 401, request: () => caseRequest({ proofOptions: { iat: now - 61 } }) },
    { name: 'future proof iat', expected: 401, request: () => caseRequest({ proofOptions: { iat: now + 61 } }) },
    { name: 'wrong ath', expected: 401, request: () => caseRequest({ proofOptions: { ath: 'wrong' } }) },
    { name: 'missing proof jti', expected: 401, request: () => caseRequest({ proofOptions: { jti: null } }) },
    { name: 'wrong proof typ', expected: 401, request: () => caseRequest({ proofOptions: { typ: 'jwt' } }) },
    { name: 'private JWK in proof', expected: 401, request: () => caseRequest({ proofOptions: { publicJwk: proofPrivateJwk } }) },
    { name: 'valid Access assertion is not a fallback', expected: 401, request: async () => {
      const assertion = await new SignJWT({ common_name: ACCESS_CLIENT_ID })
        .setProtectedHeader({ alg: 'RS256', kid: 'access1' }).setIssuer(ACCESS_ISSUER)
        .setAudience(ACCESS_AUDIENCE).setIssuedAt(now).setExpirationTime(now + 200)
        .sign(accessKeys.privateKey)
      return {
        body,
        headers: { 'cf-access-jwt-assertion': assertion, cookie: `CF_Authorization=${assertion}` },
      }
    } },
  ]

  for (const item of invalidCases) {
    const request = await item.request()
    const response = await receiver.send(request.body, { headers: request.headers })
    assert.equal(response.status, item.expected, `${item.name}: ${response.text}`)
    assert.equal(response.json?.applied_revision, undefined, `${item.name} must not ACK`)
    assert.equal(response.json?.error === 'unauthorized' || response.json?.error === 'forbidden', true, `${item.name}: ${response.text}`)
  }
  assert.throws(() => route.readers.resolveCavernaSubject({ tenant: TENANT, subject: 'u_subject_1' }), /snapshot missing/)

  // Body boundaries and custody rejection with valid authentication: no ACK, no mutation.
  const oversizedToken = await make()
  const oversized = await receiver.send(Buffer.alloc(256 * 1024 + 1), {
    headers: {
      authorization: `DPoP ${oversizedToken}`,
      dpop: await dpopProof(oversizedToken, { iat: now }),
    },
  })
  assert.equal(oversized.status, 413)
  assert.equal(oversized.json.error, 'body_too_large')
  assert.throws(() => route.readers.resolveCavernaSubject({ tenant: TENANT, subject: 'u_subject_1' }), /snapshot missing/)

  const boundaryToken = await make()
  const boundaryProof = await dpopProof(boundaryToken, { iat: now })
  const maxBytes = await receiver.send(Buffer.alloc(256 * 1024), {
    headers: { authorization: `DPoP ${boundaryToken}`, dpop: boundaryProof },
  })
  assert.equal(maxBytes.status, 400)
  assert.equal(maxBytes.json.error, 'rejected')
  const invalidPhotoToken = await make()
  const invalidPhoto = await receiver.send(Buffer.from('{"schema":"not-membership"}'), {
    headers: {
      authorization: `DPoP ${invalidPhotoToken}`,
      dpop: await dpopProof(invalidPhotoToken, { iat: now }),
    },
  })
  assert.equal(invalidPhoto.status, 400)
  assert.equal(invalidPhoto.json.error, 'rejected')
  assert.throws(() => route.readers.resolveCavernaSubject({ tenant: TENANT, subject: 'u_subject_1' }), /snapshot missing/)

  // Only a fully verified request reaches custody.
  const acceptedToken = await make()
  const accepted = await receiver.send(body, {
    headers: { authorization: `DPoP ${acceptedToken}`, dpop: await dpopProof(acceptedToken, { iat: now }) },
  })
  assert.equal(accepted.status, 200, accepted.text)
  assert.equal(accepted.json.applied_revision, 1)
  assert.equal(jwks.fetches(), 1)
})

test('Access mode still verifies its own assertion and never falls back to Caverna credentials', async (t) => {
  let fetches = 0
  const jwksServer = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/cdn-cgi/access/certs') {
      fetches += 1
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ keys: [accessJwk] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((resolve) => jwksServer.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => jwksServer.close(resolve)))
  const localJwksUrl = `http://127.0.0.1:${jwksServer.address().port}/cdn-cgi/access/certs`
  const realFetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    if (String(input) === `${ACCESS_ISSUER}/cdn-cgi/access/certs`) return realFetch(localJwksUrl, init)
    return realFetch(input, init)
  }
  t.after(() => { globalThis.fetch = realFetch })

  const dir = await mkdtemp(join(tmpdir(), 'board-membership-access-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const route = routeFor(accessEnv(), dir)
  const receiver = await startReceiver(route)
  t.after(() => receiver.close())
  const now = Math.floor(Date.now() / 1000)
  const body = photoBody({ nowMs: Date.now(), revision: 1 })
  const assertion = await new SignJWT({ common_name: ACCESS_CLIENT_ID })
    .setProtectedHeader({ alg: 'RS256', kid: 'access1' })
    .setIssuer(ACCESS_ISSUER)
    .setAudience(ACCESS_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + 200)
    .sign(accessKeys.privateKey)
  const accepted = await receiver.send(body, { headers: { 'cf-access-jwt-assertion': assertion } })
  assert.equal(accepted.status, 200, accepted.text)
  assert.equal(accepted.json.applied_revision, 1)
  assert.equal(fetches, 1)
  const binding = route.readers.resolveAccess({ tenant: TENANT, issuer: ACCESS_ISSUER, subject: 'u_access_1' })
  assert.equal(binding.subject, 'u_subject_1')

  const wrongClient = await new SignJWT({ common_name: 'other-client' })
    .setProtectedHeader({ alg: 'RS256', kid: 'access1' })
    .setIssuer(ACCESS_ISSUER).setAudience(ACCESS_AUDIENCE)
    .setIssuedAt(now).setExpirationTime(now + 200).sign(accessKeys.privateKey)
  assert.equal((await receiver.send(body, { headers: { 'cf-access-jwt-assertion': wrongClient } })).status, 403)
  assert.equal((await receiver.send(body, {})).status, 401)

  // Caverna DPoP credentials are not accepted by the Access route.
  const cavernaToken = await serviceToken({ issuer: 'https://identidad.contedi.com', now })
  const cavernaProof = await dpopProof(cavernaToken, { iat: now })
  assert.equal((await receiver.send(body, {
    headers: { authorization: `DPoP ${cavernaToken}`, dpop: cavernaProof },
  })).status, 401)
})
