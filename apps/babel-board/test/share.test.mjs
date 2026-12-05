import assert from 'node:assert/strict'
import test from 'node:test'
import { compileAccess, explainGrants } from '@vercel/board/access'
import { parseBoardInstallations, parseBoardPeople } from '../src/access.mjs'
import { ensureAccessGrants } from '../src/grants.mjs'
import {
  ensureShareGrant,
  SHARE_V2_ROOT,
  shareCanonical,
  shareChannel,
  shareGrantInput,
  shareGrantPolicy,
  ShareError,
  sharePeople,
  shareRequester,
} from '../src/share.mjs'

const people = parseBoardPeople('gabriel=paz@example.com=admin,jaz=jaz@example.com,ana=ana@example.com,ana-maria=am@example.com,maria=maria@example.com')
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

test('a v2 channel is named under shared/v2/, never as a v1 shared/<people>/ path', () => {
  const channel = shareChannel(['jaz', 'gabriel'])
  assert.equal(channel, shareGrantInput(issuer, ['jaz', 'gabriel']).channel)
  assert.ok(channel.startsWith(SHARE_V2_ROOT))
  // One more path segment than any v1 name could produce: v1 was shared/<joined names>/, and a
  // name can't contain '/'.
  assert.equal(channel.slice(SHARE_V2_ROOT.length).includes('/'), false)
  // The path contract Board enforces on channels and patterns accepts it.
  assert.doesNotThrow(() => compileAccess({ [`${channel}/`]: ['read'] }))
})

test('valid names produce unambiguous destinations, and the same people-set is the same channel', () => {
  // `-` is legal in a person name: v1 could not tell these two sets apart.
  const joined = shareChannel(['ana-maria', 'jaz'])
  const split = shareChannel(['ana', 'maria', 'jaz'])
  assert.notEqual(joined, split)
  // Order, repeats and the canonical serialization don't change the destination.
  assert.equal(shareChannel(['jaz', 'ana-maria']), joined)
  assert.equal(shareChannel(['jaz', 'jaz', 'ana-maria']), joined)
  assert.equal(shareCanonical(['jaz', 'ana-maria']), shareCanonical(['ana-maria', 'jaz']))
  // Every channel is a legal path, whatever the names.
  for (const set of [['gabriel', 'jaz'], ['ana-maria', 'maria'], ['ana', 'maria', 'jaz']]) {
    assert.doesNotThrow(() => compileAccess({ [`${shareChannel(set)}/`]: ['read'] }))
  }
})

test('the share grant names each person and their installations on the v2 channel only', () => {
  const { channel, principals, can } = shareGrantInput(issuer, ['jaz', 'gabriel'])
  assert.equal(principals.length, 4)
  assert.deepEqual(principals, [
    { kind: 'user', userId: 'gabriel' },
    { kind: 'oidc', issuer, claims: { sub: 'installation:gabriel:*' } },
    { kind: 'user', userId: 'jaz' },
    { kind: 'oidc', issuer, claims: { sub: 'installation:jaz:*' } },
  ])
  assert.deepEqual(can, { [`${channel}/`]: ['read', 'post', 'react', 'label'] })
  // No v1 channel and no channel it already made is named by this grant.
  assert.equal(Object.keys(can).some((pattern) => pattern === 'shared/gabriel-jaz/'), false)
})

test('a share is made once, and one made again with the same people and pattern is the same grant', async () => {
  const board = fakeBoard()
  const first = await ensureShareGrant(board, issuer, ['gabriel', 'jaz'])
  assert.equal(first.created, true)
  assert.equal(first.channel, shareChannel(['gabriel', 'jaz']))
  assert.equal(board.state.length, 1)

  const again = await ensureShareGrant(board, issuer, ['jaz', 'gabriel', 'gabriel'])
  assert.equal(again.created, false)
  assert.equal(again.grant, first.grant)
  assert.equal(board.state.length, 1)
})

test('the grant a share made lets each of its people read, post, react and label, and nobody else', async () => {
  const board = fakeBoard()
  await ensureAccessGrants(board, issuer, people, installations)
  const { channel } = await ensureShareGrant(board, issuer, ['gabriel', 'jaz'])
  const as = (caller) => explainGrants({ caller, grants: board.state, member: caller.kind === 'user' }, channel)

  for (const caller of [gabriel, { kind: 'oidc', issuer, claims: { sub: 'installation:jaz:vps' } }, { kind: 'user', userId: 'jaz' }]) {
    assert.equal(as(caller).pattern, `${channel}/`)
    assert.deepEqual([...as(caller).permissions].sort(), ['label', 'post', 'react', 'read'])
  }
  // Someone the share doesn't name keeps nothing there, and the seeds never gave shared/ away.
  assert.deepEqual(explainGrants({ caller: { kind: 'user', userId: 'ana' }, grants: board.state, member: true }, channel).permissions, [])

  // Not even an administrator outside the set: the seed's `* = all` loses to `shared/ = none`.
  const other = await ensureShareGrant(board, issuer, ['jaz', 'ana'])
  const adminOut = (caller) => explainGrants({ caller, grants: board.state, member: true }, other.channel)
  assert.deepEqual(adminOut({ kind: 'user', userId: 'gabriel' }).permissions, [])
  assert.deepEqual(adminOut({ kind: 'oidc', issuer, claims: { sub: 'installation:gabriel:vps' } }).permissions, [])
  assert.deepEqual([...adminOut({ kind: 'user', userId: 'ana' }).permissions].sort(), ['label', 'post', 'react', 'read'])
})

