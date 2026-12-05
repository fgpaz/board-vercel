import assert from 'node:assert/strict'
import test from 'node:test'
import { explainGrants } from '@vercel/board/access'
import { ensureAccessGrants } from '../src/grants.mjs'
import { parseBoardInstallations, parseBoardPeople } from '../src/access.mjs'

const people = parseBoardPeople('gabriel=paz@example.com=admin,jaz=jaz@example.com')
const installations = parseBoardInstallations('gabriel@tesla=aaa111.access', people)
const issuer = 'https://babel.cloudflareaccess.com'

const fakeBoard = (initial = []) => {
  const state = initial.map((grant, index) => ({ id: `g${index + 1}`, ...grant }))
  let created = 100
  return {
    state,
    grants: async () => state,
    createGrants: async (grants) => state.push(...grants.map((grant) => ({ id: `new${created++}`, ...grant }))),
    updateGrant: async (id, update) => { const grant = state.find((item) => item.id === id); grant.can = update.can },
    revokeGrant: async (id) => { const index = state.findIndex((item) => item.id === id); if (index >= 0) state.splice(index, 1) },
  }
}

/** The tenant as it was on 02/12/2026 before v3, as `GET /grants` showed it. */
const v2 = () => [
  { principals: [{ kind: 'all-users' }], can: { '*': 'all', 'c/': [], 'config/': ['read'] } },
  { principals: [{ environments: ['production', 'preview', 'development'], kind: 'all-projects' }], can: { '*': ['read', 'post', 'react', 'label', 'sync'], 'config/': ['read'] } },
  { principals: [{ kind: 'all-apps' }], can: { '*': ['read', 'post', 'react', 'label'], 'config/': ['read'] } },
  { principals: [{ email: null, kind: 'user', userId: 'gabriel' }], can: { '*': 'all', 'c/': 'all' } },
  {
    principals: [
      { email: null, kind: 'user', userId: 'gabriel' },
      { email: null, kind: 'user', userId: 'jaz' },
      { claims: { sub: 'installation:gabriel:*' }, issuer, kind: 'oidc' },
      { claims: { sub: 'installation:jaz:*' }, issuer, kind: 'oidc' },
    ],
    can: { 'c/gabriel-jaz/': ['read', 'post', 'react', 'label'] },
  },
  {
    principals: [
      { email: null, kind: 'user', userId: 'gabriel' },
      { claims: { sub: 'installation:gabriel:*' }, issuer, kind: 'oidc' },
    ],
    can: { 'c/gabriel-jaz/': 'all' },
  },
  { principals: [{ claims: { sub: 'installation:*' }, issuer, kind: 'oidc' }], can: { '*': 'all', 'c/': [], 'config/': ['read'] } },
  { principals: [{ claims: { sub: 'installation:gabriel:*' }, issuer, kind: 'oidc' }], can: { '*': 'all', 'c/': 'all' } },
]

const base = { '*': [], 'babel/': 'all', 'c/': [], 'config': ['read'], 'config/': [], 'bots/': [], 'shared/': [], 'project/': [] }
const upstream = (permissions) => ({
  '*': permissions, 'babel/': permissions, 'c/': permissions, 'config': ['read'], 'config/': [], 'bots/': [], 'shared/': [], 'project/': [],
})
const adminCan = {
  ...base, '*': 'all', 'babel/': 'all', 'c/': 'all', 'config': 'all', 'bots/gabriel/': 'all', 'config/gabriel/': 'all',
}
/** The shape the seed had while `shared/` was manageable (6be156f4): the reconciler updates it in place. */
const adminShared = { ...adminCan, 'shared/': 'all' }
const personal = { 'bots/jaz/': 'all', 'config/jaz/': 'all' }
const UP = ['read', 'post', 'react', 'label', 'sync']
const AP = ['read', 'post', 'react', 'label']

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

