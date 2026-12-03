import assert from 'node:assert/strict'
import test from 'node:test'
import { sensitiveNotices } from '../src/notices.mjs'
import { parseBoardPeople } from '../src/access.mjs'
import { fakeBoard } from './fake-board.mjs'

const people = parseBoardPeople('gabriel=paz@example.com=admin,jaz=jaz@example.com,ada=ada@example.com=admin')

const previous = { schema: 1, allowed: [{ harness: 'pi', model: 'opencode-go/deepseek-v4.1-flash', effort: 'low' }] }
const next = { schema: 1, allowed: [{ harness: 'pi', model: 'openai-codex/gpt-6.1-terra', effort: 'low' }] }
const configText = (value) => `config/subagents — subagent policy.\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\``

const run = (notices, event, app) => notices.watch['config-sensitive'].run({ event: { type: 'message.posted', ...event }, board: app })

/** A config thread whose root is (or isn't) a sensitive key, and a reply that changes its value. */
async function sensitiveThread({ labels, replyText = configText(next), replyId = '4151' }) {
  const app = fakeBoard()
  await app.post('config', { id: '4030', text: configText(previous), labels })
  const posted = await app.reply('4030', { id: replyId, text: replyText })
  return { app, posted }
}

test('adds one urgent sensitive entry to every administrator inbox', async () => {
  const { app, posted } = await sensitiveThread({ labels: { key: 'subagents', kind: 'config', sensitive: 'true' } })
  const notices = sensitiveNotices({ people })

  await run(notices, { message: posted }, app)
  // The same event again, a retry, adds no second entry.
  await run(notices, { message: posted }, app)

  const entries = [...app.messages.values()].filter((message) => message.labels?.via === 'sensitive')
  assert.deepEqual(entries.map((entry) => entry.channel).sort(), ['bots/ada', 'bots/gabriel'])
  for (const entry of entries) {
    const admin = entry.channel.slice('bots/'.length)
    assert.equal(entry.re, `inbox-${admin}`)
    assert.equal(entry.labels.kind, 'urgent')
    assert.equal(entry.labels.source, '4151')
    assert.equal(entry.labels.channel, 'config')
    assert.match(entry.text, new RegExp(`@${admin}\\b`))
    assert.match(entry.text, /config\/subagents/)
    assert.match(entry.text, /message 4151/)
    assert.ok(entry.text.includes(JSON.stringify(previous, null, 1)), 'the previous JSON value')
    assert.ok(entry.text.includes(JSON.stringify(next, null, 1)), 'the new JSON value')
  }
  // One inbox root per administrator, labelled per the contract, and only one after a retry.
  for (const admin of ['ada', 'gabriel']) {
    const roots = [...app.messages.values()].filter((message) => message.id === `inbox-${admin}`)
    assert.equal(roots.length, 1)
    assert.equal(roots[0].labels.kind, 'inbox')
    assert.equal(roots[0].labels.person, admin)
  }
})

test('says nothing without a sensitive root, a reply, or the config channel', async () => {
  const cases = [
    { labels: { key: 'subagents', kind: 'config' } },
    { labels: { key: 'subagents', kind: 'config', sensitive: 'false' } },
    { labels: { key: 'subagents', kind: 'config', sensitive: 'true' }, reply: { re: null } },
    { labels: { key: 'subagents', kind: 'config', sensitive: 'true' }, channel: 'babel' },
  ]
  for (const item of cases) {
    const { app, posted } = await sensitiveThread({ labels: item.labels })
    const message = item.reply ? { ...posted, re: null } : { ...posted, channel: item.channel ?? posted.channel }
    await run(sensitiveNotices({ people }), { message }, app)
    assert.equal([...app.messages.values()].filter((entry) => entry.labels?.via === 'sensitive').length, 0)
  }
})

test('takes the key from the root label, else names the thread', async () => {
  const { app, posted } = await sensitiveThread({ labels: { sensitive: 'true' }, replyId: '77' })
  await run(sensitiveNotices({ people }), { message: { ...posted, re: '4030' } }, app)
  const entry = [...app.messages.values()].find((message) => message.labels?.via === 'sensitive')
  assert.match(entry.text, /sensitive key 4030/i)
})