const sharePolicy = shareGrantPolicy({ issuer })
const stored = (id, grant) => ({ id, ...grant })

test('the share policy refuses any shared/v2/ grant that is not exactly one share, before it commits', () => {
  // A legacy administrator shape that opens all of shared/ is wider than any share, whoever writes it.
  assert.throws(() => sharePolicy({ before: [], after: [stored('g1', { principals: [{ kind: 'user', userId: 'gabriel' }], can: { '*': 'all', 'c/': 'all', 'shared/': 'all' } })] }), (error) => {
    assert.equal(error.status, 409)
    assert.equal(error.code, 'channel_not_exclusive')
    // Generic: it never names a grant, a person or a channel.
    assert.doesNotMatch(error.message, /g1|gabriel|shared\/v2\/[0-9a-f]/)
    return true
  })
  const { channel, principals, can } = shareGrantInput(issuer, ['gabriel', 'jaz'])
  // Another people-set aimed at the channel, and the exact set with wider permissions, both refuse.
  assert.throws(() => sharePolicy({ before: [], after: [stored('g2', { principals: [{ kind: 'user', userId: 'ana' }], can })] }), (error) => error.code === 'channel_not_exclusive')
  assert.throws(() => sharePolicy({ before: [], after: [stored('g3', { principals, can: { [`${channel}/`]: ['read'] } })] }), (error) => error.code === 'channel_not_exclusive')
  // A subchannel rule is inside the reserved subspace too.
  assert.throws(() => sharePolicy({ before: [], after: [stored('g4', { principals, can: { [`${channel}/sub/`]: ['read', 'post', 'react', 'label'] } })] }), (error) => error.code === 'channel_not_exclusive')
  // The grant the share route makes is exactly the one the policy takes...
  assert.doesNotThrow(() => sharePolicy({ before: [], after: [stored('g5', { principals, can })] }))
  // ...unless something else already reaches its channel, as a legacy shape the seeds haven't reconciled.
  const legacy = stored('g6', { principals: [{ kind: 'user', userId: 'ana' }], can: { '*': 'all', 'shared/': 'all' } })
  assert.throws(() => sharePolicy({ before: [legacy], after: [legacy, stored('g7', { principals, can })] }), (error) => error.code === 'channel_not_exclusive')
})

test('the share policy allows seed denial, revocation, untouched grants and everything outside shared/v2/', () => {
  const { principals, can } = shareGrantInput(issuer, ['gabriel', 'jaz'])
  const share = stored('g1', { principals, can })
  // A seed denying the subspace grants nothing there.
  assert.doesNotThrow(() => sharePolicy({ before: [], after: [stored('g2', { principals: [{ kind: 'user', userId: 'gabriel' }], can: { '*': 'all', 'babel/': 'all', 'shared/': [] } })] }))
  // Revoking the share leaves no grant giving access there.
  assert.doesNotThrow(() => sharePolicy({ before: [share], after: [] }))
  // v1 and c/ are outside the subspace.
  assert.doesNotThrow(() => sharePolicy({ before: [], after: [stored('g3', { principals: [{ kind: 'user', userId: 'ana' }], can: { 'shared/gabriel-jaz/': ['read', 'post', 'react', 'label'], 'c/': 'all' } })] }))
  // Only the grant a write changes is judged: an untouched wider grant doesn't refuse an unrelated update.
  const untouched = stored('g4', { principals: [{ kind: 'user', userId: 'ana' }], can: { '*': 'all' } })
  const unrelated = stored('g5', { principals: [{ kind: 'user', userId: 'gabriel' }], can: { 'c/': ['read'] } })
  const unrelatedAfter = stored('g5', { principals: [{ kind: 'user', userId: 'gabriel' }], can: { 'c/': ['read', 'post'] } })
  assert.doesNotThrow(() => sharePolicy({ before: [share, untouched, unrelated], after: [share, untouched, unrelatedAfter] }))
})

test('v1 shared/ grants are neither reused nor widened: a v2 channel is a different channel', async () => {
  const v1 = { principals: [{ kind: 'user', userId: 'gabriel' }, { kind: 'user', userId: 'jaz' }], can: { 'shared/gabriel-jaz/': ['read', 'post', 'react', 'label'] } }
  const board = fakeBoard([v1])
  const { channel } = await ensureShareGrant(board, issuer, ['gabriel', 'jaz'])
  assert.notEqual(channel, 'shared/gabriel-jaz')
  assert.equal(board.state.length, 2)
  const as = (caller) => explainGrants({ caller, grants: board.state, member: true }, channel)
  assert.deepEqual([...as({ kind: 'user', userId: 'gabriel' }).permissions].sort(), ['label', 'post', 'react', 'read'])
  // The v1 grant stayed exactly as it was.
  assert.deepEqual(board.state[0].can, { 'shared/gabriel-jaz/': ['read', 'post', 'react', 'label'] })
})
