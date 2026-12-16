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
    blocks: { type: 'array', items: object }, task: { type: 'object', additionalProperties: true, properties: { readyTransition: { anyOf: [{ type: 'null' }, { type: 'object', required: ['cursor', 'stamp'], properties: { cursor: { type: 'string', pattern: '^(0|[1-9][0-9]*)$' }, stamp: string }, additionalProperties: false }] } } }, schedule: object, blind: { const: true },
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
const taskClaim = {
  type: 'object', description: 'Claim proof returned to its holder; token is a secret.',
  required: ['epoch', 'token', 'until'], properties: { epoch: { type: 'integer' }, token: string, until: string }, additionalProperties: true,
}
const taskResult = { type: 'object', required: ['task'], properties: { task: message }, additionalProperties: true }
const tasksResult = {
  type: 'object', required: ['tasks'], properties: { tasks: { type: 'array', items: message } }, additionalProperties: true,
}
const batchResult = {
  type: 'object', required: ['tasks'],
  properties: { tasks: { type: 'array', items: message }, mentions },
  additionalProperties: true,
}
const claimedReady = {
  anyOf: [
    {
      description: 'No ready task was there, after waiting as long as the request asked.',
      type: 'object', required: ['task'], properties: { task: { type: 'null' } }, additionalProperties: true,
    },
    {
      description: 'The task the claim took, and its claim proof.',
      type: 'object', required: ['task', 'claim'], properties: { task: message, claim: taskClaim }, additionalProperties: true,
    },
  ],
}
const summary = {
  type: 'object', required: ['message', 'replies', 'last'],
  properties: { message, replies: { type: 'integer' }, last: { anyOf: [message, { type: 'null' }] } },
}
const messagesPage = {
  type: 'object', description: 'One channel\'s messages across its threads, oldest first, and where the board is now.',
  required: ['messages', 'cursor'], properties: { messages: { type: 'array', items: message }, cursor: string },
}
const threadsPage = {
  type: 'object', description: 'Thread summaries by latest activity, the next cursor, and the `before` of the page before.',
  required: ['threads', 'cursor'],
  properties: { threads: { type: 'array', items: summary }, cursor: string, older: nullableString },
}
const threadView = {
  type: 'object', description: 'A thread\'s root, the replies read, the next cursor, and its pending schedules.',
  required: ['message', 'replies', 'cursor'],
  properties: {
    message, replies: { type: 'array', items: message }, cursor: string,
    schedules: { type: 'array', items: object, description: 'ScheduleView; shape depends on the schedule and its sends.' },
  },
  additionalProperties: true,
}
const compactMessage = {
  type: 'object',
  description: 'CompactMessageView: a message\'s identity, channel, revision, timestamps, labels and, on a task root, its state; no text, author, mentions, attachments, links or blocks.',
  required: ['id', 'channel', 'thread', 're', 'replyTo', 'labels', 'createdAt', 'editedAt', 'deleted', 'revision'],
  properties: {
    id: string, channel: string, thread: string, re: nullableString, replyTo: nullableString, labels: object,
    createdAt: string, editedAt: nullableString, deleted: { type: 'boolean' }, revision: { type: 'integer' },
    task: {
      type: 'object', description: 'The task\'s state, owner, assignee and block, where the root is a task.',
      required: ['state', 'owner', 'for', 'blocked'],
      properties: { state: { type: 'string' }, owner: string, for: nullableString, blocked: { type: ['object', 'null'], additionalProperties: true } },
      additionalProperties: true,
    },
  },
  additionalProperties: true,
}
const compactSummary = {
  type: 'object', required: ['message', 'replies', 'last'],
  properties: { message: compactMessage, replies: { type: 'integer' }, last: { anyOf: [compactMessage, { type: 'null' }] } },
  additionalProperties: true,
}
const compactThreadsPage = {
  type: 'object', description: 'A compact `GET /threads` page: the same rows and cursors, each root and latest message projected.',
  required: ['threads', 'cursor'],
  properties: { threads: { type: 'array', items: compactSummary }, cursor: string, older: nullableString },
  additionalProperties: true,
}
const compactThreadView = {
  type: 'object', description: 'A compact `GET /messages/{id}` answer: only the message the ID names and its position cursor, with no replies or schedules.',
  required: ['message', 'replies', 'cursor'],
  properties: { message: compactMessage, replies: { type: 'array', items: compactMessage }, cursor: string },
  additionalProperties: true,
}
const threadsPageView = {
  description: 'Without `view`, the legacy page; with `view=compact`, the same page projected. A board that refuses compact, as Vercel\'s does, answers 501 `not_supported` instead.',
  anyOf: [threadsPage, compactThreadsPage],
}
const threadViewView = {
  description: 'Without `view`, the legacy thread; with `view=compact`, only the named message and its position cursor. `after` and `limit` with `view=compact` are 400 `invalid_request`, and a board that refuses compact answers 501 `not_supported`.',
  anyOf: [threadView, compactThreadView],
}
const landed = { type: 'object', required: ['message'], properties: { message }, additionalProperties: true }
const okTrue = { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean', const: true } }, additionalProperties: true }
const edited = { ...okTrue, properties: { ...okTrue.properties, mentions }, additionalProperties: true }
const typingTargets = {
  type: 'object', description: 'The platform threads that now show typing: the ones that took it.',
  required: ['targets'], properties: { targets: { type: 'array', items: string } },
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
const via = {
  type: 'object', description: 'Who a profiled actor acts through.', required: ['name', 'environment'],
  properties: { name: string, environment: nullableString }, additionalProperties: true,
}
const me = {
  type: 'object', description: 'The caller this board verified: its actor, its principal, and what it may do.',
  required: ['actor', 'principal', 'kind', 'handle', 'name', 'avatar', 'profile', 'expiresAt', 'can'],
  properties: {
    actor: string, principal: string, kind: { type: 'string', enum: ['person', 'agent', 'deployment', 'workflow', 'external'] },
    handle: string, name: string, avatar: nullableString, profile: nullableString, via,
    expiresAt: nullableString,
    can: { type: 'object', description: 'The permissions of each channel pattern the caller may act on, implications included.', additionalProperties: { type: 'array', items: { type: 'string', enum: ['read', 'post', 'react', 'label', 'sync', 'manage'] } } },
  },
  additionalProperties: true,
}
const watcher = { type: 'object', required: ['tail'], properties: { tail: string }, additionalProperties: true }
const syncEntry = { type: 'object', required: ['key', 'platform'], properties: { key: string, platform: string }, additionalProperties: true }
const registration = {
  anyOf: [
    {
      description: 'A registration this board wakes at its own URL.',
      type: 'object', required: ['owner', 'watch', 'sync', 'hash', 'url'],
      properties: { owner: string, watch: { type: 'object', additionalProperties: watcher }, sync: { type: 'array', items: syncEntry }, hash: string, url: string },
      additionalProperties: true,
    },
    {
      description: 'A registration that pulls its matches, or that a board woken by path holds on its own project.',
      type: 'object', required: ['owner', 'watch', 'sync', 'hash', 'url'],
      properties: { owner: string, watch: { type: 'object', additionalProperties: watcher }, sync: { type: 'array', items: syncEntry }, hash: string, url: { type: 'null' }, path: string, branch: nullableString },
      additionalProperties: true,
    },
  ],
}
const common = {
  '401': failure('Authentication rejected.', [['unauthorized', 'No recognized credential.']]),
  '403': failure('Access denied.', [['forbidden', 'The caller lacks the required grant or permission.']]),
  '500': failure('Local server failure.', [['internal', 'Unexpected internal failure.'], ['no_store', 'The local SQLite store could not be opened.']]),
  '503': failure('Store temporarily unavailable.', [['unavailable', 'The store is unavailable or a conditional write could not settle.']]),
}
const ownership403 = failure('Access denied.', [['forbidden', 'The caller lacks the required grant or permission.'], ['task_not_owned', 'The task belongs to another principal and this caller may not change it.']])
const task404 = failure('The task is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.'], ['not_a_task', 'The message is not a task.']])
const headers400 = failure('Invalid headers.', [['invalid_profile', 'Invalid profile header.'], ['invalid_scope', 'Invalid or obsolete scope header.']])