test('migrates the pre-v3 seeds in place and adds one grant per principal, idempotently', async () => {
  const board = fakeBoard([
    ...v2(),
    // A grant seeded twice by an earlier startup, and the old service-token grant.
    { principals: [{ kind: 'all-users' }], can: { '*': 'all', 'c/': [], 'config/': ['read'] } },
    { principals: [{ kind: 'oidc', issuer, claims: { sub: 'access-service-token:aaa111.access' } }], can: { 'babel/': ['read', 'post', 'label'] } },
  ])

  // Six seeds updated in place, two created for the non-administrator, the repeated seed and the
  // old service-token grant revoked.
  assert.equal(await ensureAccessGrants(board, issuer, people, installations), 10)
  assert.deepEqual(board.state.map(({ id, ...grant }) => grant), [
    { principals: [{ kind: 'all-users' }], can: base },
    { principals: [{ environments: ['production', 'preview', 'development'], kind: 'all-projects' }], can: upstream(UP) },
    { principals: [{ kind: 'all-apps' }], can: upstream(AP) },
    { principals: [{ email: null, kind: 'user', userId: 'gabriel' }], can: adminCan },
    { principals: v2()[4].principals, can: { 'c/gabriel-jaz/': ['read', 'post', 'react', 'label'] } },
    { principals: v2()[5].principals, can: { 'c/gabriel-jaz/': 'all' } },
    { principals: [{ claims: { sub: 'installation:*' }, issuer, kind: 'oidc' }], can: base },
    { principals: [{ claims: { sub: 'installation:gabriel:*' }, issuer, kind: 'oidc' }], can: adminCan },
    { principals: [{ kind: 'user', userId: 'jaz' }], can: personal },
    { principals: [{ kind: 'oidc', issuer, claims: { sub: 'installation:jaz:*' } }], can: personal },
  ])
  assert.equal(await ensureAccessGrants(board, issuer, people, installations), 0)
})

test('a fresh board reconciles upstream starting grants into the seeds, closing shared/ instead of duplicating them', async () => {
  // Board begins with g1 `all-users` `* = all`, g2 `all-projects`, g3 `all-apps`: the seeds own them.
  const board = fakeBoard([
    { principals: [{ kind: 'all-users' }], can: { '*': 'all' } },
    { principals: [{ environments: ['production', 'preview', 'development'], kind: 'all-projects' }], can: { '*': ['read', 'post', 'react', 'label', 'sync'] } },
    { principals: [{ kind: 'all-apps' }], can: { '*': ['read', 'post', 'react', 'label'] } },
  ])
  await ensureAccessGrants(board, issuer, people, installations)
  assert.deepEqual(board.state.slice(0, 3).map((grant) => grant.can), [base, upstream(UP), upstream(AP)])
  assert.equal(board.state.filter((grant) => grant.principals.length === 1 && grant.principals[0].kind === 'all-users').length, 1)
  // Nothing the board starts with reaches the reserved share subspace.
  for (const grant of board.state) assert.deepEqual(explainGrants({ caller: { kind: 'user', userId: 'gabriel' }, grants: [grant], member: true }, 'shared/v2/' + '0'.repeat(32)).permissions, [])
})

test('caps upstream starting grants on the v3 families whatever their stored key order', async () => {
  const board = fakeBoard([
    { principals: [{ environments: ['production', 'preview', 'development'], kind: 'all-projects' }], can: { 'config/': ['read'], '*': ['read', 'post', 'react', 'label', 'sync'] } },
    { principals: [{ kind: 'all-apps' }], can: { '*': ['read', 'post', 'react', 'label'], 'config/': ['read'] } },
  ])
  await ensureAccessGrants(board, issuer, people, installations)
  assert.deepEqual(board.state.slice(0, 2).map((grant) => grant.can), [upstream(UP), upstream(AP)])
  assert.equal(board.state.filter((grant) => grant.principals[0].kind === 'all-projects').length, 1)
})

/** What a caller may do, as the board decides it over the reconciled grants. */
const explanation = (grants, caller, channel) => explainGrants({ caller, grants, member: caller.kind === 'user' }, channel)
const gabriel = { kind: 'oidc', issuer, claims: { sub: 'installation:gabriel:tesla' } }
const jaz = { kind: 'oidc', issuer, claims: { sub: 'installation:jaz:tesla' } }
const person = (userId) => ({ kind: 'user', userId })

