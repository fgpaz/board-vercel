import assert from 'node:assert/strict'
import test from 'node:test'
import { boardInbox, effectiveInbox, mentionsOf, durationOf, startDigest, DEFAULT_INBOX } from '../src/inbox.mjs'
import { parseBoardPeople } from '../src/access.mjs'
import { fakeBoard } from './fake-board.mjs'

const people = parseBoardPeople('gabriel=paz@example.com=admin,jaz=jaz@example.com')
const boardUrl = 'https://board.test'
const human = (handle) => ({ kind: 'person', handle, name: handle })
const installation = (person, machine) => ({ kind: 'workflow', handle: `${person}@${machine}`, name: `${person}@${machine}` })

const run = (inbox, message, app) => inbox.watch['inbox-now'].run({ event: { type: 'message.posted', message }, board: app })

/** One message, by the given author, in a new thread of `channel`. */
async function messageIn(app, channel, text, author, { root, labels } = {}) {
  if (root) return app.reply(root, { text, labels, author })
  return app.post(channel, { text, labels, author })
}

const entries = (app) => [...app.messages.values()].filter((message) => message.labels?.via)

test('mentionsOf reads handles and the bracketed form, never code', () => {
  assert.deepEqual(mentionsOf('@gabriel: look'), ['gabriel'])
  assert.deepEqual(mentionsOf('hola @[ana@example.com]'), ['ana@example.com'])
  assert.deepEqual(mentionsOf('`@gabriel` and ```\n@jaz\n```'), [])
  assert.deepEqual(mentionsOf('mail ada@example.com'), [])
})

test('durationOf takes Nm and Nh, refuses under 5m and words', () => {
  assert.equal(durationOf('30m'), 30 * 60 * 1000)
  assert.equal(durationOf('2h'), 2 * 60 * 60 * 1000)
  assert.equal(durationOf('off'), null)
  assert.equal(durationOf('4m'), undefined)
  assert.equal(durationOf('soon'), undefined)
})

test('a mention adds one entry to the person inbox, once per source message', async () => {
  const app = fakeBoard({ author: human('jaz') })
  const inbox = boardInbox({ people, boardUrl })
  const message = await messageIn(app, 'shared/gabriel-jaz', 'long title\n@gabriel can you look?', human('jaz'))
  await run(inbox, message, app)
  await run(inbox, message, app)

  const found = entries(app)
  assert.equal(found.length, 1)
  const entry = found[0]
  assert.equal(entry.channel, 'bots/gabriel')
  const root = [...app.messages.values()].find((message) => message.labels?.kind === 'inbox' && message.labels?.person === 'gabriel')
  assert.equal(entry.re, String(root.id))
  // A person's message arrives without urgency; only their explicit `kind=urgent` suggests it.
  assert.equal(entry.labels.kind, 'note')
  assert.equal(entry.labels.attention, undefined)
  assert.equal(entry.labels.via, 'mention')
  assert.equal(entry.labels.source, message.id)
  assert.equal(entry.labels.channel, 'shared/gabriel-jaz')
  assert.match(entry.text, /@gabriel/)
  assert.match(entry.text, /shared\/gabriel-jaz/)
  assert.match(entry.text, /«long title»/)
  assert.match(entry.text, new RegExp(`thread=${message.id}&message=${message.id}`))
})

test("a person's `kind=urgent` is a suggestion: the entry is a note marked attention=candidate", async () => {
  const app = fakeBoard({ author: human('jaz') })
  const inbox = boardInbox({ people, boardUrl })
  const message = await messageIn(app, 'shared/gabriel-jaz', '@gabriel now, please', human('jaz'), { labels: { kind: 'urgent' } })
  await run(inbox, message, app)
  const entry = entries(app)[0]
  assert.equal(entry.labels.kind, 'note')
  assert.equal(entry.labels.attention, 'candidate')
  // The original message keeps the sender's label: Board does not rewrite it.
  assert.equal(message.labels.kind, 'urgent')
})

