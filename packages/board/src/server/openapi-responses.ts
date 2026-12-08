// Response contracts for the self-hosted local backend. Dynamic event payloads and embedded
// message details remain open: their shape depends on the event, history and visibility.
const string = { type: 'string' }
const object = { type: 'object', additionalProperties: true }
const nullableString = { type: ['string', 'null'] }
const message = {
  type: 'object',
  description: 'MessageView; optional task, schedule and blind fields depend on the message and its history.',
  required: ['id', 'channel', 'text', 're', 'replyTo', 'thread', 'labels', 'reactions', 'by', 'noSync', 'origin', 'from', 'createdAt', 'editedAt', 'deleted', 'undelivered', 'attachments', 'links', 'version', 'revision', 'author', 'blocks'],
  properties: {
    id: string, channel: string, text: string, re: nullableString, replyTo: nullableString, thread: string,
    labels: object, reactions: object, by: object, noSync: { type: 'boolean' }, origin: { type: ['object', 'null'], additionalProperties: true },
    from: nullableString, createdAt: string, editedAt: nullableString, deleted: { type: 'boolean' }, undelivered: object,
    attachments: { type: 'array', items: object }, links: { type: 'array', items: object },
    version: { type: 'integer' }, revision: { type: 'integer' }, author: { type: ['object', 'null'], additionalProperties: true },
    blocks: { type: 'array', items: object }, task: object, schedule: object, blind: { const: true },
  },
  additionalProperties: true,
}
const actor = { type: 'object', required: ['id', 'handle', 'name'], properties: { id: string, handle: string, name: string } }
const mentions = {
  type: 'array', items: { type: 'object', required: ['written', 'actor', 'candidates'], properties: {
    written: string, actor: { anyOf: [actor, { type: 'null' }] }, candidates: { type: 'array', items: actor },
  } },
}
const event = {
  type: 'object', required: ['cursor', 'type', 'createdAt', 'payload'],
  properties: { cursor: string, type: string, createdAt: string, payload: object, message, actor: object },
  additionalProperties: true,
  description: 'Payload varies by event type; message and actor appear only when available and visible.',
}
const match = {
  type: 'object', required: ['id', 'watcher', 'thread', 'lease', 'attempt', 'event'],
  properties: { id: string, watcher: string, thread: string, lease: string, attempt: { type: 'integer' }, lease_remaining_ms: { type: 'integer', minimum: 0 }, event },
  additionalProperties: true,
}
const summary = {
  type: 'object', required: ['message', 'replies', 'last'],
  properties: { message, replies: { type: 'integer' }, last: { anyOf: [message, { type: 'null' }] } },
}
const success = (description: string, schema: object) => ({ description, content: { 'application/json': { schema } } })
const failure = (description: string, variants: readonly (readonly [string, string])[]) => ({
  description,
  content: { 'application/json': { schema: { anyOf: variants.map(([code, why]) => ({
    description: why, type: 'object', required: ['error'], properties: {
      error: { type: 'object', required: ['code'], properties: { code: { type: 'string', const: code }, message: string, hint: string }, additionalProperties: true },
    }, additionalProperties: true,
  })) } } },
})
const common400 = [
  ['invalid_request', 'Invalid JSON, input or request shape.'],
  ['invalid_profile', 'Invalid profile header.'],
  ['invalid_scope', 'Invalid or obsolete scope header.'],
] as const
const common = {
  '401': failure('Authentication rejected.', [['unauthorized', 'No recognized credential.']]),
  '403': failure('Access denied.', [['forbidden', 'The caller lacks the required grant or permission.']]),
  '500': failure('Local server failure.', [['internal', 'Unexpected internal failure.'], ['no_store', 'The local SQLite store could not be opened.']]),
  '503': failure('Store temporarily unavailable.', [['unavailable', 'The store is unavailable or a conditional write could not settle.']]),
}

/** Only the three inventoried operations have responses; all other routes remain unchanged. */
export const localResponses: Record<string, Record<string, unknown>> = {
  post: {
    '201': success('Message posted, including an idempotent retry.', { type: 'object', required: ['message'], properties: { message, mentions }, additionalProperties: true }),
    '400': failure('Invalid post.', [...common400, ['text_too_long', 'Message text exceeds the limit.'], ['reserved_label', 'A board-owned label was supplied.'], ['invalid_block', 'A structured block is malformed or fails its schema.'], ['schema_not_found', 'A structured block names an unknown schema.'], ['invalid_after', 'The after reference is invalid for this post.']]),
    ...common,
    '404': failure('A referenced resource is absent or hidden.', [['message_not_found', 'The reply target is absent or unreadable.'], ['attachment_not_found', 'An attachment is absent or unavailable to the caller.']]),
    '409': failure('The post conflicts with current state.', [['duplicate_id', 'The write ID already belongs to a different write.'], ['idempotency_key_reused', 'The same idempotency key already identifies a post with different effective content.'], ['newer_message', 'A newer message exists after the supplied precondition.'], ['already_synced', 'A sync target is already attached elsewhere.']]),
  },
  matches: {
    '200': success('Leased matches, or an empty array after the wait.', { type: 'object', required: ['matches'], properties: { matches: { type: 'array', items: match } } }),
    '400': failure('Invalid query or headers.', common400),
    ...common,
    '404': failure('No watcher registration.', [['no_registration', 'The principal has no registration on this board.']]),
  },
  tasks: {
    '200': success('Visible task summaries and the next cursor.', { type: 'object', required: ['tasks', 'cursor'], properties: { tasks: { type: 'array', items: summary }, cursor: string } }),
    '400': failure('Invalid query or headers.', [...common400, ['invalid_cursor', 'The after value is not a cursor or message ID on this board.']]),
    ...common,
  },
}
