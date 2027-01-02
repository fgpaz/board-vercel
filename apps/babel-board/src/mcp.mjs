// Board's own tool list (MCP), for a generic connector: it offers what Board publishes here and
// needs no code for Board. Every tool is one of the routes Board already serves to a person's
// Caverna token (board-operations.mjs), called through Board itself, so ACLs, scopes of a claim,
// idempotency and label policy are exactly those of a direct request. It adds no permission.
import { randomBytes, randomUUID } from 'node:crypto'
import { decodeJwt } from 'jose'
import Ajv from 'ajv'
import { operationHelp } from './mcp-help.mjs'
import { MATCH_TRIAL, MCP_OPERATIONS, BOARD_READ_SCOPE, BOARD_WRITE_SCOPE, parseBoardScopes } from './board-operations.mjs'

export const MCP_PATHS = Object.freeze(['/mcp', '/api/board/mcp'])
/** The `_meta` key clients read for search phrases. */
export const DISCOVERY_META = 'com.contedi/intenciones'
/** An internal credential, one per MCP request; public ingress refuses anything that carries it. */
export const MCP_CREDENTIAL_PREFIX = 'board-private-mcp-'

const requiredScope = tool => tool.write ? BOARD_WRITE_SCOPE : BOARD_READ_SCOPE
const MAX_BODY_BYTES = 1_048_576
import { workContext } from './work-context.mjs'
import { searchRelated } from './mcp-related.mjs'
const TASK_PAGE = 50
const TASK_PAGES = 512
const PATH_ID = /^[A-Za-z0-9_-]{1,128}$/
const schemaId = /^[a-z][a-z0-9._-]*@[1-9][0-9]*$/
const pathId = tool => tool.name === 'board_schema' ? schemaId : PATH_ID