test('administrators write config while everyone reads it, and each keeps its own bot channel', async () => {
  const board = fakeBoard(v2())
  await ensureAccessGrants(board, issuer, people, installations)
  const as = (caller, channel) => explanation(board.state, caller, channel)

  assert.equal(as(gabriel, 'config').pattern, 'config')
  assert.deepEqual(as(gabriel, 'config').permissions, ['read', 'post', 'react', 'label', 'sync', 'manage'])
  assert.equal(as(person('gabriel'), 'config').pattern, 'config')
  assert.deepEqual(as(person('gabriel'), 'config').permissions.length, 6)

  assert.equal(as(gabriel, 'bots/gabriel').pattern, 'bots/gabriel/')
  assert.ok(as(gabriel, 'bots/gabriel').permissions.includes('post'))
  assert.equal(as(person('gabriel'), 'bots/gabriel').pattern, 'bots/gabriel/')

  assert.equal(as(gabriel, 'config/gabriel').pattern, 'config/gabriel/')
  assert.ok(as(gabriel, 'config/gabriel').permissions.includes('post'))

  assert.equal(as(gabriel, 'babel').pattern, 'babel/')
  assert.ok(as(gabriel, 'babel').permissions.includes('post'))
  assert.equal(as(gabriel, 'c/gabriel-jaz').pattern, 'c/gabriel-jaz/')
  assert.ok(as(gabriel, 'c/gabriel-jaz').permissions.includes('post'))
})

test('a person who is not an administrator sees only their own bots/, their config, and the history', async () => {
  const board = fakeBoard(v2())
  await ensureAccessGrants(board, issuer, people, installations)
  const as = (caller, channel) => explanation(board.state, caller, channel)

  for (const caller of [person('jaz'), jaz]) {
    assert.equal(as(caller, 'bots/jaz').pattern, 'bots/jaz/')
    assert.ok(as(caller, 'bots/jaz').permissions.includes('post'))
    assert.equal(as(caller, 'config/jaz').pattern, 'config/jaz/')
    assert.ok(as(caller, 'config/jaz').permissions.includes('post'))

    assert.deepEqual(as(caller, 'bots/gabriel').permissions, [])
    assert.deepEqual(as(caller, 'config/gabriel').permissions, [])
    assert.equal(as(caller, 'config').pattern, 'config')
    assert.deepEqual(as(caller, 'config').permissions, ['read'])
    assert.equal(as(caller, 'babel').pattern, 'babel/')
    assert.ok(as(caller, 'babel').permissions.includes('post'))
    assert.equal(as(caller, 'c/gabriel-jaz').pattern, 'c/gabriel-jaz/')
    assert.ok(as(caller, 'c/gabriel-jaz').permissions.includes('post'))
  }

  // Nothing is open by default any more: a channel the design doesn't name gives a non-administrator nothing.
  assert.deepEqual(as(jaz, 'shared/gabriel-jaz').permissions, [])
  assert.deepEqual(as(jaz, 'project/caverna').permissions, [])
  assert.deepEqual(as(jaz, 'anything-else').permissions, [])
})

test('an administrator seed from 6be156f4 updates in place, with shared/ closed again', async () => {
  const board = fakeBoard([
    { principals: [{ email: null, kind: 'user', userId: 'gabriel' }], can: adminShared },
    { principals: [{ claims: { sub: 'installation:gabriel:*' }, issuer, kind: 'oidc' }], can: adminShared },
  ])
  await ensureAccessGrants(board, issuer, people, installations)
  const admins = board.state.filter((grant) => grant.can['*'] === 'all' && Object.keys(grant.can).includes('bots/gabriel/'))
  assert.equal(admins.length, 2)
  for (const grant of admins) assert.deepEqual(grant.can, adminCan)
  assert.deepEqual(explanation(board.state, gabriel, 'shared/gabriel-jaz').permissions, [])
})

test('the reconciler never touches a grant a share made', async () => {
  const can = { 'shared/gabriel-jaz/': ['read', 'post', 'react', 'label'] }
  const principals = [
    { email: null, kind: 'user', userId: 'gabriel' },
    { email: null, kind: 'user', userId: 'jaz' },
    { claims: { sub: 'installation:gabriel:*' }, issuer, kind: 'oidc' },
    { claims: { sub: 'installation:jaz:*' }, issuer, kind: 'oidc' },
  ]
  const board = fakeBoard([{ principals, can }])
  assert.equal(await ensureAccessGrants(board, issuer, people, installations), 8)
  const shares = board.state.filter((grant) => Object.hasOwn(grant.can, 'shared/gabriel-jaz/'))
  assert.equal(shares.length, 1)
  assert.deepEqual(shares[0].can, can)
  assert.deepEqual(shares[0].principals, principals)
})
