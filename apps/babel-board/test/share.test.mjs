import assert from 'node:assert/strict'
import test from 'node:test'
import { explainGrants } from '@vercel/board/access'
import { parseBoardInstallations, parseBoardPeople } from '../src/access.mjs'
import { ensureAccessGrants } from '../src/grants.mjs'
import { ensureShareGrant, shareGrantInput, ShareError, sharePeople, shareRequester } from '../src/share.mjs'

const people = parseBoardPeople('gabriel=paz@example.com=admin,jaz=jaz@example.com,ana=ana@example.com')
const installations = parseBoardInstallations('gabriel@tesla=aaa111.access', people)
const issuer = 'https://babel.cloudflareaccess.com'
const gabriel = { kind: 'oidc', issuer, claims: { sub: 'installation:gabriel:tesla' } }
const gabrielNode = { kind: 'workflow', handle: 'gabriel@tesla', facts: { claims: { sub: 'installation:gabriel:tesla', email: 'paz@example.com' } } }

const fakeBoard = (initial = []) => {
  const state = initial.map((grant, index) => ({ id: `g${index + 1}`, ...grant }))
  let created = 100
  return {
    state,
    grants: async () => state,
    createGrants: async (grants) => {
      const made = grants.map((grant) => ({ id: `new${created++}`, ...grant }))
      state.push(...made)
      return { grants: made }
    },
    updateGrant: async (id, update) => { const grant = state.find((item) => item.id === id); grant.can = update.can },
    revokeGrant: async (id) => { const index = state.findIndex((item) => item.id === id); if (index >= 0) state.splice(index, 1) },
  }
}

test('the caller is one of the configured people, by login or by any of their installations', () => {
  const login = { kind: 'person', handle: 'jaz', facts: { claims: { email: 'jaz@example.com' } } }
  assert.equal(shareRequester(login, people), 'jaz')
  assert.equal(shareRequester(gabrielNode, people), 'gabriel')
  assert.equal(shareRequester({ kind: 'workflow', handle: 'unknown@vps', facts: { claims: { email: 'x@example.com' } } }, people), null)
  assert.equal(shareRequester(null, people), null)
})

test('a share always names the caller, sorts and dedupes its people, and refuses an unknown one', () => {
  assert.deepEqual(sharePeople({ people: ['jaz', 'gabriel'] }, 'gabriel', people), ['gabriel', 'jaz'])
  assert.deepEqual(sharePeople({ people: ['jaz', 'jaz'] }, 'gabriel', people), ['gabriel', 'jaz'])
  assert.throws(() => sharePeople({ people: ['nobody'] }, 'gabriel', people), (error) => {
    assert.ok(error instanceof ShareError)
    assert.equal(error.status, 400)
    assert.equal(error.code, 'unknown_person')
    assert.match(error.message, /nobody/)
    return true
  })
  assert.throws(() => sharePeople([], 'gabriel', people), /shared|people/i)
  assert.throws(() => sharePeople({ people: [] }, 'gabriel', people), (error) => error.code === 'invalid_people')
})

test('the share grant names each person and their installations in shared/<people>/', () => {
  const { channel, principals, can } = shareGrantInput(issuer, ['jaz', 'gabriel'])
  assert.equal(channel, 'shared/gabriel-jaz')
  assert.deepEqual(principals, [
    { kind: 'user', userId: 'gabriel' },
    { kind: 'oidc', issuer, claims: { sub: 'installation:gabriel:*' } },
    { kind: 'user', userId: 'jaz' },
    { kind: 'oidc', issuer, claims: { sub: 'installation:jaz:*' } },
  ])
  assert.deepEqual(can, { 'shared/gabriel-jaz/': ['read', 'post', 'react', 'label'] })
})

test('a share is made once, and one made again with the same people and pattern is the same grant', async () => {
  const board = fakeBoard()
  const first = await ensureShareGrant(board, issuer, ['gabriel', 'jaz'])
  assert.equal(first.created, true)
  assert.equal(first.channel, 'shared/gabriel-jaz')
  assert.equal(board.state.length, 1)

  const again = await ensureShareGrant(board, issuer, ['jaz', 'gabriel', 'gabriel'])
  assert.equal(again.created, false)
  assert.equal(again.grant, first.grant)
  assert.equal(board.state.length, 1)
})

test('the grant a share made lets each of its people read, post, react and label, without an administrator', async () => {
  const board = fakeBoard()
  await ensureAccessGrants(board, issuer, people, installations)
  await ensureShareGrant(board, issuer, ['gabriel', 'jaz'])
  const as = (caller) => explainGrants({ caller, grants: board.state, member: caller.kind === 'user' }, 'shared/gabriel-jaz')

  for (const caller of [gabriel, { kind: 'oidc', issuer, claims: { sub: 'installation:jaz:vps' } }, { kind: 'user', userId: 'jaz' }]) {
    assert.equal(as(caller).pattern, 'shared/gabriel-jaz/')
    assert.deepEqual([...as(caller).permissions].sort(), ['label', 'post', 'react', 'read'])
  }
  // Someone the share doesn't name keeps nothing there, and the seeds never gave shared/ away.
  assert.deepEqual(explainGrants({ caller: { kind: 'user', userId: 'ana' }, grants: board.state, member: true }, 'shared/gabriel-jaz').permissions, [])
})
