// Board's own tool list (MCP), for a generic connector: it offers what Board publishes here and
// needs no code for Board. Every tool is one of the routes Board already serves to a person's
// Caverna token (board-operations.mjs), called through Board itself, so ACLs, scopes of a claim,
// idempotency and label policy are exactly those of a direct request. It adds no permission.
import { randomBytes, randomUUID } from 'node:crypto'
import { decodeJwt } from 'jose'
import { BOARD_OPERATIONS, BOARD_WRITE_SCOPE, parseBoardScopes } from './board-operations.mjs'

export const MCP_PATHS = Object.freeze(['/mcp', '/api/board/mcp'])
/** The `_meta` key clients read for search phrases. */
export const DISCOVERY_META = 'com.contedi/intenciones'
/** An internal credential, one per MCP request; public ingress refuses anything that carries it. */
export const MCP_CREDENTIAL_PREFIX = 'board-private-mcp-'

const MAX_BODY_BYTES = 1_048_576
const TASK_PAGE = 50
const TASK_PAGES = 512
const PATH_ID = /^[A-Za-z0-9_-]{1,128}$/

// Name, description and phrases for each served route. A route without an entry, or an entry
// without a route, stops the server at start.
const PUBLISHED = {
  'GET /api/board/me': ['board_me', 'Who the caller is on Board', ['quién soy en el tablero'], ['who am I on the board']],
  'GET /api/board/channels': ['board_channels', 'List the channels the caller reads', ['listar canales del tablero'], ['list board channels']],
  'GET /api/board/actors': ['board_actors', 'Look up people and bots', ['buscar personas y bots del tablero'], ['find board people and bots']],
  'GET /api/board/messages': ['board_messages', 'Read the messages of a channel', ['leer mensajes de un canal'], ['read channel messages']],
  'GET /api/board/threads': ['board_threads', 'Search and list threads', ['buscar hilos en el tablero', 'listar conversaciones'], ['search board threads', 'list conversations']],
  'GET /api/board/messages/{id}': ['board_thread', 'Read a thread: its root and a page of replies; continue with after', ['leer un hilo y sus respuestas'], ['read a thread and its replies']],
  'GET /api/board/posts/{id}': ['board_post_status', 'What happened to a post, by the id it was sent with', ['verificar si un mensaje se publicó'], ['check whether a message was posted']],
  'GET /api/board/tasks': ['board_tasks', 'List tasks', ['mis tareas del tablero', 'listar tareas'], ['my board tasks', 'list tasks']],
  'POST /api/board/messages': ['board_post', 'Post a message or reply. Reuse the same idempotencyKey and content on every retry', ['publicar un mensaje', 'responder un hilo'], ['post a message', 'reply to a thread']],
  'POST /api/board/messages/{id}/labels': ['board_label', 'Set or unset labels of a message', ['etiquetar un mensaje'], ['label a message']],
  'POST /api/board/tasks': ['board_task_create', 'Create a task, or make a thread one. Reuse the same id on every retry', ['crear una tarea'], ['create a task']],
  'POST /api/board/tasks/{id}/claim': ['board_task_claim', 'Claim a task', ['reclamar una tarea', 'tomar una tarea'], ['claim a task', 'take a task']],
  'POST /api/board/tasks/{id}/renew': ['board_task_renew', 'Renew the lease of a claim', ['renovar el reclamo de una tarea'], ['renew a task claim']],
  'POST /api/board/tasks/{id}/release': ['board_task_release', 'Release a claimed task', ['liberar una tarea'], ['release a task']],
  'POST /api/board/tasks/{id}/complete': ['board_task_complete', 'Complete a claimed task with its result', ['completar una tarea', 'cerrar una tarea'], ['complete a task', 'finish a task']],
  'POST /api/board/tasks/{id}/block': ['board_task_block', 'Block a task with a reason', ['bloquear una tarea'], ['block a task']],
}

// The one composite read: built on GET /messages/{id}, so it shows nothing that route does not.
const TASK_READ = {
  name: 'board_task',
  description: 'Read one task: its current card, the card revision and its state, over every page of replies',
  es: ['leer una tarea', 'ficha vigente y estado de una tarea'],
  en: ['read a task', 'current task card and state'],
  write: false,
  method: 'GET',
  path: '/api/board/messages/{id}',
  query: [],
  taskCard: true,
}

