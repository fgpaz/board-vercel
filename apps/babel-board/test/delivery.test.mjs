// The sender-readable delivery state of its own message: entregado, visto, resuelto — derived from
// the inbox entry, an explicit check on the original, and the entry's closure (design v4).

import assert from 'node:assert/strict'
import test from 'node:test'
import { boardInbox } from '../src/inbox.mjs'
import { deliveryOf } from '../src/delivery.mjs'
import { parseBoardPeople } from '../src/access.mjs'
import { fakeBoard } from './fake-board.mjs'

const people = parseBoardPeople('gabriel=paz@example.com=admin,jaz=jaz@example.com,ana=ana@example.com')
const boardUrl = 'https://board.test'
const human = (handle) => ({ kind: 'person', handle, name: handle })
const installation = (person, machine) => ({ kind: 'workflow', handle: `${person}@${machine}`, name: `${person}@${machine}` })

const inbox = boardInbox({ people, boardUrl })
const run = (message, app) => inbox.watch['inbox-now'].run({ event: { type: 'message.posted', message }, board: app })

/** A message written by `author` in `channel`, delivered by the inbox like a live event. */
async function delivered(app, channel, text, author) {
  const message = await app.post(channel, { text, author, by: { principal: `p-${author.handle}` } })
  await run(message, app)
  return message
}

const board = () => fakeBoard()
const one = async (app, message) => {
  const result = await deliveryOf(app, message, { people })
  return result.recipients.find((recipient) => recipient.person === 'gabriel')
}

test('an entry Board created is entregado, and nothing else is shown', async () => {
  const app = board()
  const message = await delivered(app, 'shared/jaz-gabriel', '@gabriel can you look?', human('jaz'))
  const result = await deliveryOf(app, message, { people })
  assert.deepEqual(result, {
    message: String(message.id),
    recipients: [{ person: 'gabriel', via: 'mention', state: 'entregado', acknowledged_by: null }],
  })
  // The entry's text, channel and the source's body stay out of the sender's answer.
  assert.deepEqual(Object.keys(result.recipients[0]).sort(), ['acknowledged_by', 'person', 'state', 'via'])
})

test('only an explicit check by the person is visto; an unverified installation is not', async () => {
  const app = board()
  const message = await delivered(app, 'shared/jaz-gabriel', '@gabriel take a look', human('jaz'))

  const person = app.actor({ id: 'a-gabriel', kind: 'person', handle: 'gabriel' })
  app.messages.get(String(message.id)).reactions = { check: [person.id] }
  assert.equal((await one(app, message)).state, 'visto')
  assert.equal((await one(app, message)).acknowledged_by, 'person')

  const router = app.actor({ id: 'a-gabriel-tesla', kind: 'workflow', handle: 'gabriel@tesla' })
  app.messages.get(String(message.id)).reactions = { white_check_mark: [router.id] }
  const seen = await one(app, message)
  assert.equal(seen.state, 'entregado')
  assert.equal(seen.acknowledged_by, null)
})

test('a check by someone else is no ack of this recipient', async () => {
  const app = board()
  const message = await delivered(app, 'shared/jaz-gabriel', '@gabriel @ana look', human('jaz'))
  const ana = app.actor({ id: 'a-ana', kind: 'person', handle: 'ana' })
  app.messages.get(String(message.id)).reactions = { check: [ana.id] }
  const result = await deliveryOf(app, message, { people })
  assert.deepEqual(result.recipients.map((recipient) => [recipient.person, recipient.state]), [['gabriel', 'entregado'], ['ana', 'visto']])
})

/** Answer in the source thread, then close that person's entry with `state=done`. */
async function resolve(app, message, person, author, { close = true, reply = true } = {}) {
  const entry = [...app.messages.values()].find((found) => found.labels?.via && found.channel === `bots/${person}`)
  if (reply) await app.reply(String(message.id), { text: 'done', author })
  if (close) entry.labels = { ...entry.labels, state: 'done' }
  return entry
}

test('answering in the source thread and closing the entry is resuelto', async () => {
  const app = board()
  const message = await delivered(app, 'shared/jaz-gabriel', '@gabriel can you look?', human('jaz'))
  await resolve(app, message, 'gabriel', human('gabriel'))
  const state = await one(app, message)
  assert.equal(state.state, 'resuelto')
})

test('closure alone, an unverified router or another recipient`s answer resolves nothing', async () => {
  const app = board()
  const message = await delivered(app, 'shared/jaz-gabriel', '@gabriel @ana look', human('jaz'))
  await resolve(app, message, 'gabriel', installation('gabriel', 'tesla'), { reply: false })
  assert.equal((await one(app, message)).state, 'entregado')
  await resolve(app, message, 'gabriel', installation('gabriel', 'tesla'))
  assert.equal((await one(app, message)).state, 'entregado')

  const other = board()
  const shared = await delivered(other, 'shared/jaz-gabriel', '@gabriel @ana look', human('jaz'))
  await resolve(other, shared, 'gabriel', human('ana'))
  assert.equal((await one(other, shared)).state, 'entregado')
})

test('a recipient Board never delivered to is not listed, so nothing reads entregado', async () => {
  const app = board()
  const message = await delivered(app, 'shared/jaz-gabriel', '@gabriel only', human('jaz'))
  const result = await deliveryOf(app, message, { people })
  assert.deepEqual(result.recipients.map((recipient) => recipient.person), ['gabriel'])
})

test('a retry does not regress the state: the entry is the same one, and acks are idempotent', async () => {
  const app = board()
  const message = await delivered(app, 'shared/jaz-gabriel', '@gabriel can you look?', human('jaz'))
  const ana = app.actor({ id: 'a-gabriel', kind: 'person', handle: 'gabriel' })
  app.messages.get(String(message.id)).reactions = { check: [ana.id] }
  assert.equal((await one(app, message)).state, 'visto')
  await run(message, app)
  assert.equal((await one(app, message)).state, 'visto')
})