// Grants and schema registry: the contents of principals, permissions and JSON Schema vary by record.
const grantsSchemaGrant = {
  type: 'object', required: ['id', 'principals', 'can', 'capped', 'by', 'at'],
  properties: { id: string, principals: { type: 'array', items: object }, can: object, capped: { type: 'boolean' }, by: nullableString, at: nullableString },
  additionalProperties: true,
}
const grantsSchemaView = {
  type: 'object', required: ['id', 'name', 'version', 'description', 'schema', 'builtIn', 'by', 'at'],
  properties: { id: string, name: string, version: { type: 'integer' }, description: nullableString, schema: object, builtIn: { type: 'boolean' }, by: nullableString, at: nullableString },
  additionalProperties: true,
}
const grantsSchemaList = { type: 'object', required: ['grants'], properties: { grants: { type: 'array', items: grantsSchemaGrant } } }
const grantsSchemaOne = { type: 'object', required: ['grant'], properties: { grant: grantsSchemaGrant } }
const grantsSchemaInvalid = [...common400, ['invalid_grant', 'The grant, principal or permissions are invalid.']] as const
const grantsSchemaLockout = failure('The grant change would lock out its caller.', [['grant_lockout', 'The change would leave the caller unable to manage grants.']])

// Schedules family: `POST /schedules`, `GET /schedules`, `POST /schedules/{id}/cancel`. Its constants are
// named by the family so no other family's block can collide with them.
const scheduleFamilyAuthor = {
  type: 'object', description: 'Who made or stopped it: its actor, its principal, and the profile it wrote as.',
  required: ['actor', 'principal', 'profile'],
  properties: { actor: string, principal: string, profile: nullableString },
}
const scheduleFamilyActor = {
  type: 'object', description: 'An actor as views show it; `via` appears only for an agent acting through a person.',
  required: ['kind', 'handle', 'name', 'avatar'],
  properties: {
    kind: { type: 'string', enum: ['person', 'agent', 'deployment', 'workflow', 'external'] },
    handle: string, name: string, avatar: nullableString, via, platform: string, verified: { const: true },
  },
  additionalProperties: true,
}
const scheduleFamilyAttachment = {
  type: 'object', required: ['id', 'name', 'type', 'size'],
  properties: { id: string, name: string, type: string, size: { type: 'integer', minimum: 0 } },
}
const scheduleFamilyStopped = {
  type: 'object',
  description: 'Who stopped it and why: a caller (`canceled`), its thread deleted, the middleware dropping its send, or its creator losing `post` there.',
  required: ['by', 'reason'],
  properties: { by: scheduleFamilyAuthor, reason: { type: 'string', enum: ['canceled', 'thread_deleted', 'dropped', 'revoked'] } },
  additionalProperties: true,
}
const scheduleFamilyView = {
  type: 'object',
  description:
    'ScheduleView; `state` is `pending` while a send is due, `done` once no send is left, and `canceled` once it was stopped, with `canceled` naming who and why. Text is blind where the caller may not read its channel: the list and the cancellation blind it, and creating one returns the text as written.',
  required: [
    'id', 'channel', 're', 'text', 'labels', 'noSync', 'attachments', 'first', 'every', 'until', 'times',
    'sent', 'next', 'last', 'state', 'canceled', 'by', 'author', 'createdAt',
  ],
  properties: {
    id: string, channel: string, re: nullableString, text: string,
    labels: { type: 'object', additionalProperties: string },
    noSync: { type: 'boolean' },
    attachments: { type: 'array', items: scheduleFamilyAttachment },
    first: string,
    every: { type: ['integer', 'null'], description: 'Milliseconds between sends; null when it sends once.' },
    until: nullableString,
    times: { type: ['integer', 'null'] },
    sent: { type: 'integer', minimum: 0 },
    next: { type: ['string', 'null'], description: 'When the next send is due; null once it is done or canceled.' },
    last: { type: ['string', 'null'], description: 'The last message it posted, by ref.' },
    state: { type: 'string', enum: ['pending', 'done', 'canceled'] },
    canceled: { ...scheduleFamilyStopped, type: ['object', 'null'] },
    by: scheduleFamilyAuthor,
    author: scheduleFamilyActor,
    createdAt: string,
  },
  additionalProperties: true,
}
const scheduleFamilyMade = {
  type: 'object', required: ['schedule'],
  properties: { schedule: scheduleFamilyView, mentions },
  additionalProperties: true,
}
const schedulesFamilyList = {
  type: 'object', required: ['schedules'],
  properties: { schedules: { type: 'array', items: scheduleFamilyView } },
  additionalProperties: true,
}
const scheduleFamilyCanceled = {
  type: 'object', required: ['schedule', 'canceled'],
  properties: { schedule: scheduleFamilyView, canceled: { type: 'boolean' } },
  additionalProperties: true,
}