/** The tools, derived from the routes a person's Caverna token is admitted to. */
export function boardTools() {
  const served = BOARD_OPERATIONS.filter((op) => op.lanes.includes('person'))
  const tools = served.map((op) => {
    const entry = PUBLISHED[`${op.method} ${op.path}`]
    if (!entry) throw new Error(`no published tool for ${op.method} ${op.path}`)
    const [name, description, es, en] = entry
    return { name, description, es, en, write: op.scope === BOARD_WRITE_SCOPE, method: op.method, path: op.path, query: op.query }
  })
  if (tools.length !== Object.keys(PUBLISHED).length) throw new Error('a published tool has no served route')
  return [...tools, TASK_READ]
}

const string = { type: 'string' }

/** A tool's arguments: the path's id, the route's query, and the body Board's OpenAPI publishes. */
function inputSchema(tool, document) {
  const properties = {}
  const required = []
  if (tool.path.includes('{id}')) {
    properties.id = { type: 'string', pattern: PATH_ID.source }
    required.push('id')
  }
  for (const name of tool.query)
    properties[name] = name === 'limit' ? { type: 'integer', minimum: 1 }
      : name === 'label' ? { type: 'array', items: string } : string
  if (tool.method === 'POST') {
    const published = document.paths[tool.path.slice('/api/board'.length)]?.post?.requestBody?.content?.['application/json']?.schema
    if (!published?.properties) throw new Error(`no published body for ${tool.method} ${tool.path}`)
    Object.assign(properties, published.properties)
    required.push(...(published.required ?? []))
  }
  return { type: 'object', additionalProperties: false, properties, required }
}

const failed = (text) => ({ isError: true, content: [{ type: 'text', text }] })
const completed = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value })

/**
 * The MCP endpoint. `authenticate` is Board's own verifier; `send` runs a request through Board;
 * `context` is the store `authenticate` reads the internal credential from.
 */
