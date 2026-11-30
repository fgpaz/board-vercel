import assert from 'node:assert/strict'
import test from 'node:test'
import { ensureAccessGrants } from '../src/grants.mjs'
import { parseAccessNodes } from '../src/access.mjs'

const nodes = parseAccessNodes('tesla=aaa111.access,yoga=bbb222.access')

test('bootstraps the coordinator-approved grants and is idempotent', async () => {
  const state = []
  const board = {
    grants: async () => state,
    createGrants: async (grants) => {
      state.push(...grants.map((grant) => ({ principals: grant.principals, can: grant.can })))
    },
  }

  assert.equal(await ensureAccessGrants(board, 'https://babel.cloudflareaccess.com', nodes), 3)
  assert.deepEqual(state, [
    { principals: [{ kind: 'all-users' }], can: { '*': 'all' } },
    { principals: [{ kind: 'oidc', issuer: 'https://babel.cloudflareaccess.com', claims: { sub: 'access-service-token:aaa111.access' } }], can: { 'babel/': ['read', 'post', 'label'] } },
    { principals: [{ kind: 'oidc', issuer: 'https://babel.cloudflareaccess.com', claims: { sub: 'access-service-token:bbb222.access' } }], can: { 'babel/': ['read', 'post', 'label'] } },
  ])
  assert.equal(await ensureAccessGrants(board, 'https://babel.cloudflareaccess.com', nodes), 0)
})

test('does not rewrite an operator-managed matching principal', async () => {
  const state = [
    { principals: [{ kind: 'all-users' }], can: { '*': ['read'] } },
    { principals: [{ kind: 'oidc', issuer: 'https://babel.cloudflareaccess.com', claims: { sub: ['access-service-token:aaa111.access', 'access-service-token:bbb222.access'] } }], can: { 'babel/': ['read'] } },
  ]
  let writes = 0
  const board = { grants: async () => state, createGrants: async () => { writes++ } }

  assert.equal(await ensureAccessGrants(board, 'https://babel.cloudflareaccess.com', nodes), 0)
  assert.equal(writes, 0)
  assert.equal(state.length, 2)
})

test('a node is known only by its client_id', () => {
  assert.equal(nodes.get('aaa111.access'), 'tesla')
  assert.equal(nodes.get('tesla'), undefined)
  assert.throws(() => parseAccessNodes('tesla'))
  assert.throws(() => parseAccessNodes('tesla=a.access,tesla=b.access'))
})
