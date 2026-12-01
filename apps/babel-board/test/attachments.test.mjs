import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { board, markVerified } from '@vercel/board/local-server'
import { local } from '@vercel/board/backend-local'
import { attachmentReceipts } from '../src/attachments.mjs'

const origin = 'https://board.test'
const people = { ada: 'ada@acme.test', bob: 'bob@acme.test' }
// Two people, each known by a header here as Access knows them in production: a principal per person.
const authenticate = async ({ headers }) => {
  const who = headers.get('x-test-person')
  if (!who || !people[who]) return null
  return markVerified({ id: `oidc:test:${who}`, kind: 'person', handle: people[who], expiresAt: new Date(Date.now() + 3600_000) })
}

async function until(check, what) {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return
    await sleep(50)
  }
  assert.fail(`timed out waiting for ${what}`)
}

test('shared files go once received or expired, and only then', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'babel-board-attachments-'))
  const backend = local({ dir: dataDir })
  const receipts = attachmentReceipts({ dataDir, maxAge: 60 * 60 * 1000 })
  const app = board({ backend, authenticate, url: origin, watch: receipts.watch })
  t.after(async () => {
    await backend.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  await app.createGrants([{ principals: [{ kind: 'all-users' }], can: { '*': 'all' } }])

  const call = async (who, path, init = {}) => {
    const headers = new Headers(init.headers)
    headers.set('x-test-person', who)
    const request = new Request(new URL(path, origin), { ...init, headers })
    const response = await receipts.gone(request, await app.fetch(request), app)
    const body = new Uint8Array(await response.arrayBuffer())
    await receipts.served(request, response.status, app)
    return { status: response.status, body }
  }
  const json = (result) => JSON.parse(new TextDecoder().decode(result.body))
  const upload = async (who, name) => json(await call(who, '/attachments', { method: 'POST', body: new TextEncoder().encode(`bytes of ${name}`), headers: { 'content-type': 'text/plain', 'x-board-filename': encodeURIComponent(name) } })).attachment
  const post = async (who, channel, text, attachments) => json(await call(who, '/messages', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel, text, attachments: attachments.map((file) => file.id) }),
  })).message
  const kept = async (id) => stat(join(dataDir, 'local', 'board', 'attachments', id)).then(() => true, () => false)
  const labels = async (id) => (await app.thread(id)).message.labels
  const said = (result) => json(result).error.message

  // Downloaded: the author's own download keeps it; the other person's removes it after it's sent whole.
  const a = await upload('ada', 'a.txt')
  const sent = await post('ada', 'c/ada-bob', 'para @[bob@acme.test]', [a])
  await until(async () => (await call('ada', `/attachments/${a.id}`)).status === 200, 'the read tables')
  assert.equal(await kept(a.id), true, "the author's download keeps it")
  const got = await call('bob', `/attachments/${a.id}`)
  assert.equal(got.status, 200)
  assert.equal(new TextDecoder().decode(got.body), 'bytes of a.txt', 'the download finishes whole')
  assert.equal(await kept(a.id), false, "the recipient's download removes it")
  await until(async () => (await labels(sent.id)).received === 'a.txt', 'the received label')
  const again = await call('bob', `/attachments/${a.id}`)
  assert.equal(again.status, 410)
  assert.equal(said(again), 'recibido: a.txt')
  assert.equal(said(await call('ada', `/attachments/${a.id}`)), 'recibido: a.txt', 'the author sees why too')

  // Checked: the author's ✅ keeps it, the other person's removes it.
  const b = await upload('ada', 'b.txt')
  const b2 = await upload('ada', 'b2.txt')
  const checked = await post('ada', 'c/ada-bob', 'otro', [b, b2])
  await call('ada', `/messages/${checked.id}/reactions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ emoji: 'check' }) })
  await sleep(500)
  assert.equal(await kept(b.id), true, "the author's check keeps it")
  await call('bob', `/messages/${checked.id}/reactions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ emoji: 'white_check_mark' }) })
  await until(async () => !(await kept(b.id)) && !(await kept(b2.id)), "bob's check")
  await until(async () => (await labels(checked.id)).received === 'b.txt,b2.txt', 'both names, in order')
  assert.equal(said(await call('bob', `/attachments/${b2.id}`)), 'recibido: b2.txt')

  // Outside c/ nothing goes: a download by someone else keeps a babel/ file.
  const c = await upload('ada', 'c.txt')
  await post('ada', 'babel/general', 'no compartido', [c])
  await until(async () => (await call('bob', `/attachments/${c.id}`)).status === 200, 'the babel/ download')
  assert.equal(await kept(c.id), true)

  // Expired: the sweep asks the author once and removes the file.
  const d = await upload('ada', 'd.txt')
  const late = await post('ada', 'c/ada-bob', 'nadie lo bajó', [d])
  assert.equal(await receipts.sweep(app), 0, 'not yet expired')
  // The channel's members, as board_share grants them, name who didn't get it.
  await app.createGrants([{ principals: [{ kind: 'oidc', issuer: 'https://acme.cloudflareaccess.com', claims: { sub: ['ada-sub', 'bob-sub'], email: [people.ada, people.bob] } }], can: { 'c/ada-bob/': ['read', 'post', 'react', 'label'] } }])
  assert.equal(await receipts.sweep(app, Date.now() + 2 * 60 * 60 * 1000), 1)
  assert.equal(await kept(d.id), false)
  await until(async () => (await labels(late.id)).expired === 'd.txt', 'the expired label')
  const expired = await call('bob', `/attachments/${d.id}`)
  assert.equal(expired.status, 410)
  assert.equal(said(expired), 'vencido: d.txt')
  assert.equal((await call('bob', '/attachments/AAAAAAAAAAAAAAAAAAAAAA')).status, 404, 'an unknown file is still 404')
  assert.equal(await kept(c.id), true, 'the sweep leaves babel/ alone')
  assert.equal(await receipts.sweep(app, Date.now() + 2 * 60 * 60 * 1000), 0, 'idempotent')
  const thread = await app.thread(late.id)
  const requests = thread.replies.filter((message) => message.labels.kind === 'request')
  assert.equal(requests.length, 1)
  assert.match(requests[0].text, /^@\[ada@acme\.test\] @\[bob@acme\.test\] no recibió d\.txt; volvé a mandarlo\.$/)
})