// Attachments and avatars: success is the file itself, not a JSON document. The attachment's
// content type is whatever the board stored for it, so its success declares bytes only.
const attachmentView = {
  type: 'object',
  description: 'A stored attachment: its opaque ID and the name, type and size the board recorded.',
  required: ['id', 'name', 'type', 'size'],
  properties: { id: string, name: string, type: string, size: { type: 'integer', minimum: 0 } },
  additionalProperties: true,
}
const attachmentStored = {
  type: 'object', required: ['attachment'], properties: { attachment: attachmentView }, additionalProperties: true,
}
const attachmentBytes = {
  description: 'The attachment\'s stored bytes. Its content type is the one the board recorded, its size the stored one; types a browser cannot run show inline and everything else downloads.',
  headers: {
    'content-type': { description: 'The attachment\'s stored media type, or `application/octet-stream` when the stored value was not a media type.', schema: string },
    'content-length': { description: 'The stored size in bytes.', schema: string },
    'content-disposition': { description: '`inline` for images, video and plain text; `attachment` otherwise.', schema: string },
    'cache-control': { description: '`private, max-age=31536000, immutable`: an ID\'s bytes never change.', schema: string },
  },
  content: { '*/*': { schema: { type: 'string', format: 'binary' } } },
}
const avatarImage = {
  description: 'The agent\'s 128×128 SVG mark, served as `image/svg+xml`.',
  content: { 'image/svg+xml': { schema: { type: 'string' } } },
}
const uploadTicket = {
  type: 'object',
  description: 'Where to `PUT` a direct upload\'s bytes, the headers to send with them, and when the ticket stops taking them.',
  required: ['id', 'url', 'headers', 'expiresAt'],
  properties: { id: string, url: string, headers: { type: 'object', additionalProperties: string }, expiresAt: string },
  additionalProperties: true,
}
const uploadReceived = {
  type: 'object', description: 'The upload\'s bytes are in the store: the size it wrote.',
  required: ['size'], properties: { size: { type: 'integer', minimum: 0 } }, additionalProperties: true,
}
const noFiles501 = failure('This board keeps no files.', [['no_files', 'The board has no blob store for attachments.']])

const inboxEvent = {
  type: 'object', required: ['kind', 'thread'],
  properties: { kind: string, thread: string },
  additionalProperties: true,
  description: 'A platform event normalized at intake: `kind` (message, edited, deleted, reaction, lifecycle) decides the remaining fields.',
}
const inboxRaw = {
  description: 'The platform\'s own payload as the platform sent it; its shape belongs to that platform.',
}
const inboxEntry = {
  type: 'object', required: ['id', 'channel', 'createdAt', 'sync', 'event', 'raw'],
  properties: { id: string, channel: string, createdAt: string, sync: string, event: inboxEvent, raw: inboxRaw },
  additionalProperties: true,
  description: 'One raw platform event in a sync key\'s inbox, newest first.',
}
const inboxEntries = {
  type: 'object', required: ['events'], properties: { events: { type: 'array', items: inboxEntry } }, additionalProperties: true,
}
const inboxItem = {
  type: 'object', required: ['id', 'key', 'thread', 'lease', 'attempt', 'event', 'raw'],
  properties: { id: string, key: string, thread: string, lease: string, attempt: { type: 'integer', minimum: 0 }, event: inboxEvent, raw: inboxRaw },
  additionalProperties: true,
  description: 'A platform event leased to the caller until it acks, one platform thread at a time and in order.',
}
const inboxItems = {
  type: 'object', required: ['items'], properties: { items: { type: 'array', items: inboxItem } }, additionalProperties: true,
}
const inboxOk = {
  type: 'object', description: 'The pushed events were recorded, deduplicated by their platform IDs.', required: ['ok'],
  properties: { ok: { type: 'boolean', const: true } }, additionalProperties: true,
}
const inbox403 = failure('Access denied.', [['forbidden', 'The caller lacks `sync` everywhere, or is narrowed with x-board-can where sync\'s records are required.']])

const threadSync = {
  type: 'object', required: ['target', 'attached'],
  properties: { target: string, attached: { type: 'boolean' } },
}
const syncImportResult = {
  type: 'object', required: ['message'],
  properties: { message: nullableString, dropped: { type: 'array', items: string } },
}
const syncReceiptResult = {
  type: 'object', required: ['ok'],
  properties: { ok: { type: 'boolean', const: true }, attached: { type: 'boolean' } },
}

const sourceFile = { type: 'object', required: ['name', 'url'], properties: { name: string, url: nullableString } }
const sourceMessage = {
  type: 'object', required: ['id', 'thread', 'author', 'text', 'createdAt', 'replies', 'files'],
  properties: {
    id: string, thread: string, author: string, text: string, createdAt: nullableString,
    replies: { type: 'integer' }, files: { type: 'array', items: sourceFile },
  },
}
const sourceRead = {
  type: 'object', required: ['channel', 'name', 'thread', 'messages', 'more'],
  properties: {
    channel: string, name: nullableString, thread: nullableString,
    messages: { type: 'array', items: sourceMessage }, more: { type: 'boolean' }, next: nullableString,
  },
}
const sourceJoin = {
  type: 'object', required: ['channel', 'name', 'joined'],
  properties: { channel: string, name: nullableString, joined: { type: 'boolean' } },
}
const common403 = [['forbidden', 'The caller lacks the required grant or permission.']] as const
const source400 = [...common400, ['unsupported', 'This provider cannot be read or joined on demand.'], ['invalid_target', 'The target is not a channel, thread or link this provider recognizes.'], ['platform_error', 'The provider refused or failed the request for a reason the board reports as a platform error.']] as const
const sourceRead403 = [...common403, ['private_channel', 'The provider keeps that channel private.'], ['shared_channel', 'The channel belongs to another organization.'], ['not_in_channel', 'The provider\'s app is not in that channel.'], ['missing_scope', 'The provider\'s app lacks the scope the read needs.']] as const
const sourceJoin403 = [...common403, ['private_channel', 'The provider keeps that channel private.'], ['shared_channel', 'The channel belongs to another organization.'], ['join_disabled', 'The board did not opt in to joining channels.'], ['missing_scope', 'The provider\'s app lacks the scope joining needs.']] as const
const source404 = [['not_synced_here', 'The board does not run this sync entry: read or join it where its sync runs.'], ['channel_not_found', 'The provider has no such channel, thread or issue.']] as const
const provider502 = [['no_client', 'The provider has no client configured for this call.'], ['list_failed', 'The provider could not list its channels.'], ['internal_error', 'The provider reported an internal failure.'], ['fatal_error', 'The provider reported a fatal failure.'], ['service_unavailable', 'The provider is temporarily unavailable.'], ['request_timeout', 'The provider did not answer in time.']] as const
const directoryChannel = {
  type: 'object', required: ['path', 'lastIndex', 'messages', 'threads'],
  properties: { path: string, lastIndex: { type: 'integer' }, messages: { type: 'integer' }, threads: { type: 'integer' } },
  additionalProperties: true,
}
const directoryChannelCreated = (created: boolean) => ({
  type: 'object', required: ['channel', 'created'], properties: { channel: directoryChannel, created: { type: 'boolean', const: created } }, additionalProperties: true,
})
const directoryActor = {
  type: 'object', required: ['id', 'kind', 'handle', 'name', 'avatar'],
  properties: { id: string, kind: string, handle: string, name: string, avatar: nullableString, via, platform: string, verified: { const: true } },
  additionalProperties: true,
}

