import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { createCavernaBearerVerifier } from '../src/caverna-token.mjs'
import { protectedResource } from '../src/protected-resource.mjs'

const issuer = 'https://identidad.contedi.com'
const audience = 'https://board.contedi.com/api/board'
const now = 1_800_000_000

async function fixture() {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
  const fetch = async (url, init) => {
    assert.equal(url, `${issuer}/jwks`)
    assert.equal(init.redirect, 'error')
    return Response.json({ keys: [jwk] })
  }
  const verifier = createCavernaBearerVerifier({
    issuer, jwksUri: `${issuer}/jwks`, audience, tenant: 'ten_x', clientId: 'caverna-executor',
    exactScope: 'user', fetch, clock: () => now * 1000,
  })
  const token = async ({ ttl = 299, aud = audience, scope = 'user', device = 'tesla', clientId = 'caverna-executor' } = {}) => {
    const payload = { sub: 'u_1', jti: 'j_1', tenant: 'ten_x', client_id: clientId, scope }
    if (device !== undefined) payload.device = device
    const jwt = new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' })
      .setIssuer(issuer).setAudience(aud).setIssuedAt(now).setExpirationTime(now + ttl)
    return `Bearer ${await jwt.sign(privateKey)}`
  }
  const headers = (value) => new Headers({ authorization: value })
  return { verifier, token, headers }
}

test('Caverna bearer accepts the 299 s boundary and rejects 300 s', async () => {
  const { headers, token, verifier } = await fixture()
  assert.equal((await verifier.check(headers(await token({ ttl: 299 })))).identity.tenant, 'ten_x')
  assert.deepEqual(await verifier.check(headers(await token({ ttl: 300 }))), { identity: null, code: 'lifetime' })
})

test('Caverna bearer requires the exact Board API audience and personal scope', async () => {
  const { headers, token, verifier } = await fixture()
  assert.deepEqual(await verifier.check(headers(await token({ aud: 'https://board.contedi.com' }))), { identity: null, code: 'audience' })
  assert.deepEqual(await verifier.check(headers(await token({ scope: 'board:write' }))), { identity: null, code: 'claims' })
})

test('protected resource metadata names the Board API resource, issuer and exact scopes', () => {
  const doc = protectedResource({ origin: 'https://board.contedi.com', issuer })
  assert.equal(doc.resource, audience)
  assert.equal(doc.metadataPath, '/.well-known/oauth-protected-resource/api/board')
  assert.deepEqual(doc.metadata, {
    resource: audience,
    authorization_servers: [issuer],
    scopes_supported: ['board:read', 'board:write'],
    bearer_methods_supported: ['header'],
  })
  assert.equal(doc.challenge, `Bearer resource_metadata="https://board.contedi.com/.well-known/oauth-protected-resource/api/board", scope="board:read"`)
  assert.equal(doc.challengeFor('board:write'), `Bearer resource_metadata="https://board.contedi.com/.well-known/oauth-protected-resource/api/board", scope="board:write"`)
  assert.throws(() => doc.challengeFor('user'), /unknown Board resource scope/)
})

test('Board scope profile keeps user valid for scope refusal and rejects unknown or malformed scopes', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
  const fetch = async () => Response.json({ keys: [jwk] })
  const verifier = createCavernaBearerVerifier({
    issuer, jwksUri: `${issuer}/jwks`, audience, tenant: 'ten_x', clientId: 'caverna-executor',
    exactScope: 'board', fetch, clock: () => now * 1000,
  })
  const headers = async (scope) => {
    const payload = { sub: 'u_1', jti: 'j_b', tenant: 'ten_x', client_id: 'caverna-executor', scope, device: 'node' }
    const jwt = await new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', kid: 'k1' })
      .setIssuer(issuer).setAudience(audience).setIssuedAt(now).setExpirationTime(now + 200)
      .sign(privateKey)
    return new Headers({ authorization: `Bearer ${await jwt}` })
  }
  for (const scope of ['user', 'board:read', 'board:write', 'board:read board:write', 'offline_access board:read']) {
    assert.equal((await verifier.check(await headers(scope))).identity.scope, scope)
  }
  for (const scope of ['', 'board:read board:read', 'board:admin', 'board:read  board:write']) {
    assert.deepEqual(await verifier.check(await headers(scope)), { identity: null, code: 'claims' })
  }
})

test('Caverna bearer refuses mi-mcp-dispositivo app-scoped tokens on the person client profile', async () => {
  const { headers, token, verifier } = await fixture()
  const appScoped = await token({ clientId: 'mi-mcp-dispositivo', scope: 'board:read board:write offline_access', device: 'node_1' })
  assert.deepEqual(await verifier.check(headers(appScoped)), { identity: null, code: 'client_id' })
  const userScoped = await token({ clientId: 'mi-mcp-dispositivo', scope: 'user' })
  assert.deepEqual(await verifier.check(headers(userScoped)), { identity: null, code: 'client_id' })
})

test('compose keeps caverna-executor as the only default Caverna client and unifies Board audience', () => {
  const compose = readFileSync(new URL('../compose.yaml', import.meta.url), 'utf8')
  assert.match(compose, /^\s+BOARD_CAVERNA_API_CLIENT_ID:\s*caverna-executor\s*$/m)
  assert.match(compose, /^\s+BOARD_CAVERNA_API_AUDIENCE:\s*https:\/\/board\.contedi\.com\/api\/board\s*$/m)
  assert.doesNotMatch(compose, /mi-mcp-dispositivo/)
})
