import assert from 'node:assert/strict'
import test from 'node:test'
import { ensureAccessGrants } from '../src/grants.mjs'

test('bootstraps the coordinator-approved grants and is idempotent', async () => {
  const state = []
  const board = {
    grants: async () => state,
    createGrants: async (grants) => {
      state.push(...grants.map((grant) => ({ principals: grant.principals, can: grant.can })))
    },
  }

  assert.equal(await ensureAccessGrants(board, 'https://babel.cloudflareaccess.com'), 4)
  assert.deepEqual(state, [
    { principals: [{ kind: 'all-users' }], can: { '*': 'all' } },
    { principals: [{ kind: 'oidc', issuer: 'https://babel.cloudflareaccess.com', claims: { common_name: 'tesla' } }], can: { 'babel/': ['read', 'post', 'label'] } },
    { principals: [{ kind: 'oidc', issuer: 'https://babel.cloudflareaccess.com', claims: { common_name: 'yoga' } }], can: { 'babel/': ['read', 'post', 'label'] } },
    { principals: [{ kind: 'oidc', issuer: 'https://babel.cloudflareaccess.com', claims: { common_name: 'contabo' } }], can: { 'babel/': ['read', 'post', 'label'] } },
  ])
  assert.equal(await ensureAccessGrants(board, 'https://babel.cloudflareaccess.com'), 0)
})

test('does not rewrite an operator-managed matching principal', async () => {
  const state = [
    { principals: [{ kind: 'all-users' }], can: { '*': ['read'] } },
    { principals: [{ kind: 'oidc', issuer: 'https://babel.cloudflareaccess.com', claims: { common_name: ['tesla', 'yoga'] } }], can: { 'babel/': ['read'] } },
  ]
  let writes = 0
  const board = { grants: async () => state, createGrants: async () => { writes++ } }

  assert.equal(await ensureAccessGrants(board, 'https://babel.cloudflareaccess.com'), 1)
  assert.equal(writes, 1)
  assert.equal(state.length, 2)
})