test('an agent that is nobody`s person keeps kind=urgent, as agent-to-agent urgency was', async () => {
  const app = fakeBoard()
  const inbox = boardInbox({ people, boardUrl })
  const message = await messageIn(app, 'shared/gabriel-jaz', '@gabriel build is green', { kind: 'workflow', handle: 'board@tesla', name: 'board' })
  await run(inbox, message, app)
  const entry = entries(app)[0]
  assert.equal(entry.labels.kind, 'urgent')
  assert.equal(entry.labels.attention, undefined)
})

test("a bot acting as a person, with the accredited `via`, is that person: no urgency", async () => {
  const app = fakeBoard()
  const inbox = boardInbox({ people, boardUrl })
  const bot = { kind: 'agent', handle: 'jaz@tesla/t3-8f2', name: 't3-8f2', via: { name: 'jaz@tesla' } }
  const message = await messageIn(app, 'shared/gabriel-jaz', '@gabriel take a look', bot, { labels: { kind: 'urgent' } })
  await run(inbox, message, app)
  const entry = entries(app)[0]
  assert.equal(entry.labels.kind, 'note')
  assert.equal(entry.labels.attention, 'candidate')
})

test('the `to` label names the person, and an installation message counts', async () => {
  const app = fakeBoard()
  const inbox = boardInbox({ people, boardUrl })
  const message = await messageIn(app, 'project/caverna', 'deploy is up', installation('jaz', 'tesla'), { labels: { to: '@gabriel' } })
  await run(inbox, message, app)
  const entry = entries(app)[0]
  assert.equal(entry.labels.via, 'to')
  assert.equal(entry.labels.kind, 'note')
  assert.equal(entry.channel, 'bots/gabriel')
})

test("never the person's own human message, nor a message in their inbox thread", async () => {
  const app = fakeBoard()
  const inbox = boardInbox({ people, boardUrl })
  const own = await messageIn(app, 'shared/gabriel-jaz', '@gabriel note to self', human('gabriel'))
  await run(inbox, own, app)
  assert.equal(entries(app).length, 0)

  // The inbox root exists before a message in it, as Board makes it on the first entry.
  const inboxRoot = await app.post('bots/gabriel', { text: 'inbox', labels: { kind: 'inbox', person: 'gabriel' } })
  const inboxMessage = await messageIn(app, 'bots/gabriel', '@gabriel this is my inbox', human('jaz'), { root: inboxRoot.id })
  await run(inbox, inboxMessage, app)
  assert.equal(entries(app).length, 0)
})

/** A config thread in `channel` with the given JSON value: the last message carries it. */
async function config(app, channel, id, value, labels = {}) {
  await app.post(channel, { id, text: `value\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\``, labels: { kind: 'config', key: 'board.inbox', ...labels } })
}

test('effective value: the tenant value with the allowed personal fields only', async () => {
  const app = fakeBoard()
  await config(app, 'config', 'cfg-tenant', DEFAULT_INBOX)
  await config(app, 'config/gabriel', 'cfg-personal', { schema: 1, digest_every: '5m', digest_channels: ['project'], mentions: 'now', personal: ['digest_every'] })

  const { value, sources, ignored } = await effectiveInbox(app, 'gabriel')
  assert.equal(value.digest_every, '5m')
  assert.deepEqual(value.digest_channels, ['project'])
  assert.equal(value.mentions, 'now')
  assert.equal(sources.digest_every, 'personal')
  assert.equal(sources.digest_channels, 'personal')
  assert.deepEqual(ignored.map((item) => item.field).sort(), ['mentions', 'personal'])
})

