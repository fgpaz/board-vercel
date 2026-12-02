import assert from 'node:assert/strict'
import test from 'node:test'
import { ensureAccessGrants } from '../src/grants.mjs'
import { parseBoardInstallations, parseBoardPeople } from '../src/access.mjs'

const people = parseBoardPeople('gabriel=paz@example.com=admin,jaz=jaz@example.com')
const installations = parseBoardInstallations('gabriel@tesla=aaa111.access', people)
const issuer = 'https://babel.cloudflareaccess.com'

const fakeBoard = (initial = []) => {
  const state = initial.map((grant, index) => ({ id: `g${index + 1}`, ...grant }))
  return {
    state,
    grants: async () => state,
    createGrants: async (grants) => state.push(...grants.map((grant, index) => ({ id: `new${state.length + index + 1}`, ...grant }))),
    updateGrant: async (id, update) => { const grant = state.find((item) => item.id === id); grant.can = update.can },
    revokeGrant: async (id) => { const index = state.findIndex((item) => item.id === id); if (index >= 0) state.splice(index, 1) },
  }
}

test('parses people, admins, and installations with validation', () => {
  assert.deepEqual([...people.values()], [
    { name: 'gabriel', email: 'paz@example.com', admin: true },
    { name: 'jaz', email: 'jaz@example.com', admin: false },
  ])
  assert.deepEqual(installations.get('aaa111.access'), {
    name: 'gabriel@tesla', person: 'gabriel', machine: 'tesla', clientId: 'aaa111.access',
  })
  assert.throws(() => parseBoardPeople('gabriel=invalid-email'))
  assert.throws(() => parseBoardPeople('gabriel=a@example.com,jaz=a@example.com'))
  assert.throws(() => parseBoardInstallations('unknown@tesla=aaa111.access', people))
})

test('reconciles all-users and admin grants idempotently and removes old node grants', async () => {
  const board = fakeBoard([
    { principals: [{ kind: 'all-users' }], can: { '*': 'all' } },
    { principals: [{ kind: 'oidc', issuer, claims: { sub: 'access-service-token:aaa111.access' } }], can: { 'babel/': ['read', 'post', 'label'] } },
  ])

  assert.equal(await ensureAccessGrants(board, issuer, people, installations), 7)
  const config = { 'config/': ['read'] }
  assert.deepEqual(board.state, [
    { id: 'g1', principals: [{ kind: 'all-users' }], can: { '*': 'all', 'c/': [], ...config } },
    { id: 'new3', principals: [{ kind: 'oidc', issuer, claims: { sub: 'installation:*' } }], can: { '*': 'all', 'c/': [], ...config } },
    { id: 'new4', principals: [{ kind: 'all-projects', environments: ['production', 'preview', 'development'] }], can: { '*': ['read', 'post', 'react', 'label', 'sync'], ...config } },
    { id: 'new5', principals: [{ kind: 'all-apps' }], can: { '*': ['read', 'post', 'react', 'label'], ...config } },
    { id: 'new6', principals: [{ kind: 'user', userId: 'gabriel' }], can: { '*': 'all', 'c/': 'all' } },
    { id: 'new7', principals: [{ kind: 'oidc', issuer, claims: { sub: 'installation:gabriel:*' } }], can: { '*': 'all', 'c/': 'all' } },
  ])
  assert.equal(await ensureAccessGrants(board, issuer, people, installations), 0)
})

test('caps upstream starting grants on config/ whatever their stored key order', async () => {
  const board = fakeBoard([
    { principals: [{ environments: ['production', 'preview', 'development'], kind: 'all-projects' }], can: { '*': ['read', 'post', 'react', 'label', 'sync'] } },
    { principals: [{ kind: 'all-apps' }], can: { '*': ['read', 'post', 'react', 'label'] } },
  ])
  await ensureAccessGrants(board, issuer, people, installations)
  assert.deepEqual(board.state.slice(0, 2).map((grant) => grant.can['config/']), [['read'], ['read']])
  assert.equal(board.state.filter((grant) => grant.principals[0].kind === 'all-projects').length, 1)
})
