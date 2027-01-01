import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { fixedCanaryRead } from '../src/notices-v1/canary-port.mjs'
import { canaryNoticesV1Config } from '../src/notices-v1/canary-mount.mjs'

test('one fixed reply, never the root, siblings, metadata or a deleted notice', async t => {
  assert.equal(canaryNoticesV1Config({}), null)
  const dir = await mkdtemp(join(tmpdir(), 'fixed-notice-'))
  const backend = local({ dir })
  t.after(async () => { await backend.close(); await rm(dir, { recursive: true, force: true }) })
  const app = board({ backend, url: 'https://board.example.test' })
  const channel = 'fixture/notices'
  const labels = { kind: 'note', to: 'fixture', canary: 'notices-v1' }
  const root = await app.post(channel, { text: 'root', labels })
  const reply = await app.reply(root.id, { text: 'selected', labels: { ...labels, extra: 'private' } })
  await app.reply(root.id, { text: 'sibling', labels })
  const selector = { messageId: Number(reply.id), channel, destination: labels.to }
  const read = fixedCanaryRead(app, selector)
  const signal = AbortSignal.timeout(5000)
  assert.deepEqual(await read(signal), { id: selector.messageId, channel, deleted: false, text: 'selected', labels })
  assert.equal(await fixedCanaryRead(app, { ...selector, destination: 'other' })(signal), null)
  await assert.rejects(read(AbortSignal.abort()), { name: 'AbortError' })
  await app.delete(reply.id)
  assert.equal(await read(signal), null)
})
