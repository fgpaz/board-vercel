// Node 22 --experimental-transform-types. No listener, network, installed identity or live grants.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'experimental-a2/server'
import { boardContract, accessContract, ACCESS_SESSION } from '../src/contract/contract.ts'
import { board, markVerified } from '../src/server/index.local.ts'
import { a2 } from '../src/server/a2.ts'
import { local } from '../src/server/local.ts'
import { originalCut } from '../src/server/purpose-decision.ts'
import { sqlite } from '../src/store/sqlite.ts'
import { resolveActor } from '../src/server/actors.ts'
import { compileAccess } from '../src/server/access.ts'
import { createReads, tablesConsumer } from '../src/server/reads.ts'
import { authorizePost, writePost } from '../src/server/writes.ts'
import { createTasks } from '../src/server/tasks.ts'
import { bindIsolatedReview } from '../src/server/review-capability.ts'

const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const origin = 'https://replica.invalid', channel = 'test/private', issuer = 'https://issuer.invalid'
const untilMs = Date.now() + 600_000
const who = sub => markVerified({ id: `oidc:issuer.invalid:${sub}`, kind: 'workflow', handle: sub,
  expiresAt: new Date(untilMs), facts: { issuer: 'oidc', iss: issuer, claims: { sub } } })
const user = who('owner'), service = who('service'), owner = user.id
const can = { [channel]: ['read', 'post', 'label', 'manage'] }
const grant = (sub, can) => ({ principals: [{ kind: 'oidc', issuer, claims: { sub } }], can })
const actor = profile => ({ ...resolveActor(user, { profile, avatar: null, scope: null }), principal: { ...user, access: compileAccess(can) } })
const a = actor('first'), b = actor('next'), producer = actor('producer')
const dir = await mkdtemp(join(tmpdir(), 'purpose-'))
const path = join(dir, 'isolated.db')
const previous = globalThis.fetch
globalThis.fetch = () => { throw Error('network disabled') }
let store, db, allowed = 0, held = 0
try {
  store = sqlite({ path })
  db = new DatabaseSync(path, { readOnly: true })
  const index = db.prepare('select coalesce(max(idx),0) as n from a2_events where session_id=?')
  const head = () => index.get('board\x1fboard').n
  const accessHead = () => index.get('board-access\x1faccess').n
  const lease = { untilMs, revoked: false, revision: 'service-1' }
  let generation, version = 1, valid = true, paused = false, verified = service
  let grants = [], opening, onPolicy, reads = 0
  const source = { isolated: true, origin, log: 'isolated',
    service: async () => ({ ...lease, principal: verified, grantId: 'g5', generation }),
    policy: async () => {
      if (onPolicy && ++reads === 2) await onPolicy()
      return { grants, version: String(version), paused }
    },
    openVerified: async () => opening,
    current: fence => valid && fence.version === String(version) && fence.through === head() &&
      fence.serviceRevision === lease.revision && fence.identityUntilMs === verified.expiresAt?.getTime() &&
      fence.serviceUntilMs === lease.untilMs && fence.aclGeneration === `g5.r${accessHead()}` &&
      fence.permitRevision === grants[0]?.revision && fence.permitUntilMs === grants[0]?.untilMs &&
      (fence.openingThrough === null || (fence.openingThrough === opening.through && fence.openingUntilMs === opening.untilMs)),
  }
  const off = local({ memory: true })
  assert.equal(off.trust.decidePurpose, undefined)
  assert.deepEqual(off.routes, [])
  const cold = local({ memory: true, privatePurpose: source })
  assert.deepEqual(await cold.trust.decidePurpose({}), { allow: false })
  const backend = a2({ store, privatePurpose: source })
  const app = board({ url: origin, backend, authenticate: () => user })
  const decide = backend.trust.decidePurpose
  assert.deepEqual(backend.routes, [])
  const serviceGrant = grant('service', { [channel]: ['read'] })
  await app.createGrants([grant('owner', can), serviceGrant])
  generation = (await backend.trust.grantGeneration('g5')).generation
  const api = async (path, body) => {
    const response = await app.fetch(new Request(origin + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}))
    assert.equal(response.status < 300, true, path)
    return response.json()
  }
  const root = (await api('/tasks', { channel, text: 'fixture', for: a.actor.id })).task
  const front = root.id, id = Number(front)
  const { cursor: transition, stamp } = root.task.readyTransition
  const ready = { origin, channel, front, purpose: 'ready', transition, stamp }
  const projection = tablesConsumer(store.tables)
  const session = createServer({ contract: boardContract, store: store.log, consumers: [projection] }).session('board')
  const ctx = { session, reads: createReads(store.tables, session, projection) }
  const tasks = createTasks({ store: store.log })
  tasks.bind({ writes: ctx })
  const binding = bindIsolatedReview({ isolated: true, origin, log: source.log, session,
    authorize: async (identity, target, action) => target === channel && [a, b, producer].includes(identity) &&
      identity.principal.access.can(action === 'write' ? 'post' : 'read', target) })
  const witness = { owner, actor: a.actor.id, assignmentStamp: transition }
  function permit(selector, who = witness) {
    return { ...who, principal: service.id, revision: `purpose-${++version}`, purpose: selector.purpose, selector,
      allowed: true, revoked: false, readOnly: selector.purpose === 'probe', untilMs }
  }
  async function expect(selector, yes, title) {
    const before = head()
    const result = await decide(selector)
    if (!yes) { assert.deepEqual(result, { allow: false }, title); held++ }
    else {
      const { actor, owner, assignmentStamp, revision, readOnly } = grants[0]
      const rev = selector.purpose === 'admit' ? result.revision : revision
      if (selector.purpose === 'admit') assert(originalCut(rev) > 0, title)
      assert.deepEqual(result, { allow: true, actor, owner, assignmentStamp, revision: rev, selector, readOnly, untilMs }, title)
      allowed++
    }
    assert.equal(head(), before, `no Board write: ${title}`)
    return result
  }
  await expect(ready, false, 'an ACL alone is not a permit')
  const wake = permit(ready, { ...witness, assignmentStamp: stamp })
  grants = [wake]
  await expect(ready, true, 'ready before claim')
  await expect({ ...ready, stamp: hash(['wrong']) }, false, 'wrong ready stamp')
  await tasks.block(a, id, { kind: 'needs_input', reason: 'fixture' })
  await expect(ready, false, 'blocked is not ready')
  const post = async (identity, re, review) => writePost(ctx, { identity, re, text: 'fixture',
    proofs: await authorizePost(ctx, identity.principal.access, { re }), review: { binding, front: id, ...review } })
  async function pair() {
    const ask = (await post(a, id, { kind: 'open', producer: producer.actor.id })).id
    const reply = (await post(producer, Number(ask), { kind: 'reply', ask: Number(ask), askRevision: Number(ask) })).id
    const ref = 'task-review-' + hash([origin, channel, front, ask, reply])
    return { origin, channel, front, ask, reply, purpose: 'admit', ref, generation: hash([ref, Number(ask), Number(reply)]) }
  }
  const first = await pair(), second = await pair()
  const admit = permit(first)
  grants = [admit]
  const admission = await expect(first, true, 'exact reply on blocked needs_input')
  await expect(second, false, 'same destination, different reply')
  grants = [permit(second)]
  await expect(second, true, 'second independent pair')
  const crossed = { ...first, reply: second.reply }
  crossed.ref = 'task-review-' + hash([origin, channel, front, crossed.ask, crossed.reply])
  crossed.generation = hash([crossed.ref, Number(crossed.ask), Number(crossed.reply)])
  grants = [permit(crossed)]
  await expect(crossed, false, 'valid digest, wrong native replyTo')
  assert.equal(originalCut(admission.revision), head())
  assert.notEqual(originalCut(admission.revision), Number(first.reply))
  const probe = { ...first, purpose: 'probe', attempt: hash(['one']), assignmentRevision: admission.revision, commitment: 'opaque-1' }
  opening = { ...witness, through: originalCut(probe.assignmentRevision), selector: structuredClone(probe), readOnly: true, untilMs: untilMs + 1000 }
  const history = permit(probe)
  grants = [history]
  await expect(probe, true, 'authenticated original cut')
  await api('/tasks', { channel, text: 'unrelated', for: b.actor.id })
  for (const change of [{ through: head() }, { untilMs: untilMs + 2000 }]) {
    const original = opening
    reads = 0
    onPolicy = async () => { opening = { ...original, ...change } }
    await expect(probe, false, 'cut or opening expiry changed, identical witness and minimum')
    onPolicy = undefined
    opening = original
  }
  verified = markVerified({ ...service, expiresAt: null })
  await expect(probe, false, 'no identity deadline')
  verified = service
  for (const p of [admit, history]) {
    const s = p.selector
    for (const bad of [{ allowed: false }, { revoked: true }, { principal: owner }, { actor: b.actor.id },
      { readOnly: !p.readOnly }, { purpose: p.readOnly ? 'read' : 'label' }, { untilMs: 1 }, { revision: '' }]) {
      grants = [{ ...p, ...bad }]
      await expect(s, false, JSON.stringify(bad))
    }
    grants = [p, p]
    await expect(s, false, 'ambiguous policy')
    grants = [p]
    verified = { ...service }
    await expect(s, false, 'copied structural identity')
    verified = service
    valid = false
    await expect(s, false, 'lost exclusion at final confirmation')
    valid = true
    await expect({ ...s, instance: 'private' }, false, 'unexpected selector field')
    for (const mutate of [() => { grants = [] }, () => { version += 2 }, () => { lease.revision += '-next' },
      () => { grants = [{ ...p, revision: 'replacement' }] }]) {
      reads = 0
      onPolicy = async () => { await Promise.resolve(); mutate() }
      await expect(s, false, 'revocation or ABA during wait')
      onPolicy = undefined
      grants = [p]
    }
  }
  paused = true
  grants = [admit]
  await expect(first, false, 'pause is not needs_input')
  paused = false
  await tasks.unblock(a, id)
  await tasks.block(a, id, { kind: 'operator_pause', reason: 'fixture' })
  await expect(first, false, 'native pause')
  await tasks.unblock(a, id)
  grants = [wake]
  await expect(ready, false, 'ready ABA')
  await tasks.block(a, id, { kind: 'needs_input', reason: 'fixture' })
  const asks = [first, second].map(s => ({ ask: Number(s.ask), askRevision: Number(s.ask) }))
  const transfer = async (from, to, fromStamp) => tasks.assign(from, id, to.actor.id, { binding, fromActor: from.actor.id, fromStamp, asks })
  await transfer(a, b, Number(transition))
  const bStamp = head()
  grants = [admit]
  await expect(first, false, 'previous holder no longer admitted')
  grants = [permit(first, { ...witness, actor: b.actor.id, assignmentStamp: String(bStamp) })]
  await expect(first, true, 'new holder with explicit transfer')
  grants = [history]
  await expect(probe, true, 'read-only, original actor after transfer')
  for (const change of [{ attempt: hash(['two']) }, { commitment: 'opaque-2' }, { assignmentRevision: 'next' }, second]) {
    const other = { ...probe, ...change, purpose: 'probe' }
    grants = [permit(other)]
    await expect(other, false, 'opening does not match')
  }
  await transfer(b, a, bStamp)
  grants = [admit]
  await expect(first, false, 'assignment ABA')
  const fresh = permit(first, { ...witness, assignmentStamp: String(head()) })
  for (const revoke of ['admit', 'probe']) {
    for (const p of [fresh, history]) {
      grants = [{ ...p, revoked: revoke === p.purpose }]
      await expect(p.selector, revoke !== p.purpose, 'independent purpose revocation')
    }
  }
  const events = (await api(`/events?channel=${encodeURIComponent(channel)}&after=0&wait=0&all=1`)).events
  assert(events.some(e => e.type === 'task.assigned'))
  assert(events.every(e => !e.payload.review && !e.payload.reviewTransfer && !e.payload.reviewTransfers))
  const access = createServer({ contract: accessContract, store: store.log }).session(ACCESS_SESSION)
  const update = async can => access.append({ type: 'grant.updated', payload: { ...serviceGrant, id: 5, by: owner, can } })
  grants = [history]
  reads = 0
  onPolicy = async () => { await update({ [channel]: ['post'] }); await update(serviceGrant.can) }
  await expect(probe, false, 'real ACL ABA during policy read')
  onPolicy = undefined
  await expect(probe, false, 'old persisted ACL generation')
  generation = (await backend.trust.grantGeneration('g5')).generation
  await expect(probe, true, 'refreshed ACL and valid historical authority')
  console.log(`PASS isolated SQLite: ${allowed} authorized, ${held} retained; private witnesses, no probe writes`)
} finally {
  db?.close()
  await store?.close()
  await rm(dir, { recursive: true, force: true })
  globalThis.fetch = previous
}