// Name, description and phrases for each served route. A route without an entry, or an entry
// without a route, stops the server at start.
const watcherInputs = new Map()
const trialTools = {
  'GET /api/board/watchers/matches': ['matches', 'Lease your registered watcher matches; never cache or automatically retry', ['recibir avisos del tablero'], ['pull board notifications']],
  'POST /api/board/watchers/matches/{id}/ack': ['ack', 'Acknowledge your watcher match with its lease after acceptance; do not retry automatically', ['confirmar un aviso del tablero'], ['acknowledge a board notification']],
}
const PUBLISHED = {
  'POST /api/board/tasks/claim': ['board_task_claim_ready', 'Claim an eligible ready task; wait is at most 300 seconds', ['tomar tarea disponible'], ['claim ready task']],
  'POST /api/board/tasks/batch': ['board_tasks_batch', 'Create a batch atomically; reuse its id and content on retry', ['crear tareas en lote'], ['create task batch']],
  'GET /api/board/tasks/batch/{id}': ['board_tasks_batch_status', 'Read a created batch by id and optional request digest', ['consultar lote'], ['read task batch']],
  'POST /api/board/tasks/{id}/fail': ['board_task_fail', 'End the current claim and mark the task failed with a reason', ['registrar el fallo de una tarea'], ['fail task']],
  'POST /api/board/tasks/{id}/unblock': ['board_task_unblock', 'Lift a hold; unmet dependencies still prevent claiming', ['desbloquear una tarea'], ['unblock task']],
  'POST /api/board/tasks/{id}/reopen': ['board_task_reopen', 'Reopen a failed task, not a completed or canceled one', ['reabrir una tarea fallida'], ['reopen task']],
  'POST /api/board/tasks/{id}/assign': ['board_task_assign', 'Set the assignee or clear it with null; this is not a claim', ['asignar una tarea', 'quitar responsable'], ['assign task']],
  'POST /api/board/tasks/{id}/needs': ['board_task_needs', 'Replace the entire dependency list; [] removes all dependencies', ['cambiar dependencias de una tarea'], ['replace task dependencies']],
  'POST /api/board/tasks/{id}/cancel': ['board_task_cancel', 'Cancel an unfinished task with a reason', ['cancelar una tarea'], ['cancel task']],
  'GET /api/board/schemas': ['board_schemas', 'List schemas', ['listar esquemas'], ['list schemas']],
  'GET /api/board/typing': ['board_typing_list', 'List typing with bounded wait', ['listar escritura'], ['list typing']],
  'GET /api/board/schedules': ['board_schedules', 'List schedules', ['listar programaciones'], ['list schedules']],
  'GET /api/board/events': ['board_events', 'Read events with bounded wait', ['leer eventos'], ['read events']],
  'POST /api/board/channels': ['board_channel_create', 'Create a channel', ['crear canal'], ['create channel']],
  'POST /api/board/messages/{id}/edit': ['board_edit', 'Edit message text', ['editar mensaje'], ['edit message']],
  'POST /api/board/messages/{id}/delete': ['board_delete', 'Delete a message', ['borrar mensaje'], ['delete message']],
  'POST /api/board/messages/{id}/reactions': ['board_react', 'Add or remove a reaction', ['reaccionar'], ['react']],
  'POST /api/board/messages/{id}/typing': ['board_typing', 'Send typing status', ['indicar escritura'], ['send typing']],
  'POST /api/board/schedules': ['board_schedule', 'Schedule a message', ['programar mensaje'], ['schedule message']],
  'POST /api/board/schedules/{id}/cancel': ['board_schedule_cancel', 'Cancel a schedule', ['cancelar programación'], ['cancel schedule']],
  'POST /api/board/schedules/{id}/update': ['board_schedule_update','Update a schedule interval',['cambiar intervalo de programación'],['change schedule interval']],
  'GET /api/board/schemas/{id}': ['board_schema','Read a schema',['consultar esquema'],['read one schema']],
  'GET /api/board/me/inbox': ['board_inbox', 'List my inbox', ['listar mi bandeja'], ['List my inbox']],
  'GET /api/board/me/inbox/events': ['board_inbox_events', 'Read my inbox changes since its cursor', ['esperar cambios de mi bandeja'], ['Read my inbox changes since its cursor']],
  'GET /api/board/me/inbox/follows': ['board_inbox_follows', 'List what I follow', ['listar mis seguimientos'], ['List what I follow']],
  'POST /api/board/me/inbox': ['board_inbox_add', 'Add an item to my inbox', ['agregar a mi bandeja'], ['Add an item to my inbox']],
  'POST /api/board/me/inbox/remove': ['board_inbox_remove', 'Remove an item from my inbox', ['quitar de mi bandeja'], ['Remove an item from my inbox']],
  'POST /api/board/me/inbox/read': ['board_inbox_mark', 'Mark read or unread', ['marcar leído o no leído'], ['Mark read or unread']],
  'POST /api/board/me/inbox/snooze': ['board_inbox_snooze', 'Snooze until a time or pass null to unsnooze', ['posponer o reactivar en bandeja'], ['Snooze until a time or pass null to unsnooze']],
  'POST /api/board/me/inbox/follow': ['board_inbox_follow', 'Follow a channel or thread', ['seguir canal o hilo'], ['Follow a channel or thread']],
  'POST /api/board/me/inbox/unfollow': ['board_inbox_unfollow', 'Unfollow a channel or thread', ['dejar de seguir canal o hilo'], ['Unfollow a channel or thread']],
  'GET /api/board/me': ['board_me', 'Who the caller is on Board', ['quién soy en el tablero'], ['who am I on the board']],
  'GET /api/board/channels': ['board_channels', 'List the channels the caller reads', ['listar canales del tablero'], ['list board channels']],
  'GET /api/board/actors': ['board_actors', 'Look up people and bots', ['buscar personas y bots del tablero'], ['find board people and bots']],
  'GET /api/board/messages': ['board_messages', 'Read the messages of a channel', ['leer mensajes de un canal'], ['read channel messages']],
  'GET /api/board/threads': ['board_threads', 'Search and list threads', ['buscar hilos en el tablero', 'listar conversaciones'], ['search board threads', 'list conversations']],
  'GET /api/board/messages/{id}': ['board_thread', 'Read a thread: its root and a page of replies; continue with after', ['leer un hilo y sus respuestas'], ['read a thread and its replies']],
  'GET /api/board/posts/{id}': ['board_post_status', 'What happened to a post, by the id it was sent with', ['verificar si un mensaje se publicó'], ['check whether a message was posted']],
  'GET /api/board/tasks': ['board_tasks', 'List tasks', ['mis tareas del tablero', 'listar tareas'], ['my board tasks', 'list tasks']],
  'POST /api/board/messages': ['board_post', 'Post a message or reply. Persist id before sending (legacy alias: idempotencyKey); supply exactly one. On uncertainty use board_post_status with that id and reconcile before retrying unchanged.', ['publicar un mensaje', 'responder un hilo'], ['post a message', 'reply to a thread']],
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
export function boardTools(withMatches=false) {
  const served = withMatches?[...MCP_OPERATIONS,...MATCH_TRIAL]:MCP_OPERATIONS
  const catalog = withMatches?{...PUBLISHED,...trialTools}:PUBLISHED
  const tools = served.map((op) => {
    const entry = catalog[`${op.method} ${op.path}`]
    if (!entry) throw new Error(`no published tool for ${op.method} ${op.path}`)
    const [name, description, es, en] = entry
    return { name, description, es, en, write: op.scope === BOARD_WRITE_SCOPE, method: op.method, path: op.path, query: op.query }
  })
  if (tools.length !== Object.keys(catalog).length) throw new Error('a published tool has no served route')
  return [...tools, TASK_READ, {
    name:'board_find_related', related:true, write:false, method:'GET', path:'/api/board/threads', query:[],
    description:'Find related threads by exact goal membership, dependencies, actor, labels and state in one authorized channel. Limited non-atomic scan.',
    es:['buscar entregas relacionadas','consultar dependencias'], en:['find related work','find dependencies'],
  }, {
    ...TASK_READ, name:'board_work_context', context:true,
    description:'Resume a task: current card, owner, assignment, dependencies, explicit decisions, replies, evidence and recent changes. No inferred approval. To record a decision, reply with labels kind=decision and, when they apply, scope, source, amends or supersedes (message IDs). kind=note with intake=scope is listed apart as a possible unclassified decision.',
    es:['retomar una entrega','recuperar el contexto de una tarea','quién puede avanzar','qué se decidió','qué cambió'], en:['resume work on a task','who can proceed','what was decided','what changed'],
  }]
}

const string = { type: 'string' }

/** A tool's arguments: the path's id, the route's query, and the body Board's OpenAPI publishes. */
function inputSchema(tool, document) {
  if (tool.name === 'matches') return {
    type: 'object', additionalProperties: false, properties: {
      query: { type: 'object', additionalProperties: false, properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        wait: { type: 'number', minimum: 0, maximum: 25 },
      } },
    },
  }
  if (tool.related) return {
    type:'object',additionalProperties:false,required:['channel'],
    properties:{
      channel:string,goal:string,text:string,actor:string,state:string,cause:string,
      labels:{type:'object',additionalProperties:string},
      relation:{type:'object',required:['id','direction'],additionalProperties:false,
        properties:{id:string,direction:{enum:['inverse','direct','either']}}},
    }
  }
  const properties = {}
  const required = []
  if (tool.path.includes('{id}')) {
    properties.id = { type: 'string', pattern: pathId(tool).source }
    required.push('id')
  }
  for (const name of tool.query)
    properties[name] = name === 'wait' ? { type: 'number', minimum: 0, maximum: 300 }
      : ['unread','read','snoozed','all'].includes(name) ? {type:'boolean'}
      : ['limit','last'].includes(name) ? { type: 'integer', minimum: 1 }
      : name === 'label' ? { type: 'array', items: string }
      : tool.name === 'board_actors' && ['id','handle','bare'].includes(name) ? {anyOf:[string,{type:'array',items:string,minItems:1,maxItems:100}]}
      : string
  if (tool.method === 'POST') {
    const published = document.paths[tool.path.slice('/api/board'.length)]?.post?.requestBody?.content?.['application/json']?.schema
    if (tool.name === 'ack') return {
      type: 'object', additionalProperties: false, required: ['path', 'body'], properties: {
        path: { type: 'object', additionalProperties: false, required: ['id'], properties: {
          id: { type: 'string', minLength: 1, maxLength: 512, pattern: '^(?!\\.{1,2}$).+$' },
        } },
        body: { ...published, additionalProperties: false },
        contentType: { type: 'string', enum: ['application/json'] },
      },
    }
    if (['board_inbox_follow','board_inbox_unfollow'].includes(tool.name) && published?.anyOf) {
      const choices=published.anyOf
      return {type:'object', properties:Object.assign({}, ...choices.map(c=>c.properties)), oneOf:choices, additionalProperties:false}
    }
    if (!published && ['board_task_unblock','board_task_reopen','board_schedule_cancel'].includes(tool.name)) {
      if (!document.paths[tool.path.slice('/api/board'.length)]?.post) throw new Error('missing route: ' + tool.path)
    } else {
      if (!published?.properties) throw new Error(`no published body for ${tool.method} ${tool.path}`)
      Object.assign(properties, published.properties)
      required.push(...(published.required ?? []))
    }
  }
  if (tool.name === 'board_edit' && !required.includes('revision')) required.push('revision')
  if (tool.name === 'board_post') {
    const key = {type:'string',pattern:PATH_ID.source}
    return {type:'object',additionalProperties:false,required,properties:{...properties,id:key,idempotencyKey:key},
      oneOf:[{required:['id']},{required:['idempotencyKey']}]}
  }
  return { type: 'object', additionalProperties: false, properties, required }
}