export function boardMcp({ app, authenticate, send, context, origin }) {
  const tools = boardTools()
  let document

  async function inner(principal, credential, method, target, body) {
    const request = new Request(new URL(target, origin), {
      method,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${credential}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const response = await context.run({ principal, credential }, () => send(request))
    const text = await response.text()
    let value = null
    try { value = JSON.parse(text) } catch { /* reported as its text */ }
    return { status: response.status, value, text }
  }

  // The card is the latest reply labeled `card`, or the root while there is none. Its revision is
  // that message's; the state is the task's own, never read from the card.
  async function taskCard(principal, credential, id) {
    let card
    // Forward from the root: without `after` the route answers with the newest replies only.
    let after = id
    for (let page = 0; page < TASK_PAGES; page++) {
      const query = new URLSearchParams({ limit: String(TASK_PAGE), after })
      const read = await inner(principal, credential, 'GET', `/api/board/messages/${id}?${query}`)
      if (read.status >= 300) return failed(`HTTP ${read.status} ${read.text}`)
      const { message: root, replies } = read.value ?? {}
      // A reply's id answers with its root: that is another message than the one asked for.
      if (root?.id !== id || !root.task || root.deleted || !Array.isArray(replies)) return failed('that id is not a task')
      card ??= root
      for (const reply of replies) if (!reply.deleted && typeof reply.labels?.card === 'string') card = reply
      if (replies.length === 0)
        return completed({ id, channel: root.channel, card: { id: card.id, text: card.text }, revision: card.revision, state: root.task.state })
      after = replies.at(-1).id
    }
    return failed('the thread is too long to read')
  }

  async function call(principal, credential, tool, schema, args) {
    const unknown = Object.keys(args).find((name) => !Object.hasOwn(schema.properties, name))
    if (unknown !== undefined) return { invalid: `unknown argument: ${unknown}` }
    const rest = { ...args }
    let path = tool.path
    if (path.includes('{id}')) {
      if (typeof rest.id !== 'string' || !PATH_ID.test(rest.id)) return { invalid: 'id is required' }
      if (tool.taskCard) return { result: await taskCard(principal, credential, rest.id) }
      path = path.replace('{id}', rest.id)
      delete rest.id
    }
    let body
    let retry
    if (tool.method === 'POST') {
      body = rest
      // Creating takes a key of the caller's, returned so an uncertain write is retried, not repeated.
      const key = tool.name === 'board_post' ? (body.id === undefined ? 'idempotencyKey' : null)
        : tool.name === 'board_task_create' ? 'id' : null
      if (key) {
        body[key] ??= randomUUID()
        retry = { [key]: body[key] }
      }
    } else {
      const query = new URLSearchParams()
      for (const [name, value] of Object.entries(rest))
        for (const item of Array.isArray(value) ? value : [value]) query.append(name, String(item))
      if (query.size) path = `${path}?${query}`
    }
    const answer = await inner(principal, credential, tool.method, path, body)
    const object = answer.value !== null && typeof answer.value === 'object' && !Array.isArray(answer.value)
    const result = answer.status >= 300 ? failed(`HTTP ${answer.status} ${answer.text}`)
      : object ? completed(answer.value) : { content: [{ type: 'text', text: answer.text }] }
    if (retry) {
      result._meta = retry
      result.content.push({ type: 'text', text: JSON.stringify(retry) })
    }
    return { result }
  }

  /** A web request to a web response. Only a person's Caverna token is served. */
  return async function handle(request) {
    const reply = (status, value, headers = {}) => new Response(value === undefined ? null : JSON.stringify(value), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
    })
    const unauthorized = () => reply(401, { error: { code: 'unauthorized', message: 'unauthenticated' } })
    const token = /^(?:Bearer|DPoP) (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
    if (!token) return unauthorized()
    let principal
    try {
      principal = await authenticate({ headers: request.headers, method: request.method, url: request.url })
    } catch (error) {
      if (error?.status !== 403) throw error
      return reply(403, { error: { code: error.code, message: error.message } })
    }
    if (principal?.kind !== 'person' || !principal.facts?.cavernaBearer) return unauthorized()
    if (request.method !== 'POST') return reply(405, undefined, { allow: 'POST' })
    // Verified just above; only its scopes are read here.
    const scopes = parseBoardScopes(decodeJwt(token).scope) ?? []

    const chunks = []
    let size = 0
    for await (const chunk of request.body ?? []) {
      size += chunk.byteLength
      if (size > MAX_BODY_BYTES) return reply(413, { error: { code: 'body_too_large' } })
      chunks.push(chunk)
    }
    let rpc
    try { rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* answered below */ }
    if (rpc?.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return reply(400, { error: { code: 'invalid_request' } })
    if (rpc.id === undefined) return reply(202)
    const answer = (result) => reply(200, { jsonrpc: '2.0', id: rpc.id, result })
    const refuse = (code, message) => reply(200, { jsonrpc: '2.0', id: rpc.id, error: { code, message } })

    if (rpc.method === 'initialize')
      return answer({
        protocolVersion: rpc.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'board', version: '1' },
      })
    if (rpc.method === 'ping') return answer({})
    if (rpc.method !== 'tools/list' && rpc.method !== 'tools/call') return refuse(-32601, 'unsupported MCP method')
    document ??= await (await app.request('/openapi.json')).json()

    // Every tool is listed to any Board token: the connector reads the list with a read token and
    // asks for write only when it calls a tool that is not marked read-only.
    if (rpc.method === 'tools/list')
      return answer({
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: inputSchema(tool, document),
          annotations: { readOnlyHint: !tool.write, openWorldHint: false },
          _meta: { [DISCOVERY_META]: { es: tool.es, en: tool.en } },
        })),
      })

    const tool = tools.find((item) => item.name === rpc.params?.name)
    if (!tool) return refuse(-32602, 'unknown tool')
    if (!scopes.includes(tool.write ? BOARD_WRITE_SCOPE : 'board:read'))
      return refuse(-32602, `insufficient_scope: ${tool.name} requires ${tool.write ? BOARD_WRITE_SCOPE : 'board:read'}`)
    const args = rpc.params.arguments ?? {}
    if (typeof args !== 'object' || args === null || Array.isArray(args)) return refuse(-32602, 'arguments is an object')
    const credential = `${MCP_CREDENTIAL_PREFIX}${randomBytes(32).toString('hex')}`
    const outcome = await call(principal, credential, tool, inputSchema(tool, document), args)
    return outcome.invalid ? refuse(-32602, outcome.invalid) : answer(outcome.result)
  }
}