test('a personal value with another schema, or on a sensitive key, is ignored whole', async () => {
  const app = fakeBoard()
  await config(app, 'config', 'cfg-tenant', DEFAULT_INBOX)
  await config(app, 'config/gabriel', 'cfg-personal', { schema: 2, digest_every: '5m' })
  let result = await effectiveInbox(app, 'gabriel')
  assert.equal(result.value.digest_every, DEFAULT_INBOX.digest_every)
  assert.deepEqual(result.ignored, [{ field: '*', reason: 'schema' }])

  const sensitive = fakeBoard()
  await config(sensitive, 'config', 'cfg-tenant', DEFAULT_INBOX, { sensitive: 'true' })
  await config(sensitive, 'config/gabriel', 'cfg-personal', { schema: 1, digest_every: '5m' })
  result = await effectiveInbox(sensitive, 'gabriel')
  assert.equal(result.value.digest_every, DEFAULT_INBOX.digest_every)
  assert.deepEqual(result.ignored, [{ field: '*', reason: 'sensitive' }])
})

test('without a tenant value, the contract example is the default', async () => {
  const { value } = await effectiveInbox(fakeBoard(), 'gabriel')
  assert.equal(value.digest_every, DEFAULT_INBOX.digest_every)
})

test('the digest lists shared and project threads once per window, and skips immediate ones', async () => {
  // The board stamps messages with the real clock, so the test's clock starts just behind it.
  let clock = Date.now() - 10 * 60 * 1000
  const now = () => clock
  const app = fakeBoard()
  const inbox = boardInbox({ people, boardUrl })
  await config(app, 'config', 'cfg-tenant', DEFAULT_INBOX)
  await config(app, 'config/gabriel', 'cfg-personal', { schema: 1, digest_every: '5m' })

  // An immediate mention arrives first; the digest must not list it again.
  const immediate = await messageIn(app, 'shared/gabriel-jaz', '@gabriel one', human('jaz'))
  await run(inbox, immediate, app)
  // Another author's message in a shared thread where gabriel took part, and one in a project channel.
  const root = await messageIn(app, 'shared/gabriel-jaz', 'plan', human('gabriel'))
  clock += 60 * 1000
  await messageIn(app, 'shared/gabriel-jaz', 'updated the plan, @gabriel', human('jaz'), { root: root.id })
  await messageIn(app, 'project/caverna', 'build is green', human('ada'))

  const digest = startDigest(app, { people, boardUrl, delivered: inbox.delivered, now, tickMs: 60 * 60 * 1000 })
  try {
    clock += 6 * 60 * 1000
    await digest.tick()
  } finally {
    digest.stop()
  }

  const found = entries(app).filter((message) => message.labels.via === 'digest')
  assert.equal(found.length, 1)
  const roots = [...app.messages.values()].find((message) => message.labels?.kind === 'inbox' && message.labels?.person === 'gabriel')
  assert.equal(found[0].re, String(roots.id))
  assert.equal(found[0].labels.kind, 'note')
  assert.match(found[0].text, /shared\/gabriel-jaz/)
  assert.doesNotMatch(found[0].text, /one/)
  assert.match(found[0].text, /: 2 new/)
  // The project channel's message is by someone else and doesn't mention gabriel: not their digest.
  assert.doesNotMatch(found[0].text, /caverna/)

  // The same window again adds nothing.
  const before = found[0].id
  clock += 1000
  await digest.tick().catch(() => {})
  assert.equal(entries(app).filter((message) => message.labels.via === 'digest')[0].id, before)
})

test('an off digest sends nothing, and no activity sends no entry', async () => {
  let clock = Date.parse('2026-12-03T00:00:00.000Z')
  const app = fakeBoard()
  await config(app, 'config', 'cfg-tenant', DEFAULT_INBOX)
  await config(app, 'config/gabriel', 'cfg-personal', { schema: 1, digest_every: 'off' })
  await messageIn(app, 'shared/gabriel-jaz', 'hello @gabriel', human('jaz'))
  const digest = startDigest(app, { people, boardUrl, now: () => clock, tickMs: 60 * 60 * 1000 })
  try {
    clock += 60 * 60 * 1000
    await digest.tick()
  } finally {
    digest.stop()
  }
  assert.equal(entries(app).filter((message) => message.labels.via === 'digest' && message.channel === 'bots/gabriel').length, 0)
})