const failed = (text) => ({ isError: true, content: [{ type: 'text', text }] })
const completed = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value })

/**
 * The MCP endpoint. `authenticate` is Board's own verifier; `send` runs a request through Board;
 * `context` is the store `authenticate` reads the internal credential from.
 */
export function boardMcp({ app, authenticate, send, context, origin, reservePost, historicalPost, observer, remaining }) {
  const tools = boardTools(typeof remaining==='function')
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
  async function taskCard(principal, credential, id, detailed) {
    const evidence = detailed ? workContext() : null
    let card, version
    // Forward from the root: without `after` the route answers with the newest replies only.
    let after = id
    for (let page = 0; page < TASK_PAGES; page++) {
      const query = new URLSearchParams({ limit: String(TASK_PAGE), after })
      const read = await inner(principal, credential, 'GET', `/api/board/messages/${id}?${query}`)
      if (read.status >= 300) return failed(`HTTP ${read.status} ${read.text}`)
      const { message: root, replies } = read.value ?? {}
      // A reply's id answers with its root: that is another message than the one asked for.
      if (root?.id !== id || !root.task || root.deleted || !Array.isArray(replies)) return failed('that id is not a task')
      if (!card) {
        card = root
        version = root.version
        evidence?.collect(root)
      } else if (version !== root.version) return failed('thread changed during read; retry')
      for (const reply of replies) {
        if (!reply.deleted && typeof reply.labels?.card === 'string') card = reply
        evidence?.collect(reply)
      }
      if (replies.length === 0)
        return completed({ id, channel: root.channel, card: { id: card.id, text: card.text }, revision: card.revision, state: root.task.state, ...evidence?.result(root) })
      after = replies.at(-1).id
    }
    return failed('the thread is too long to read')
  }

  async function call(principal, credential, tool, schema, args) {
    const unknown = Object.keys(args).find((name) => !Object.hasOwn(schema.properties, name))
    if (unknown !== undefined) return { invalid: `unknown argument: ${unknown}` }
    if (tool.related) {
      const {channel,...filters}=args
      if (!channel || typeof channel !== 'string' || channel.endsWith('/') || !Object.keys(filters).length)
        return {invalid:'one channel and at least one filter are required'}
      let remaining=128
      async function get(path,params){
        if (--remaining < 0) throw new Error('limit')
        const read = await inner(principal,credential,'GET',path+'?'+new URLSearchParams(params))
        if (read.status !== 200 || !read.value) throw new Error('unavailable')
        return read.value
      }
      try {
        const scan = await searchRelated({
          channels:[channel],filters,limit:100,maxPages:4,
          fetchPage:params=>get('/api/board/threads',params),
          fetchThread:({id,...params})=>get('/api/board/messages/'+encodeURIComponent(id),params),
        })
        const items=scan.results.slice(0,100).map(({message:m})=>({
          id:m.id, revision:m.revision, version:m.version, state:m.task?.state??null, needs:m.task?.needs??[],
        }))
        return {result:completed({channel,items,complete:scan.complete && items.length===scan.results.length,
          omitted:scan.results.length-items.length,issues:scan.issues,consistency:scan.consistency})}
      } catch (err) {
        if (err instanceof TypeError) return {invalid:'invalid filter or incompatible page'}
        return {result:failed(err.message === 'limit' ? 'incomplete: read budget exceeded' : 'related work unavailable')}
      }
    }
    if (Object.hasOwn(args, 'wait') && (!Number.isFinite(args.wait) || args.wait < 0 || args.wait > 300))
      return {invalid:'wait must be between 0 and 300 seconds'}
    if (tool.name === 'board_events' && args.last !== undefined && (args.after !== undefined || args.wait !== undefined))
      return {invalid:'last cannot be combined with after or wait'}
    if (tool.name === 'board_edit' && !Number.isSafeInteger(args.revision)) return {invalid:'edit requires revision'}
    let rest = { ...args }
    let path = tool.path
    if (tool.name === 'matches' || tool.name === 'ack') {
      // Validate the envelope before unpacking it. Only validators are cached, never leases.
      if (!watcherInputs.has(tool.name)) watcherInputs.set(tool.name, new Ajv().compile(schema))
      if (!watcherInputs.get(tool.name)(args)) return { invalid: 'invalid watcher arguments' }
      if (tool.name === 'matches') rest = args.query ?? {}
      else {
        path = path.replace('{id}', encodeURIComponent(args.path.id))
        rest = args.body
      }
    } else if (path.includes('{id}')) {
      if (typeof rest.id !== 'string' || !pathId(tool).test(rest.id)) return { invalid: 'id is required' }
      if (tool.taskCard) return { result: await taskCard(principal, credential, rest.id, tool.context) }
      if (tool.name === 'board_post_status' && historicalPost) {
        const me = await inner(principal,credential,'GET','/api/board/me')
        if (me.status !== 200) return {result:failed('actor unavailable')}
        const prior = historicalPost(me.value, rest.id)
        if (prior?.conflict) return {result:failed('HTTP 409 ambiguous historical post')}
        if (prior) rest.id = encodeURIComponent(prior.id)
      }
      path = path.replace('{id}', rest.id)
      delete rest.id
    }
    let body
    let retry
    if (tool.method === 'POST') {
      body = rest
      if (tool.name === 'board_post') {
        if (Object.hasOwn(body,'id') === Object.hasOwn(body,'idempotencyKey'))
          return {invalid:'supply exactly one of id or idempotencyKey before sending'}
        const id = body.id ?? body.idempotencyKey
        if (typeof id !== 'string' || !PATH_ID.test(id)) return {invalid:'invalid post id'}
        delete body.idempotencyKey
        body.id = id
        if (!reservePost) return {result:failed('post ledger unavailable; not sent')}
        const me = await inner(principal,credential,'GET','/api/board/me')
        if (me.status !== 200 || typeof me.value?.actor !== 'string' || !me.value.actor)
          return {result:failed('actor unavailable; not sent')}
        const prior = historicalPost?.(me.value, id, body)
        if (prior?.conflict) return {result:failed('HTTP 409 idempotency_key_reused')}
        if (prior) {
          const original = await inner(principal,credential,'GET','/api/board/posts/'+encodeURIComponent(prior.id))
          if (original.status !== 200) return {result:failed('historical post unavailable; not sent')}
          return {result:{...completed(original.value),_meta:{id}}}
        }
        if (!reservePost(me.value.actor,body)) return {result:failed('HTTP 409 idempotency_key_reused')}
        retry = {id}
      } else if (['board_task_create', 'board_tasks_batch'].includes(tool.name)) {
        body.id ??= randomUUID()
        retry = {id:body.id}
      }
    } else {
      const query = new URLSearchParams()
      for (const [name, value] of Object.entries(rest))
        for (const item of Array.isArray(value) ? value : [value]) query.append(name, String(item))
      if (query.size) path = `${path}?${query}`
    }
    const answer = await inner(principal, credential, tool.method, path, body)
    if(tool.name==='matches' && answer.status===200 && answer.value?.matches?.length) {
      const me=await inner(principal,credential,'GET','/api/board/me')
      if(me.status!==200)return {result:failed('owner unavailable; do not retry automatically')}
      try{answer.value.matches=remaining(me.value.principal,answer.value.matches)}
      catch{return {result:failed('window unavailable; do not acknowledge or retry automatically')}}
    }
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
        tools: tools.map((tool) => {
          const schema = inputSchema(tool, document)
          return {
            name: tool.name,
            description: tool.description,
            inputSchema: schema,
            annotations: { readOnlyHint: !tool.write, openWorldHint: false },
            _meta: {
              [DISCOVERY_META]: { es: tool.es, en: tool.en },
              'com.contedi/ayuda': operationHelp(tool, schema, requiredScope(tool)),
            },
          }
        }),
      })

    const tool = tools.find(item => item.name === rpc.params?.name)
    const dispatch = async () => {
      if (!tool) return {invalid:'unknown tool'}
      const permission = requiredScope(tool)
      if (!scopes.includes(permission)) return {denied:true, invalid:`insufficient_scope: ${tool.name} requires ${permission}`}
      if ((tool.name === 'matches' || tool.name === 'ack') && request.headers.has('x-board-can'))
        return {invalid:'a narrowed caller cannot run watchers'}
      const args = rpc.params.arguments ?? {}
      if (typeof args !== 'object' || Array.isArray(args)) return {invalid:'arguments is an object'}
      const credential = `${MCP_CREDENTIAL_PREFIX}${randomBytes(32).toString('hex')}`
      return call(principal, credential, tool, inputSchema(tool, document), args)
    }
    const classify = value => value.denied ? 'denied' : value.invalid ? 'invalid' : value.result?.isError ? 'error' : 'ok'
    const outcome = observer ? await observer.dispatch(tool?.name, dispatch, classify) : await dispatch()
    return outcome.invalid ? refuse(-32602, outcome.invalid) : answer(outcome.result)
  }
}
