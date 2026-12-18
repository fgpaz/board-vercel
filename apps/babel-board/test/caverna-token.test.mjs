import assert from 'node:assert/strict'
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
  const token = async ({ ttl = 299, aud = audience, scope = 'user', device = 'tesla' } = {}) => {
    const payload = { sub: 'u_1', jti: 'j_1', tenant: 'ten_x', client_id: 'caverna-executor', scope }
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

test('protected resource metadata names the Board API resource and issuer', () => {
  const doc = protectedResource({ origin: 'https://board.contedi.com', issuer })
  assert.equal(doc.resource, audience)
  assert.equal(doc.metadataPath, '/.well-known/oauth-protected-resource/api/board')
  assert.deepEqual(doc.metadata, {
    resource: audience,
    authorization_servers: [issuer],
    scopes_supported: ['user'],
    bearer_methods_supported: ['header'],
  })
  assert.equal(doc.challenge, `Bearer resource_metadata="https://board.contedi.com/.well-known/oauth-protected-resource/api/board", scope="user"`)
})
