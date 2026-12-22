import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { cavernaApiAuth } from '../src/caverna-auth.mjs'

const issuer = 'https://identidad.contedi.com'
const audience = 'https://board.contedi.com/api/board'
const target = 'https://board.contedi.com/api/board/tasks'
const requestUrl = `${target}?limit=5`
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { board } from '@vercel/board/local-server'
import { local } from '@vercel/board/backend-local'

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

function fixture({ nowMs = now * 1000, env = {}, current = () => true, access = async () => fallback, allowDevice = true } = {}) {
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
    allowDevice,
  })
  return { auth }
}

async function accessToken({ cnf, sub = 'u_1', jti = 'j_1', clientId = 'caverna-executor', scope = 'user', device = 'tesla' } = {}) {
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

const deviceRow = {
  subject: 'u_1', device: 'node_1', jkt: esJkt, installation: 'alice@node',
  routeRef: 'executor-board-reader-v1', destination: audience, channel: 'bots/gabriel',
}

test('bound device is a dedicated read-only workflow reader, never installation or person', async () => {
  const row = { ...deviceRow }
  let fresh = true
  const configured = (options) => fixture({ current: () => fresh, env: { BOARD_CAVERNA_DEVICE_BINDINGS: JSON.stringify([row]) }, ...options }).auth
  const auth = configured()
  const claims = { cnf: { jkt: esJkt }, clientId: 'mi-mcp-dispositivo', scope: 'board:read offline_access', device: 'node_1' }
  const token = await accessToken(claims)
  const call = async (credential, path, { method = 'GET', extra = {} } = {}) => {
    const htu = audience + path
    const proof = await dpopProof(credential, { htm: method, htu })
    const req = request(credential, proof, { method, url: htu })
    for (const [key, value] of Object.entries(extra)) req.headers.set(key, value)
    return auth(req)
  }
  const identity = await call(token, '/me')
  assert.equal(identity?.kind, 'workflow')
  assert.equal(identity.handle, row.routeRef)
  assert.equal(identity.id, `oidc:${new URL(issuer).host.toLowerCase()}:service-reader:${row.routeRef}`)
  assert.equal(identity.facts.claims.sub, `service-reader:${row.routeRef}`)
  assert.doesNotMatch(identity.id, /installation:/)
  assert.deepEqual(identity.facts.deviceReader, { routeRef: row.routeRef, destination: row.destination, channel: row.channel })

  assert.equal(await call(token, '/events?channel=secret'), null)
  assert.equal(await call(token, '/channels', { extra: { 'x-board-profile': 'executor-board-reader' } }), null)
  assert.equal(await call(token, '/me', { method: 'POST' }), null)
  assert.equal(await call(token, '/messages', { method: 'POST' }), null)
  assert.equal(await auth(request(token, null)), null)
  assert.equal(await auth(request(token, null, { scheme: 'Bearer' })), null)
  for (const override of [{ device: 'unknown' }, { sub: 'unknown' }, { scope: 'user' }, { scope: 'board:read board:write' }]) {
    const other = await accessToken({ ...claims, ...override })
    assert.equal(await call(other, '/me'), null)
  }
  // Public ingress never admits the device client, even with a valid binding.
  assert.equal(await configured({ allowDevice: false })(request(token, await dpopProof(token, { htm: 'GET', htu: audience + '/me' }), { method: 'GET', url: audience + '/me' })), null)
  for (const override of [{ jkt: edJkt }, { subject: 'other' }]) {
    assert.equal(await configured({ env: { BOARD_CAVERNA_DEVICE_BINDINGS: JSON.stringify([{ ...row, ...override }]) } })(request(token, await dpopProof(token, { htm: 'GET', htu: audience + '/me' }), { method: 'GET', url: audience + '/me' })), null)
  }
  fresh = false
  assert.equal(await call(token, '/me'), null)
})

test('device binding requires exact routeRef, destination, channel and unique reader association', () => {
  const configured = rows => fixture({ env: { BOARD_CAVERNA_DEVICE_BINDINGS: JSON.stringify(rows) } })
  for (const bad of [
    { ...deviceRow, destination: 'https://other.example/api/board' },
    { ...deviceRow, channel: 'bots/gabriel/' },
    { ...deviceRow, channel: '*' },
    { ...deviceRow, routeRef: '' },
    { ...deviceRow, extra: true },
    { subject: 'u_1', device: 'node_1', jkt: esJkt, installation: 'alice@node' },
  ]) assert.throws(() => configured([bad]), /invalid or ambiguous/)
  assert.throws(() => configured([deviceRow, { ...deviceRow, device: 'node_2', jkt: edJkt }]), /ambiguous/)
  assert.throws(() => configured([deviceRow, { ...deviceRow, installation: 'missing' }]), /invalid/)
})

test('configuring mi-mcp-dispositivo as the person client refuses startup', () => {
  assert.throws(
    () => fixture({ env: { BOARD_CAVERNA_API_CLIENT_ID: 'mi-mcp-dispositivo' } }),
    /BOARD_CAVERNA_API_CLIENT_ID must name the person client, not mi-mcp-dispositivo/,
  )
})