// Discovery, OpenAPI and feed family: GET /, GET /openapi.json and GET /events, whose success is a
// document or a stream rather than an object, plus the two routes only one deployment answers.
const discoveryRoot = {
  type: 'object', required: ['version', 'url', 'audience', 'team_id', 'project_id', 'sync'],
  properties: { version: string, url: string, audience: string, team_id: nullableString, project_id: nullableString, sync: { type: 'array', items: syncEntry } },
  additionalProperties: true,
}
const openapiDocument = {
  type: 'object', required: ['openapi', 'info', 'paths'],
  properties: { openapi: string, info: object, paths: object },
  additionalProperties: true,
  description: 'The OpenAPI document, with the paths the app publishes added to the board\'s own.',
}
const openapiFailure = {
  description: 'The mounted app could not build the document.',
  content: { 'application/json': { schema: {
    type: 'object', required: ['error'], properties: { error: { type: 'string', const: 'internal_error' } }, additionalProperties: true,
    description: 'The mounted app could not build the document.',
  } } },
}
const feedPage = {
  type: 'object', required: ['events', 'cursor'],
  properties: { events: { type: 'array', items: event }, cursor: string },
  additionalProperties: true,
  description: 'The feed\'s events after the cursor, or its newest when `last` asked, and the next cursor.',
}
const feedStream = {
  type: 'string',
  description: 'Server-sent events: `event: board` frames whose `data` is one feed event, plus `id:` cursor lines, a `: connected` comment and `: ping` keep-alives. The first page is read before the stream starts, so a bad cursor or a refusal answers the JSON error instead.',
}
const feedResponses = {
  description: 'The feed, as JSON or as a server-sent event stream when `Accept: text/event-stream` asks for it.',
  content: {
    'application/json': { schema: feedPage },
    'text/event-stream': { schema: feedStream },
  },
}
const wake404 = failure('This local backend serves no wake-up route.', [['not_found', 'No compiled local route answers POST /wake.']])


