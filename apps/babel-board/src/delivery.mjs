// The delivery state of one of your messages, per recipient: what reached a person, what they
// acknowledged, and what they resolved. Board derives it from what it already keeps — the inbox
// entry it created for that person, an explicit `check` reaction on the original message, and the
// entry's closure — and adds no read tracking and no second inbox (design v4, front #10106).
//
// Only the sender reads it, and only as states: no entry text, no recipient channel, no schedule
// and no policy text of the recipient. A person nobody reached has no entry, so nothing is shown.

/** Where a sender reads its message's delivery state, and how the server publishes it. */
export const DELIVERY_PATH = '/babel/delivery/{id}'
/** The path a request comes in on, before it is split into the message's ID. */
export const DELIVERY_ROUTE = /^\/babel\/delivery\/([^/]+)\/?$/

export const deliveryOpenApi = {
  get: {
    operationId: 'readDelivery',
    security: [{ bearerAuth: [] }],
    summary: 'What your message delivered to each person: entregado, visto or resuelto',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', maxLength: 180 } }],
    responses: {
      200: {
        description: 'The sender-readable state per recipient, and nothing from a recipient’s inbox',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['message', 'recipients'],
              properties: {
                message: { type: 'string' },
                recipients: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['person', 'via', 'state', 'acknowledged_by'],
                    properties: {
                      person: { type: 'string' },
                      via: { enum: ['mention', 'to'] },
                      state: { enum: ['entregado', 'visto', 'resuelto'] },
                      acknowledged_by: { enum: ['person', 'router', null] },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
}

/** A refusal the route answers as JSON, with the status and code its caller reads. */
export class DeliveryError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** ✅ and ✔️ both are `check` on the board; the same acks the attachment receipts use. */
const CHECKS = new Set(['check', 'white_check_mark', 'heavy_check_mark'])
/** An immediate entry comes from a mention or a `to` label; a digest or an alert is not a delivery. */
const IMMEDIATE = new Set(['mention', 'to'])

/** Only a person's own login is attributable until router authorization can be verified. */
function verifiedPerson(actor, names) {
  const handle = String(actor?.handle ?? '').toLowerCase()
  return actor?.kind === 'person' && names.includes(handle) ? handle : null
}

/** Who explicitly acknowledged the message with a check, by verified human login. */
async function acknowledgements(app, message, names) {
  const ids = new Set()
  for (const [emoji, actors] of Object.entries(message?.reactions ?? {})) {
    if (!CHECKS.has(emoji)) continue
    for (const actor of actors ?? []) ids.add(String(actor))
  }
  if (ids.size === 0) return new Map()
  const page = await app.actors({ id: [...ids] }).catch(() => [])
  const views = Array.isArray(page) ? page : page.actors
  const found = new Map()
  for (const actor of views ?? []) {
    const person = verifiedPerson(actor, names)
    if (person) found.set(person, 'person')
  }
  return found
}

/** The person's immediate entry for a message, or null: the entry is the proof that Board delivered it. */
async function entryOf(app, person, messageId) {
  const page = await app.threads({ channel: `bots/${person}`, label: ['kind=inbox'], limit: 50 })
  const root = page.threads.find((thread) => thread.message.labels?.kind === 'inbox' && thread.message.labels?.person === person && !thread.message.deleted)
  if (!root) return null
  const view = await app.thread(String(root.message.id)).catch(() => null)
  return (view?.replies ?? []).find((reply) => String(reply.labels?.source ?? '') === String(messageId) && IMMEDIATE.has(reply.labels?.via)) ?? null
}

/** Whether the person answered in the source thread after their entry arrived; someone else's answer never counts. */
function answered(view, person, names, since) {
  const at = new Date(since).getTime()
  return (view?.replies ?? []).some((reply) => verifiedPerson(reply.author, names) === person && new Date(reply.createdAt).getTime() >= at)
}

/**
 * The delivery state of one message, per recipient: `entregado` when Board created that person's
 * entry, `visto` when they acknowledged the original with a check, `resuelto` when they answered
 * in the source thread and their entry was closed. Router attribution awaits verified authorization. Ordered by nothing but
 * the person's name, and derived on every read, so a retry neither regresses nor duplicates it.
 */
export async function deliveryOf(app, message, { people }) {
  const names = [...people.values()].map((person) => person.name)
  const view = await app.thread(String(message.re ?? message.id)).catch(() => null)
  const original = [view?.message, ...(view?.replies ?? [])].find((found) => String(found?.id) === String(message.id)) ?? message
  const acknowledged = await acknowledgements(app, original, names)
  const recipients = []
  for (const person of names) {
    const entry = await entryOf(app, person, original.id)
    if (!entry) continue
    const closed = String(entry.labels?.state ?? '') === 'done'
    const resolved = closed && answered(view, person, names, entry.createdAt)
    const state = resolved ? 'resuelto' : acknowledged.has(person) ? 'visto' : 'entregado'
    recipients.push({ person, via: entry.labels.via, state, acknowledged_by: acknowledged.get(person) ?? null })
  }
  return { message: String(original.id), recipients }
}
