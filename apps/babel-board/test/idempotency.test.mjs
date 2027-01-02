import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { idempotentWrites } from '../src/idempotency.mjs'
import { registro } from '../src/registro.mjs'

test('two equal sends with one idempotencyKey leave one message; other content is refused', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'idempotency-'))
  const backend = local({ dir })
  const ledger = registro(join(dir, 'posts.sqlite'))
  t.after(async () => { ledger.close(); await backend.close(); await rm(dir, { recursive: true, force: true }) })
  const person = { id: 'local:user:bob', kind: 'person', handle: 'bob' }
  const app = board({ backend, url: 'https://board.example.test', authenticate: async () => person })
  await app.createGrants([{ principals: [{ kind: 'user', userId: 'bob' }], can: { '*': 'all', 'shared/': [] } }])
  const guard = idempotentWrites({ ledger, path: request => new URL(request.url).pathname.replace('/api/board', '') })
  const post = text => guard(new Request('https://board.example.test/api/board/messages', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channel: 'fixture/retry', text, idempotencyKey: 'retry-1' }),
  }), request => app.fetch(request))

  const [first, second] = await Promise.all([post('once'), post('once')])
  assert.deepEqual([first.status, second.status], [201, 201])
  assert.equal((await first.json()).message.id, (await second.json()).message.id)
  const other = await post('something else')
  assert.equal(other.status, 409)
  assert.equal((await other.json()).error.code, 'idempotency_key_reused')
  const list = await app.fetch(new Request('https://board.example.test/api/board/messages?channel=fixture%2Fretry'))
  assert.equal((await list.json()).messages.length, 1)
})
