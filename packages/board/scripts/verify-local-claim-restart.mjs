// Integration bench: built package, isolated SQLite files, real clocks and separate Node processes.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { board, markVerified } from '../dist/local-server.mjs'
import { local } from '../dist/backend-local.mjs'

const url = 'https://wake.invalid'
const issuer = 'https://issuer.invalid'
const owner = 'oidc:issuer.invalid:owner'
const channel = 'test/restart'
const principal = markVerified({ id: owner, kind: 'workflow', handle: 'owner', expiresAt: null, facts: { issuer: 'oidc', iss: issuer, claims: { sub: 'owner' } } })
const sleepTo = (time) => delay(Math.max(0, time - Date.now()))

function open(dir) {
  const backend = local({ dir })
  return { backend, app: board({ url, backend, authenticate: () => principal }) }
}
async function api(instance, path, body, profile) {
  const response = await instance.app.fetch(new Request(url + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(profile ? { 'x-board-profile': profile } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }))
  const json = await response.json()
  assert(response.ok, `${path}: ${response.status} ${JSON.stringify(json)}`)
  return json
}
async function setup(instance) {
  await instance.app.createGrants([{ principals: [{ kind: 'oidc', issuer, claims: { sub: 'owner' } }], can: { [channel]: ['read', 'post', 'label', 'manage'] } }])
}
async function create(instance, text) {
  const id = (await api(instance, '/tasks', { channel, text, for: `${owner}+alpha` })).task.id
  const { claim } = await api(instance, `/tasks/${id}/claim`, { lease: 30 }, 'alpha')
  return { id, claim }
}
const state = async (instance, id) => (await api(instance, `/messages/${id}`)).message.task
const expiries = async (instance, id) => (await api(instance, `/events?channel=${encodeURIComponent(channel)}&re=${id}&after=${id}&wait=0&all=1`)).events.filter((event) => event.type === 'task.expired')
async function expired(instance, task) {
  let current = await state(instance, task.id)
  const end = Date.now() + 5000
  while (current.state === 'claimed' && Date.now() < end) {
    await delay(100)
    current = await state(instance, task.id)
  }
  const events = await expiries(instance, task.id)
  assert.equal(current.state, 'ready')
  assert.equal(current.epoch, task.claim.epoch)
  assert.equal(current.claim, null)
  assert.equal(events.length, 1)
  assert.equal(current.readyTransition?.cursor, events[0].cursor)
  assert.match(current.readyTransition.stamp, /^[a-f0-9]{64}$/)
  return current.readyTransition
}
async function unchanged(instance, task, wanted) {
  assert.equal((await state(instance, task.id)).state, wanted)
  assert.equal((await expiries(instance, task.id)).length, 0)
}

async function init(root) {
  const before = open(join(root, 'before'))
  const after = open(join(root, 'after'))
  try {
    await setup(before)
    await setup(after)
    const early = await create(before, 'reopen before deadline')
    const renewed = await create(before, 'renew before reopen')
    const blocked = await create(before, 'hold before reopen')
    const canceled = await create(before, 'cancel before reopen')
    const released = await create(before, 'release before reopen')
    const late = await create(after, 'first reopen after deadline')
    await delay(5000)
    const extended = await api(before, `/tasks/${renewed.id}/renew`, { epoch: renewed.claim.epoch, token: renewed.claim.token, lease: 30 }, 'alpha')
    await api(before, `/tasks/${blocked.id}/block`, { reason: 'synthetic hold', epoch: blocked.claim.epoch, token: blocked.claim.token }, 'alpha')
    await api(before, `/tasks/${canceled.id}/cancel`, { reason: 'synthetic cancel' })
    await api(before, `/tasks/${released.id}/release`, { epoch: released.claim.epoch, token: released.claim.token }, 'alpha')
    assert(Date.parse(extended.until) - Date.parse(renewed.claim.until) > 3500)
    return { early, renewed, blocked, canceled, released, late, extended: extended.until }
  } finally {
    await before.backend.close()
    await after.backend.close()
  }
}
async function beforeDeadline(root, data) {
  const instance = open(join(root, 'before'))
  try {
    assert(Date.now() < Date.parse(data.early.claim.until) - 1000, 'reopen must precede deadline')
    await unchanged(instance, data.early, 'claimed')
    await sleepTo(Date.parse(data.early.claim.until) + 1200)
    const witness = await expired(instance, data.early)
    assert(Date.now() < Date.parse(data.extended) - 500, 'renewed deadline must still be in the future')
    await unchanged(instance, data.renewed, 'claimed')
    assert.equal((await state(instance, data.renewed.id)).claim.until, data.extended)
    await unchanged(instance, data.blocked, 'blocked')
    await unchanged(instance, data.canceled, 'canceled')
    await unchanged(instance, data.released, 'ready')
    await sleepTo(Date.parse(data.extended) + 1200)
    const renewedWitness = await expired(instance, data.renewed)
    return { witness, renewedWitness }
  } finally { await instance.backend.close() }
}
async function afterDeadline(root, data) {
  const instance = open(join(root, 'after'))
  try { return await expired(instance, data.late) } finally { await instance.backend.close() }
}
async function recheck(root, data, witnesses, lateWitness) {
  for (const [name, tasks] of [['before', [[data.early, witnesses.witness], [data.renewed, witnesses.renewedWitness]]], ['after', [[data.late, lateWitness]]]]) {
    const instance = open(join(root, name))
    try {
      for (const [task, witness] of tasks) assert.deepEqual(await expired(instance, task), witness)
      if (name === 'before') {
        await unchanged(instance, data.blocked, 'blocked')
        await unchanged(instance, data.canceled, 'canceled')
        await unchanged(instance, data.released, 'ready')
      }
    } finally { await instance.backend.close() }
  }
}

const [mode, root, argument] = process.argv.slice(2)
if (mode) {
  let result
  if (mode === 'init') result = await init(root)
  else if (mode === 'before') result = await beforeDeadline(root, JSON.parse(argument))
  else if (mode === 'after') result = await afterDeadline(root, JSON.parse(argument))
  else if (mode === 'recheck') {
    const { data, witnesses, lateWitness } = JSON.parse(argument)
    await recheck(root, data, witnesses, lateWitness)
    result = true
  } else throw new Error(`unknown phase: ${mode}`)
  console.log(JSON.stringify(result))
} else {
  const dir = await mkdtemp(join(tmpdir(), 'board-claim-restart-'))
  const exec = promisify(execFile)
  const run = async (phase, value) => JSON.parse((await exec(process.execPath, [fileURLToPath(import.meta.url), phase, dir, ...(value === undefined ? [] : [JSON.stringify(value)])], { timeout: 90_000 })).stdout.trim())
  let before
  try {
    const data = await run('init')
    // Attach rejection handling immediately, even while waiting for the other process.
    before = run('before', data).then((value) => ({ value }), (error) => ({ error }))
    await sleepTo(Date.parse(data.late.claim.until) + 1200)
    const lateWitness = await run('after', data)
    const outcome = await before
    if ('error' in outcome) throw outcome.error
    await run('recheck', { data, witnesses: outcome.value, lateWitness })
    console.log('PASS: SQLite claim expiry survives process restarts, once per claim')
  } finally {
    await before
    await rm(dir, { recursive: true, force: true })
  }
}
