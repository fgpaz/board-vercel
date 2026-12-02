import assert from 'node:assert/strict'
import test from 'node:test'
import { sensitiveNotices } from '../src/notices.mjs'
import { parseBoardPeople } from '../src/access.mjs'

const people = parseBoardPeople('gabriel=paz@example.com=admin,jaz=jaz@example.com,ada=ada@example.com=admin')

const previous = { schema: 1, allowed: [{ harness: 'pi', model: 'opencode-go/deepseek-v4.1-flash', effort: 'low' }] }
const next = { schema: 1, allowed: [{ harness: 'pi', model: 'openai-codex/gpt-6.1-terra', effort: 'low' }] }
const configText = (value) => `config/subagents — subagent policy.\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\``

/** A board that keeps the thread and the posts a watcher makes, and nothing else. */
const fakeBoard = ({ root, posted, replies = [] }) => {
  const posts = new Map()
  return {
    posts,
    thread: async (id) => (String(id) === String(root.id)
      ? { message: root, replies: [...replies, posted] }
      : { message: posted, replies: [] }),
    post: async (channel, options) => {
      // Board keeps one message per ID: posting the same idempotency id again adds nothing.
      if (!posts.has(options.id)) posts.set(options.id, { channel, ...options })
      return posts.get(options.id)
    },
  }
}

const sensitiveRoot = (labels) => ({
  id: '4030', channel: 'config', re: null, labels, text: configText(previous), thread: 'config-subagents',
})
const reply = (text = configText(next)) => ({ id: '4151', channel: 'config', re: '4030', labels: {}, text })

const run = (notices, event, app) => notices.watch['config-sensitive'].run({ event: { type: 'message.posted', ...event }, board: app })

test('notifies every administrator once when a sensitive config key changes', async () => {
  const notices = sensitiveNotices({ people })
  const app = fakeBoard({ root: sensitiveRoot({ key: 'subagents', kind: 'config', sensitive: 'true' }), posted: reply() })

  await run(notices, { message: reply() }, app)
  // The same event again, a retry, adds no second message.
  await run(notices, { message: reply() }, app)

  assert.deepEqual([...app.posts.values()].map((post) => post.channel).sort(), ['bots/ada', 'bots/gabriel'])
  for (const post of app.posts.values()) {
    const admin = post.channel.slice('bots/'.length)
    assert.equal(post.labels.kind, 'urgent')
    assert.match(post.text, new RegExp(`@${admin}\\b`))
    assert.match(post.text, /config\/subagents/)
    assert.match(post.text, /message 4151/)
    assert.ok(post.text.includes(JSON.stringify(previous, null, 1)), 'the previous JSON value')
    assert.ok(post.text.includes(JSON.stringify(next, null, 1)), 'the new JSON value')
    assert.equal(post.id, `sensitive-notice-4151-${admin}`)
  }
})

test('says nothing without a sensitive root, a reply, or the config channel', async () => {
  const cases = [
    { root: sensitiveRoot({ key: 'subagents', kind: 'config' }), posted: reply() },
    { root: sensitiveRoot({ key: 'subagents', sensitive: 'false' }), posted: reply() },
    { root: sensitiveRoot({ key: 'subagents', sensitive: 'true' }), posted: { ...reply(), re: null } },
    { root: sensitiveRoot({ key: 'subagents', sensitive: 'true' }), posted: { ...reply(), channel: 'babel' } },
  ]
  for (const board of cases) {
    const notices = sensitiveNotices({ people })
    const app = fakeBoard({ ...board, replies: [] })
    await run(notices, { message: board.posted }, app)
    assert.equal(app.posts.size, 0)
  }
})

test('takes the key from the root label, else names the thread', async () => {
  const posted = { ...reply(), re: '77' }
  const app = fakeBoard({ root: { ...sensitiveRoot({ sensitive: 'true' }), id: '77' }, posted })
  await sensitiveNotices({ people }).watch['config-sensitive'].run({ event: { type: 'message.posted', message: posted }, board: app })
  assert.match(app.posts.values().next().value.text, /Sensitive key config-subagents/)
})
