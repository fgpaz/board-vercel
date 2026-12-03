// Isolated synthetic HTTP exercise; run inside an unshared network namespace.
import assert from 'node:assert/strict'
import http from 'node:http'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { cloudflareAccess } from '../src/access.mjs'

const issuer = 'https://fixture.cloudflareaccess.com'
const { privateKey, publicKey } = await generateKeyPair('RS256')
const jwk = { ...await exportJWK(publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' }
globalThis.fetch = async (url) => {
  assert.equal(String(url), `${issuer}/cdn-cgi/access/certs`)
  return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'content-type': 'application/json' } })
}
const people = new Map([['ana', { name: 'ana', email: 'ana@example.test' }]])
const installations = new Map([['node-id', { name: 'ana@node', person: 'ana', machine: 'node', clientId: 'node-id' }]])
const config = { teamDomain: issuer, audience: 'board-aud', people, installations }
const access = cloudflareAccess({ ...config, trialGate: { audience: 'gate-aud', commonName: 'gate-id' } })
const noGate = cloudflareAccess(config)
const collision = cloudflareAccess({ ...config, trialGate: { audience: 'gate-aud', commonName: 'node-id' } })
const token = async (claims, key = privateKey) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).setIssuedAt().setExpirationTime('5m').sign(key)
const server = http.createServer(async (req, res) => {
  try {
    const headers = new Headers(req.headers)
    const identity = await access({ headers })
    const gate = await access.checkTrialGate(headers)
    const absent = await noGate.checkTrialGate(headers)
    const collided = await collision.checkTrialGate(headers)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ identity, gate, absent, collided }))
  } catch (error) { res.statusCode = 500; res.end(String(error)) }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}`
// Save an HTTP client before replacing fetch: the JWKS stub never accesses the network.
const request = (headers) => new Promise((resolve, reject) => {
  http.get(url, { headers }, (res) => { let text = ''; res.on('data', (v) => { text += v }); res.on('end', () => { try { assert.equal(res.statusCode, 200, text); resolve(JSON.parse(text)) } catch (e) { reject(e) } }) }).on('error', reject)
})
try {
  const legacy = await token({ iss: issuer, aud: 'board-aud', common_name: 'node-id' })
  const gate = await token({ iss: issuer, aud: 'gate-aud', common_name: 'gate-id' })
  const run = (jwt) => request({ 'cf-access-jwt-assertion': jwt })
  const bound = await run(legacy)
  assert.equal(bound.identity.kind, 'workflow'); assert.equal(bound.identity.handle, 'ana@node'); assert.equal(bound.gate, null)
  const admitted = await run(gate)
  assert.equal(admitted.identity, null); assert.equal(admitted.gate.audience, 'gate-aud'); assert.ok(admitted.gate.expiresAt); assert.deepEqual(Object.keys(admitted.gate).sort(), ['audience', 'expiresAt']); assert.equal(admitted.absent, null); assert.equal(admitted.collided, null)
  const other = await generateKeyPair('RS256')
  for (const bad of [await token({ iss: issuer, aud: 'gate-aud', common_name: 'gate-id' }, other.privateKey), await token({ iss: 'https://wrong.cloudflareaccess.com', aud: 'gate-aud', common_name: 'gate-id' }), await token({ iss: issuer, aud: 'bad', common_name: 'gate-id' }), await token({ iss: issuer, aud: ['gate-aud', 'other'], common_name: 'gate-id' }), await token({ iss: issuer, aud: 'gate-aud', common_name: 'other' })]) assert.equal((await run(bad)).gate, null)
  assert.equal((await request({ cookie: `CF_Authorization=${gate}` })).gate, null)
  console.log('synthetic HTTP: legacy identity, trial isolation and negative cases passed')
} finally { await new Promise((resolve) => server.close(resolve)) }