/** Only the inventoried operations have responses; all other routes remain unchanged. */
export const localResponses: Record<string, Record<string, unknown>> = {
  readSource: {
    '200': success('A platform channel or thread as its provider reads it; nothing is synced or stored.', sourceRead),
    '400': failure('Invalid read or headers.', source400),
    ...common,
    '403': failure('The caller or the provider refused the read.', sourceRead403),
    '404': failure('The sync entry or the platform location is absent.', source404),
    '429': failure('The provider rate-limited the read.', [['ratelimited', 'The provider asked the board to wait before reading again.']]),
    '502': failure('The provider failed the read.', provider502),
  },
  joinSource: {
    '200': success('The provider channel the app is in, and whether this request joined it.', sourceJoin),
    '400': failure('Invalid join or headers.', source400),
    ...common,
    '403': failure('The caller or the provider refused the join.', sourceJoin403),
    '404': failure('The sync entry or the platform location is absent.', source404),
    '429': failure('The provider rate-limited the join.', [['ratelimited', 'The provider asked the board to wait before joining again.']]),
    '502': failure('The provider failed the join.', provider502),
  },
  channels: {
    '200': success('Readable channels by path, the board cursor, and the next path when another page exists.', { type: 'object', required: ['channels', 'cursor', 'next'], properties: { channels: { type: 'array', items: directoryChannel }, cursor: string, next: nullableString } }),
    '400': failure('Invalid query or headers.', common400),
    ...common,
  },
  createChannel: {
    '200': success('The channel already existed.', directoryChannelCreated(false)),
    '201': success('The channel was created.', directoryChannelCreated(true)),
    '400': failure('Invalid channel or headers.', common400),
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller lacks `read` or `post` on the channel.']]),
  },
  // Sync lookup family: these records expose only copies the caller may sync.
  syncFind: {
    '200': success('The board thread and message found, each null when not found or not available to this sync.', { type: 'object', required: ['thread', 'message'], properties: { thread: nullableString, message: nullableString } }),
    '400': failure('Invalid query or headers.', common400),
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller has no `sync` permission in any channel.']]),
  },
  syncCopies: {
    '200': success('Copies by board message and target, limited to the caller’s sync.', { type: 'object', required: ['copies'], properties: { copies: { type: 'object', additionalProperties: { type: 'object', additionalProperties: object } } } }),
    '400': failure('Invalid query or headers.', common400),
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller has no `sync` permission in any channel.']]),
  },
  syncThread: {
    '200': success('The synced thread, its root, channel, targets and external mappings.', { type: 'object', required: ['thread', 'root', 'channel', 'targets', 'external'], properties: { thread: string, root: string, channel: string, targets: { type: 'array', items: string }, external: object } }),
    '400': headers400,
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller has no `sync` permission in any channel.']]),
    '404': failure('The synced thread is absent or unavailable to this sync.', [['thread_not_found', 'No thread available to this sync.']]),
  },
  synced: {
    '200': success('The platform targets and the copies recorded for this message.', { type: 'object', required: ['targets'], properties: { targets: { type: 'array', items: { type: 'object', required: ['target', 'key', 'thread', 'message', 'url', 'undelivered'], properties: { target: string, key: string, thread: nullableString, message: nullableString, url: nullableString, undelivered: nullableString } } } } }),
    '400': headers400,
    ...common,
    '404': failure('The message is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.']]),
  },
  sync: {
    '200': success('The resolved target, and whether the thread took it now.', threadSync),
    '400': failure('Invalid sync request or headers.', common400),
    ...common,
    '403': failure('Access denied.', [['forbidden', "The caller lacks `sync` in the thread's channel, or is narrowed with x-board-can."]]),
    '404': failure('The message is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.']]),
    '409': failure('The target belongs to another thread already.', [['already_synced', 'The platform thread is synced with another board thread.']]),
  },
  syncImport: {
    '200': success('The message the import wrote or changed, null when none or when the middleware dropped it, and what it answered.', syncImportResult),
    '400': failure('Invalid import or headers.', [...common400, ['text_too_long', 'Message text exceeds the limit.'], ['reserved_label', 'A board-owned label was supplied.'], ['invalid_block', 'A structured block is malformed or fails its schema.'], ['schema_not_found', 'A structured block names an unknown schema.'], ['invalid_after', 'The after reference is invalid for this import.'], ['message_deleted', 'The message was deleted.']]),
    ...common,
    '403': failure('The caller cannot import here.', [['forbidden', 'The caller lacks `sync`, is narrowed with x-board-can, or speaks for a user or source it does not sync.']]),
    '404': failure('A referenced message or attachment is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.'], ['attachment_not_found', 'An attachment is absent or unavailable to the caller.']]),
    '409': failure('The import conflicts with current state.', [['duplicate_id', 'The write ID already belongs to a different write.'], ['already_synced', 'A platform thread or message is synced with another board thread or message.'], ['not_synced', 'The platform thread is not synced with this board thread.'], ['revision_conflict', 'The message changed since the given revision.'], ['label_conflict', "A label is not the value the write's `if` named."], ['newer_message', 'A newer message exists after the supplied precondition.']]),
  },
  syncReceipt: {
    '200': success('The receipt was recorded; attached says whether a thread target was new.', syncReceiptResult),
    '400': failure('Invalid receipt or headers.', [...common400, ['not_a_target', "The message's thread does not sync with the receipt's target."]]),
    ...common,
    '403': failure('The caller cannot record it.', [['forbidden', "The caller lacks `sync` in the message's channel, is narrowed with x-board-can, or does not sync the target's key."]]),
    '404': failure('The message is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.']]),
    '409': failure('The receipt conflicts with current state.', [['already_synced', 'A platform thread or message is synced with another board thread or message.']]),
  },
  inbox: {
    '200': success('The sync key\'s raw platform events, newest first: the caller\'s own, and the board\'s where it may sync everywhere.', inboxEntries),
    '400': failure('Invalid query or headers.', common400),
    ...common,
    '403': inbox403,
  },
  inboxNext: {
    '200': success('The next inbox events leased to the caller, one platform thread at a time and in order; empty for a sync that runs here.', inboxItems),
    '400': failure('Invalid query or headers.', common400),
    ...common,
    '403': inbox403,
  },
  inboxPush: {
    '200': success('The pushed platform events were recorded, each deduplicated by its platform ID.', inboxOk),
    '400': failure('Invalid push or headers.', common400),
    ...common,
    '403': inbox403,
  },
  // Grants and schemas: local trust and schema registry only.
  grants: {
    '200': success('The grants visible to a caller permitted to list them.', grantsSchemaList),
    '400': headers400, ...common,
  },
  explain: {
    '200': success('The decision for the channel; grants are omitted from the array when the caller cannot list them.', {
      type: 'object', required: ['channel', 'pattern', 'over', 'level', 'grants', 'capped', 'can'],
      properties: { channel: string, pattern: nullableString, over: { type: 'array', items: string }, level: { type: ['string', 'null'], enum: ['principal', 'group', 'everyone', null] }, grants: { type: 'array', items: grantsSchemaGrant }, capped: { type: 'null' }, can: { type: 'array', items: string } },
    }),
    '400': failure('Invalid query or headers.', common400), ...common,
  },
  createGrant: {
    '200': success('The grant made.', grantsSchemaOne),
    '400': failure('Invalid grant or headers.', grantsSchemaInvalid), ...common, '409': grantsSchemaLockout,
  },
  createGrants: {
    '200': success('The grants made together, in request order.', grantsSchemaList),
    '400': failure('Invalid grants or headers.', grantsSchemaInvalid), ...common, '409': grantsSchemaLockout,
  },
  updateGrant: {
    '200': success('The grant after the change.', grantsSchemaOne),
    '400': failure('Invalid change or headers.', [...grantsSchemaInvalid, ['not_in_grant', 'A principal to remove is not in the grant.'], ['grant_empty', 'The change would leave the grant without principals.']]),
    ...common, '404': failure('Grant not found.', [['grant_not_found', 'A caller allowed to list grants requested an absent grant.']]), '409': grantsSchemaLockout,
  },
  revokeGrant: {
    '200': success('Whether a grant was revoked; false when it was absent and the caller may list grants.', { type: 'object', required: ['revoked'], properties: { revoked: { type: 'boolean' } } }),
    '400': failure('Invalid request or headers.', common400), ...common, '409': grantsSchemaLockout,
  },
  schemas: {
    '200': success('Built-in and registered schema versions.', { type: 'object', required: ['schemas'], properties: { schemas: { type: 'array', items: grantsSchemaView } } }),
    '400': headers400, ...common,
  },
  schema: {
    '200': success('The requested schema version.', { type: 'object', required: ['schema'], properties: { schema: grantsSchemaView } }),
    '400': failure('Invalid schema ID or headers.', [...common400, ['invalid_schema_id', 'The ID is not a schema name and version.']]), ...common,
    '404': failure('Schema not found.', [['schema_not_found', 'No schema has this ID.']]),
  },
  createSchema: {
    '200': success('The registered version and whether this request created it.', { type: 'object', required: ['schema', 'created'], properties: { schema: grantsSchemaView, created: { type: 'boolean' } } }),
    '400': failure('Invalid schema or headers.', [...common400, ['invalid_schema', 'The schema definition is invalid.'], ['too_many_schemas', 'The registry has reached its version limit.']]), ...common,
    '409': failure('The schema cannot be registered under this ID.', [['reserved_schema', 'The name belongs to a built-in schema.'], ['schema_immutable', 'The version exists with a different definition or description.']]),
  },
  me: {
    '200': success('The caller this board verified, and what it may do.', me),
    '400': failure('Invalid query or headers.', common400),
    ...common,
  },
  watchers: {
    '200': success('Every registration for a caller that may manage everywhere, otherwise only the caller\'s own.', { type: 'object', required: ['watchers'], properties: { watchers: { type: 'array', items: registration } } }),
    '400': failure('Invalid headers.', [['invalid_profile', 'Invalid profile header.'], ['invalid_scope', 'Invalid or obsolete scope header.']]),
    ...common,
  },
  register: {
    '200': success('The registration as this board now holds it, unchanged by a repeat that changes nothing.', registration),
    '400': failure('Invalid registration.', [...common400, ['too_many_watchers', 'A registration holds more watchers than this board keeps.'], ['bad_watcher', 'A watcher ID or its spec is malformed.']]),
    ...common,
    '409': failure('The registration conflicts with current state.', [['sync_key_taken', 'A sync entry names a key this board\'s own sync holds.']]),
    '501': failure('This board wakes nothing.', [['no_wake_by_path', 'A wake-by-path registration is refused: pull the matches instead.'], ['no_wake_by_url', 'A wake-by-url registration is refused: pull the matches instead.']]),
  },
  post: {
    '201': success('Message posted, including an idempotent retry.', { type: 'object', required: ['message'], properties: { message, mentions }, additionalProperties: true }),
    '400': failure('Invalid post.', [...common400, ['invalid_front', 'A new root marked front lacks non-empty project or coordinator labels.'], ['text_too_long', 'Message text exceeds the limit.'], ['reserved_label', 'A board-owned label was supplied.'], ['invalid_block', 'A structured block is malformed or fails its schema.'], ['schema_not_found', 'A structured block names an unknown schema.'], ['invalid_after', 'The after reference is invalid for this post.']]),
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
  createTask: {
    '201': success('Task created or adopted; claim appears only when this request holds its proof.', { type: 'object', required: ['task'], properties: { task: message, claim: taskClaim, mentions }, additionalProperties: true }),
    '400': failure('Invalid task or headers.', [...common400, ['invalid_front', 'A new root marked front lacks non-empty project or coordinator labels.'], ['text_too_long', 'Message text exceeds the limit.'], ['reserved_label', 'A board-owned label was supplied.'], ['invalid_block', 'A structured block is malformed or fails its schema.'], ['schema_not_found', 'A structured block names an unknown schema.'], ['invalid_needs', 'A prerequisite is invalid, hidden or canceled.'], ['message_deleted', 'The adopted message was deleted.']]),
    ...common,
    '404': failure('A referenced resource is absent or hidden.', [['message_not_found', 'The adopted message is absent or unreadable.'], ['attachment_not_found', 'An attachment is absent or unavailable to the caller.']]),
    '409': failure('The task conflicts with current state.', [['duplicate_id', 'The write ID belongs to a different write.'], ['already_a_task', 'The adopted root is already a task.'], ['task_waiting', 'A task with unfinished prerequisites cannot start claimed.'], ['task_assigned', 'A task assigned to another actor cannot start claimed.']]),
  },
  createTasks: {
    '201': success('The batch, all of its tasks made in one write, with the mentions it resolved.', batchResult),
    '400': failure('Invalid batch or headers.', [...common400, ['invalid_front', 'A new root marked front lacks non-empty project or coordinator labels; no task is made.'], ['batch_too_large', 'The batch has more tasks than this board makes in one write: send it in parts.'], ['text_too_long', 'Message text exceeds the limit.'], ['reserved_label', 'A board-owned label was supplied.'], ['invalid_block', 'A structured block is malformed or fails its schema.'], ['schema_not_found', 'A structured block names an unknown schema.'], ['invalid_needs', 'A key is repeated or missing, or tasks of the batch would wait for each other.']]),
    ...common,
    '404': failure('A referenced attachment is absent or hidden.', [['attachment_not_found', 'An attachment is absent or unavailable to the caller.']]),
    '409': failure('The batch conflicts with current state.', [['duplicate_id', 'The batch id already identifies a different request or write.']]),
  },
  createdTasks: {
    '200': success('The caller\'s batch under that id, its tasks as they are now.', tasksResult),
    '400': failure('Invalid query or headers.', common400),
    ...common,
    '404': failure('No batch of the caller landed under that id.', [['batch_not_found', 'No batch of the caller is under that id.']]),
    '409': failure('The batch under that id was made for another request.', [['duplicate_id', 'The id already identifies a different request or write.']]),
  },
  claimReadyTask: {
    '200': success('The oldest ready task the claim took, or no task after the wait.', claimedReady),
    '400': failure('Invalid claim or headers.', [...common400, ['invalid_from', 'A claim owner is named by handle; name it by its principal ID.']]),
    ...common,
  },
  failTask: {
    '200': success('The failed task.', taskResult),
    '400': failure('Invalid failure or headers.', common400),
    ...common,
    '404': task404,
    '409': failure('The claim is no longer valid.', [['claim_lost', 'The proof is stale, incorrect or expired.']]),
  },
  blockTask: {
    '200': success('The held task.', taskResult),
    '400': failure('Invalid hold or headers.', common400),
    ...common,
    '403': ownership403,
    '404': task404,
    '409': failure('The task cannot be held.', [['claim_lost', 'The proof is stale, incorrect or expired.'], ['task_claimed', 'A live claim holds the task.'], ['task_blocked', 'The task is held already.'], ['task_finished', 'The task is finished.']]),
  },
  unblockTask: {
    '200': success('The task after the hold was lifted, or as it was when it was not held.', taskResult),
    '400': headers400,
    ...common,
    '403': ownership403,
    '404': task404,
    '409': failure('The task is finished.', [['task_finished', 'The task is completed, failed or canceled.']]),
  },
  reopenTask: {
    '200': success('The failed task made ready again, or the open task as it was.', taskResult),
    '400': headers400,
    ...common,
    '403': ownership403,
    '404': task404,
    '409': failure('The task cannot be reopened.', [['task_finished', 'The task is completed or canceled.']]),
  },
  assignTask: {
    '200': success('The task as assigned.', taskResult),
    '400': failure('Invalid assignment or headers.', common400),
    ...common,
    '403': ownership403,
    '404': task404,
    '409': failure('The task cannot be assigned.', [['task_finished', 'The task is finished.']]),
  },
  setTaskNeeds: {
    '200': success('The task with what it waits for now.', taskResult),
    '400': failure('Invalid prerequisites or headers.', [...common400, ['invalid_needs', 'A prerequisite is not a task, is hidden or canceled, or would make the task wait for itself.']]),
    ...common,
    '403': ownership403,
    '404': task404,
    '409': failure('The task cannot change what it waits for.', [['task_claimed', 'A live claim holds the task.'], ['task_finished', 'The task is finished.']]),
  },
  cancelTask: {
    '200': success('The canceled task.', taskResult),
    '400': failure('Invalid cancellation or headers.', common400),
    ...common,
    '403': ownership403,
    '404': task404,
    '409': failure('The task cannot be canceled.', [['task_finished', 'The task is completed or canceled.']]),
  },
  claimTask: {
    '200': success('The task and its claim proof, including a retry with its current token.', { type: 'object', required: ['task', 'claim'], properties: { task: message, claim: taskClaim }, additionalProperties: true }),
    '400': failure('Invalid task claim or headers.', common400),
    ...common,
    '404': failure('The task is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.'], ['not_a_task', 'The message is not a task.']]),
    '409': failure('The task cannot be claimed.', [['task_waiting', 'The task waits for prerequisites.'], ['task_blocked', 'The task is held for a person.'], ['task_finished', 'The task is finished.'], ['task_assigned', 'The task is assigned to another actor.'], ['task_claimed', 'A live claim already holds the task.']]),
  },
  renewTask: {
    '200': success('The task and the renewed lease end.', { type: 'object', required: ['task', 'until'], properties: { task: message, until: string }, additionalProperties: true }),
    '400': failure('Invalid renewal or headers.', common400),
    ...common,
    '404': failure('The task is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.'], ['not_a_task', 'The message is not a task.']]),
    '409': failure('The claim is no longer valid.', [['claim_lost', 'The proof is stale, incorrect or expired.']]),
  },
  releaseTask: {
    '200': success('The released task.', taskResult),
    '400': failure('Invalid release or headers.', common400),
    ...common,
    '404': failure('The task is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.'], ['not_a_task', 'The message is not a task.']]),
    '409': failure('The claim is no longer valid.', [['claim_lost', 'The proof is stale, incorrect or expired.']]),
  },
  completeTask: {
    '200': success('The completed task.', taskResult),
    '400': failure('Invalid completion or headers.', common400),
    ...common,
    '404': failure('The task is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.'], ['not_a_task', 'The message is not a task.']]),
    '409': failure('The claim is no longer valid.', [['claim_lost', 'The proof is stale, incorrect or expired.']]),
  },
  tasks: {
    '200': success('Visible task summaries and the next cursor.', { type: 'object', required: ['tasks', 'cursor'], properties: { tasks: { type: 'array', items: summary }, cursor: string } }),
    '400': failure('Invalid query or headers.', [...common400, ['invalid_cursor', 'The after value is not a cursor or message ID on this board.']]),
    ...common,
  },
  channelMessages: {
    '200': success('One channel\'s messages, oldest first, and where the board is now.', messagesPage),
    '400': failure('Invalid query or headers.', [...common400, ['invalid_cursor', 'The after value is not a cursor or message ID on this board.']]),
    ...common,
  },
  threads: {
    '200': success('Thread summaries by latest activity, and the cursors that page around them; `view=compact` projects each root and latest message.', threadsPageView),
    '400': failure('Invalid query or headers.', [...common400, ['invalid_cursor', 'The before or after value is not a page or cursor on this board.']]),
    ...common,
  },
  message: {
    '200': success('The message\'s thread: its root, the replies read and its pending schedules. With `view=compact`, only the named message and its position cursor.', threadViewView),
    '400': failure('Invalid query or headers; a compact read takes no `after` or `limit`.', common400),
    ...common,
    '404': failure('The message is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.']]),
  },
  posted: {
    '200': success('The caller\'s own post, as it landed.', landed),
    ...common,
    '404': failure('No post of this caller has that ID.', [['post_not_found', 'No post of the caller has that client ID.']]),
  },
  edit: {
    '200': success('The message was edited; mentions appear only when the text typed any.', edited),
    '400': failure('Invalid edit or headers.', [...common400, ['text_too_long', 'Message text exceeds the limit.'], ['message_deleted', 'The message was deleted.']]),
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller is not the message\'s author, or lacks `post` in its channel.']]),
    '404': failure('The message is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.']]),
    '409': failure('The message changed since it was read.', [['revision_conflict', 'The message was edited or deleted since the given revision.']]),
  },
  delete: {
    '200': success('The message was deleted; deleting it again changes nothing.', okTrue),
    '400': failure('Invalid delete or headers.', common400),
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller is not the message\'s author, or lacks `post` in its channel.']]),
    '404': failure('The message is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.']]),
    '409': failure('The message changed since it was read.', [['revision_conflict', 'The message was edited or deleted since the given revision.']]),
  },
  react: {
    '200': success('The reaction was added or removed.', okTrue),
    '400': failure('Invalid reaction or headers.', [...common400, ['message_deleted', 'The message was deleted.']]),
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller lacks `react` in the message\'s channel.']]),
    '404': failure('The message is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.']]),
  },
  label: {
    '200': success('The labels were set or unset.', okTrue),
    '400': failure('Invalid label write or headers.', [...common400, ['message_deleted', 'The message was deleted.']]),
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller lacks `label` in the message\'s channel.']]),
    '404': failure('The message is absent or hidden.', [['message_not_found', 'The message is absent or unreadable.']]),
    '409': failure('A label is not as the write required.', [['label_conflict', 'A label is not the value the write\'s `if` named.']]),
  },
  typing: {
    '200': success('The platform threads that now show typing.', typingTargets),
    '400': failure('Invalid typing request or headers.', common400),
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller lacks `post` in the message\'s channel.']]),
    '404': failure('The message is absent or hidden.', [['message_not_found', 'The message is absent, deleted or unreadable.']]),
  },
  linked: {
    '200': success('The thread of the board message that platform link names.', threadView),
    '400': failure('Invalid query or headers.', common400),
    ...common,
    '404': failure('No readable board message answers that link.', [['message_not_found', 'The board did not sync that link, or the caller cannot read it.']]),
  },
  // Schedules family: a message posted later, the caller's schedules, and stopping one.
  schedule: {
    '201': success('The schedule as it now stands, with the mentions its text resolved when it typed any.', scheduleFamilyMade),
    '400': failure('Invalid schedule or headers.', [...common400, ['text_too_long', 'Message text exceeds the limit.'], ['reserved_label', 'A board-owned label was supplied.'], ['invalid_block', 'A structured block is malformed or fails its schema.'], ['schema_not_found', 'A structured block names an unknown schema.']]),
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller cannot post, or label, where the schedule would send.']]),
    '404': failure('A referenced resource is absent or hidden.', [['message_not_found', 'The thread a reply would land in is absent or unreadable.'], ['attachment_not_found', 'An attachment is absent or unavailable to the caller.']]),
    '501': failure('This board cannot send later.', [['no_scheduler', 'A board without a scheduler keeps no schedule.']]),
  },
  schedules: {
    '200': success('The schedules the caller may see, oldest first: pending ones unless `all` asks for the rest too.', schedulesFamilyList),
    '400': failure('Invalid query or headers.', common400),
    ...common,
    '404': failure('The thread named by `re` is absent or hidden.', [['message_not_found', 'The message whose thread to list is absent or unreadable.']]),
  },
  cancelSchedule: {
    '200': success('The schedule as it now stands; `canceled` is false when it was done or canceled already.', scheduleFamilyCanceled),
    '400': headers400,
    ...common,
    '403': failure('Access denied.', [['forbidden', 'The caller neither made the schedule while it could post there, nor may manage its channel, though it can read it.']]),
    '404': failure('No schedule of that ID is visible to the caller.', [['schedule_not_found', 'The schedule is absent, or its channel is unreadable to the caller.']]),
  },
  // Attachments and avatars family. Their success is a file, not JSON: see `attachmentBytes`
  // and `avatarImage`, which no JSON-variant compiler can project as a union of error objects.
  avatar: {
    '200': avatarImage,
    '404': failure('The name is not one of the board\'s agents.', [['not_found', 'No avatar is served for that name.']]),
  },
  attachment: {
    '200': attachmentBytes,
    '401': common['401'],
    '404': failure('The attachment is absent or the caller may not read it.', [['attachment_not_found', 'No attachment has that ID, or none of its messages is readable by the caller.']]),
    '500': common['500'],
    '501': noFiles501,
    '503': common['503'],
  },
  upload: {
    '201': success('The file as the board stored it, with its ID, name, type and size.', attachmentStored),
    '400': failure('Invalid upload.', [['invalid_request', 'The file is empty, or `x-board-filename` is not URI-encoded.']]),
    '401': common['401'],
    '403': failure('Access denied.', [['forbidden', 'The caller cannot post or sync anywhere, so it cannot upload.']]),
    '413': failure('The file is too large.', [['too_large', 'Attachments are at most 4 MB in one request.']]),
    '500': common['500'],
    '501': noFiles501,
    '503': common['503'],
  },
  uploadStart: {
    '200': success('A direct upload ticket: its ID, where to PUT the bytes, the headers, and its deadline.', uploadTicket),
    '400': failure('Invalid upload start.', [['invalid_request', 'The declared size, name, type or SHA-256 is malformed.']]),
    '401': common['401'],
    '403': failure('Access denied.', [['forbidden', 'The caller cannot post or sync anywhere, so it cannot upload.']]),
    '500': common['500'],
    '501': failure('This board takes no direct uploads.', [['no_files', 'The board has no blob store for attachments.'], ['no_direct_uploads', 'The blob store cannot sign a URL for direct uploads.']]),
    '503': common['503'],
  },
  uploadFinish: {
    '201': success('The direct upload recorded as an attachment, with its ID, name, type and size.', attachmentStored),
    '400': failure('The store does not hold the size the upload declared.', [['size_mismatch', 'The stored size differs from the one the upload start declared.']]),
    '401': common['401'],
    '404': failure('No upload of the caller has that ID.', [['upload_not_found', 'No ticket of the caller has that ID, or it was already finished for another caller.']]),
    '409': failure('The upload has no bytes yet.', [['not_uploaded', 'Nothing was PUT to the ticket\'s URL.']]),
    '410': failure('The ticket is past its deadline.', [['upload_expired', 'The upload expired before it was finished: start it again.']]),
    '500': common['500'],
    '501': failure('This board takes no files or no direct uploads.', [['no_files', 'The board has no blob store for attachments.'], ['no_direct_uploads', 'The blob store cannot sign a URL for direct uploads.']]),
    '503': common['503'],
  },
  uploadBytes: {
    '201': success('The bytes are in the store.', uploadReceived),
    '400': failure('The PUT does not match its ticket.', [['invalid_request', 'The PUT carries no body.'], ['bad_upload_ticket', 'The ticket has no usable deadline.'], ['size_mismatch', 'The request or the bytes differ from the size the ticket declared.'], ['checksum_mismatch', 'The bytes are not the SHA-256 the ticket declared.']]),
    '401': common['401'],
    '404': failure('No upload of the caller has that ID.', [['upload_not_found', 'No ticket of the caller has that ID.']]),
    '409': failure('The ticket cannot take these bytes.', [['upload_in_progress', 'Another request is already writing this file.'], ['upload_exists', 'The ticket already has its bytes.']]),
    '410': failure('The ticket is past its deadline.', [['upload_expired', 'The upload URL expired: start the upload again.']]),
    '413': failure('The ticket takes fewer bytes.', [['too_large', 'The body is larger than the size the ticket declared.']]),
    '500': common['500'],
    '501': failure('This board takes no files or no direct uploads.', [['no_files', 'The board has no blob store for attachments.'], ['no_direct_uploads', 'The blob store cannot sign a URL for direct uploads.']]),
    '503': common['503'],
  },
  // Discovery and directory family. Discovery is public: no caller is verified before it, so it
  // declares no 401 or 403. The inspector redirect at the exact origin root is outside the API mount.
  discovery: {
    '200': success('Public discovery at the board address: who the board is to this request, the project tokens are minted for, and the sync entries accounts link on.', discoveryRoot),
    '500': failure('Local server failure.', [['internal', 'Unexpected internal failure.'], ['no_store', 'The local SQLite store could not be opened.']]),
    '503': common['503'],
  },
  actors: {
    '200': success('Visible actors and the board cursor. A caller that does not read every channel sees those it saw, was mentioned by or acted with, and itself.', { type: 'object', required: ['actors', 'cursor'], properties: { actors: { type: 'array', items: directoryActor }, cursor: string } }),
    '400': failure('Invalid query or headers.', common400),
    ...common,
  },
  openapi: {
    '200': success('The OpenAPI document this board serves, with the paths the mounted app publishes added to the board\'s own.', openapiDocument),
    '500': openapiFailure,
  },
  events: {
    '200': feedResponses,
    '400': failure('Invalid query or headers.', [...common400, ['invalid_cursor', 'The after value is not a cursor or message ID on this board.']]),
    ...common,
  },
  // This local backend compiles no /wake route (its own routes are empty), so its real answer is a
  // 404 before any caller is verified. A board on http() serves /wake from its backend instead
  // (200 { ran } or 202 with no body), which this local contract does not claim.
  wake: {
    '404': wake404,
  },
  // The API mount's packaged app configures no sync entries or webhook providers.
  webhook: {
    '404': failure('No sync entry has that key, which is every key of the packaged app.', [['not_found', 'No sync entry named that key on this board.']]),
  },
}
