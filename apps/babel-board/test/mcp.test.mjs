import assert from 'node:assert/strict'
import Ajv2020 from 'ajv/dist/2020.js'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { readdirSync as listCold } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { MCP_OPERATIONS } from '../src/board-operations.mjs'
import { boardTools } from '../src/mcp.mjs'

const ORIGIN = 'https://board.contedi.com'
const RESOURCE = `${ORIGIN}/api/board`
const METADATA_PATH = '/.well-known/oauth-protected-resource/api/board'
const ISSUER = 'https://identidad.contedi.com'
const TENANT = 'ten_receiver'
const PHOTO_DESTINATION = `${ORIGIN}/api/v1/board/membership/photo`
const PHOTO_CLIENT = 'svc_photo_receiver'
const PHOTO_SUB = 'svc_photo_subject'
const PHOTO_DEVICE = 'published-node'
const ACCESS_ISSUER = 'https://fixture.cloudflareaccess.com'

const tokenKeys = await generateKeyPair('RS256')
const tokenJwk = { ...(await exportJWK(tokenKeys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
const foreignKeys = await generateKeyPair('RS256')
const foreignJwk = { ...(await exportJWK(foreignKeys.publicKey)), kid: 'k2', alg: 'RS256', use: 'sig' }
const proofKeys = await generateKeyPair('ES256')
const proofPublic = await exportJWK(proofKeys.publicKey)
const proofJkt = await calculateJwkThumbprint(proofPublic, 'sha256')

let sequence = 0
const nextJti = (prefix) => `${prefix}_${++sequence}_${randomBytes(6).toString('hex')}`

async function startJwks() {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/jwks') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ keys: [tokenJwk, foreignJwk] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/jwks`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function signToken({
  iss = ISSUER, aud = RESOURCE, tenant = TENANT, clientId = 'caverna-executor',
  sub = 'u_1', scope = 'board:read board:write', device = 'laptop',
  cnf = { jkt: proofJkt }, jti = nextJti('token'), iat = Math.floor(Date.now() / 1000),
  exp = iat + 180, key = tokenKeys.privateKey, kid = 'k1',
} = {}) {
  const payload = { sub, jti, tenant, client_id: clientId, scope, cnf }
  if (device !== undefined) payload.device = device
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', kid })
    .setIssuer(iss)
    .setAudience(aud)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(key)
}

async function dpopProof(token, { method = 'GET', htu, iat = Math.floor(Date.now() / 1000), jti = nextJti('proof') } = {}) {
  const payload = {
    htm: method,
    htu,
    iat,
    jti,
    ath: createHash('sha256').update(token).digest('base64url'),
  }
  return new SignJWT(payload)
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: proofPublic })
    .sign(proofKeys.privateKey)
}

function photoBody(nowMs = Date.now()) {
  return Buffer.from(JSON.stringify({
    schema: 'caverna.membership/v0',
    kind: 'project',
    destination: 'board',
    tenant: TENANT,
    project: 'project_receiver',
    epoch: 'epoch_1',
    revision: 1,
    issued_at: new Date(nowMs).toISOString(),
    people: [
      { access_iss: ACCESS_ISSUER, access_sub: 'access_sub_1', subject: 'u_1', role: 'owner' },
      { access_iss: ACCESS_ISSUER, access_sub: 'access_sub_2', subject: 'u_2', role: 'member' },
    ],
  }))
}


// Synthetic issuer, keys, people and data: the real server process on loopback, nothing else.
const ENDPOINT = '/api/board/mcp'

async function startBoard(t, restoreFrom, matches=false) {
  const jwks = await startJwks()
  t.after(() => jwks.close())
  const dir = await mkdtemp(join(tmpdir(), 'board-receiver-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  if (restoreFrom) await cp(restoreFrom, join(dir,'data'), {recursive:true})
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const preload = join(dir, 'jwks-redirect.mjs')
  await writeFile(preload, `const original = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url === '${ISSUER}/jwks' || url === '${ACCESS_ISSUER}/cdn-cgi/access/certs') return original(process.env.TEST_JWKS_REDIRECT, init)
  return original(input, init)
}
`)

  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'src/server.mjs'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      PORT: String(port),
      BOARD_URL: ORIGIN,
      BOARD_TEST_OBSERVATIONS: 'on',
      BOARD_DATA_DIR: join(dir, 'data'),
      CLOUDFLARE_ACCESS_TEAM_DOMAIN: ACCESS_ISSUER,
      CLOUDFLARE_ACCESS_AUD: 'human-aud',
      BOARD_PEOPLE: 'alice=alice@example.com,bob=bob@example.com',
      BOARD_INSTALLATIONS: 'alice@node=client123.access',
      BOARD_MEMBERSHIP_PHOTO: 'on',
      BOARD_MEMBERSHIP_TENANT: TENANT,
      BOARD_MEMBERSHIP_PROJECT: 'project_receiver',
      BOARD_MEMBERSHIP_EPOCH: 'epoch_1',
      BOARD_MEMBERSHIP_CAVERNA: 'on',
      BOARD_MEMBERSHIP_CAVERNA_ISSUER: ISSUER,
      BOARD_MEMBERSHIP_CAVERNA_JWKS_URI: `${ISSUER}/jwks`,
      BOARD_MEMBERSHIP_CAVERNA_AUDIENCE: PHOTO_DESTINATION,
      BOARD_MEMBERSHIP_CAVERNA_TENANT: TENANT,
      BOARD_MEMBERSHIP_CAVERNA_CLIENT_ID: PHOTO_CLIENT,
      BOARD_MEMBERSHIP_CAVERNA_SUB: PHOTO_SUB,
      BOARD_MEMBERSHIP_CAVERNA_DEVICE: PHOTO_DEVICE,
      BOARD_CAVERNA_API: 'on',
      BOARD_CAVERNA_API_ISSUER: ISSUER,
      BOARD_CAVERNA_API_JWKS_URI: `${ISSUER}/jwks`,
      BOARD_CAVERNA_API_AUDIENCE: RESOURCE,
      BOARD_CAVERNA_API_TENANT: TENANT,
      BOARD_CAVERNA_API_CLIENT_ID: 'caverna-executor',
      BOARD_CAVERNA_PERSON_BINDINGS: 'access_sub_1=alice,access_sub_2=bob',
      TEST_JWKS_REDIRECT: jwks.url,
      BOARD_TEST_MATCHES:matches?'on':'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const stop = async () => {
    if (!child.killed && child.exitCode === null) {
      const end = new Promise(resolve => child.once('exit', (code,signal) => resolve({code,signal})))
      child.kill('SIGTERM')
      assert.deepEqual(await end, {code:0,signal:null}, 'server must complete a clean shutdown')
    }
  }
  t.after(stop)

  let healthy = false
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`server exited early: ${stderr}`)
    try {
      const response = await fetch(`${base}/healthz`)
      if (response.status === 200) { healthy = true; break }
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(healthy, true, `server did not become healthy: ${stderr}`)

  if (restoreFrom) return {base,dir,stop}
  // Seed custody through the real membership photo receiver with its own service token + DPoP.
  const photoToken = await signToken({
    aud: PHOTO_DESTINATION, clientId: PHOTO_CLIENT, sub: PHOTO_SUB,
    scope: 'membership:write', device: PHOTO_DEVICE,
  })
  const photoProof = await dpopProof(photoToken, { method: 'POST', htu: PHOTO_DESTINATION })
  const seeded = await fetch(`${base}/api/v1/board/membership/photo`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `DPoP ${photoToken}`,
      dpop: photoProof,
    },
    body: photoBody(),
  })
  assert.equal(seeded.status, 200, await seeded.clone().text())

  return { base, dir, stop }
}

test('MCP: restore cold volume, fresh session sees original task and posting ledger',async t=>{
  const before=await startBoard(t)
  const post={channel:'bots/alice',id:'recover-one',text:'recover from reply loss'}
  const {message}=await ok(before.base,'board_post',post)
  const root=(await ok(before.base,'board_task_create',{channel:post.channel,text:'review',id:'review-1'})).task.id
  await ok(before.base,'board_post',{re:root,id:'review-2',text:'current review',labels:{card:'v1',goal:'12,117'}})
  await ok(before.base,'board_task_block',{id:root,reason:'waiting for decision'})
  await before.stop()
  const cold=join(before.dir,'data')
  const names=listCold(cold,{recursive:true})
  assert.deepEqual(names.filter(name=>/-(wal|shm|journal)$/.test(name)),[])
  for(const filename of ['local.db','mcp-posts.sqlite','mcp-test-events.sqlite']){
    const db=new DatabaseSync(pathToFileURL(join(cold,filename)).href+'?immutable=1',{readOnly:true})
    try {assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')}
    finally {db.close()}
  }
  assert.deepEqual(listCold(cold,{recursive:true}),names)
  const after=await startBoard(t,join(before.dir,'data'))
  const recovered=await ok(after.base,'board_work_context',{id:root})
  assert.equal(recovered.cause,'waiting for decision')
  assert.equal(recovered.card.text,'current review')
  assert.equal(recovered.state,'blocked')
  assert.equal((await ok(after.base,'board_post_status',{id:post.id})).message.id,message.id)
  assert.equal((await ok(after.base,'board_post',post)).message.id,message.id)
  const refused=await call(after.base,'board_post',{...post,text:'wrong retry'})
  assert.match(refused.result.content[0].text,/409/)
  const list=await ok(after.base,'board_messages',{channel:post.channel})
  assert.equal(list.messages.filter(m=>m.text===post.text).length,1)
  const denied=await call(after.base,'board_work_context',{id:root},{sub:'u_2'})
  assert.equal(denied.result.isError,true)
  assert.doesNotMatch(JSON.stringify(denied),/current review|waiting for decision/)
})

function photo(revision, members) {
  const body = JSON.parse(photoBody().toString())
  body.revision = revision
  body.people = body.people.filter((person) => members.includes(person.subject))
  return Buffer.from(JSON.stringify(body))
}

async function sendPhoto(base, body) {
  const token = await signToken({ aud: PHOTO_DESTINATION, clientId: PHOTO_CLIENT, sub: PHOTO_SUB, scope: 'membership:write', device: PHOTO_DEVICE })
  const response = await fetch(`${base}/api/v1/board/membership/photo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `DPoP ${token}`, dpop: await dpopProof(token, { method: 'POST', htu: PHOTO_DESTINATION }) },
    body,
  })
  assert.equal(response.status, 200, await response.text())
}

async function rpc(base, method, params, { sub = 'u_1', scope = 'board:read board:write', path = ENDPOINT, tokenOptions = {}, headers: extra = {} } = {}) {
  const token = await signToken({ sub, scope, ...tokenOptions })
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', authorization: `DPoP ${token}`,
      dpop: await dpopProof(token, { method: 'POST', htu: `${ORIGIN}${path}` }), ...extra,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const text = await response.text()
  return { status: response.status, headers: response.headers, json: text ? JSON.parse(text) : null, text }
}

async function call(base, name, args = {}, options) {
  const response = await rpc(base, 'tools/call', { name, arguments: args }, options)
  assert.equal(response.status, 200, response.text)
  return response.json
}

async function ok(base, name, args, options) {
  const answer = await call(base, name, args, options)
  assert.ok(answer.result && !answer.result.isError, `${name}: ${JSON.stringify(answer)}`)
  return answer.result.structuredContent
}

test('An existing Access watcher and its Caverna owner share one lease and one acknowledgment', async (t) => {
  const { base,dir } = await startBoard(t,undefined,true)
  const assertion = await new SignJWT({ email: 'alice@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(ACCESS_ISSUER).setAudience('human-aud')
    .setSubject('access_sub_1').setIssuedAt().setExpirationTime('3m').sign(tokenKeys.privateKey)
  const registered = await fetch(base + '/api/board/watchers', {
    method: 'POST', headers: { 'cf-access-jwt-assertion': assertion, 'content-type': 'application/json' },
    body: JSON.stringify({ watch: { notice: { tail: 'babel' } } }),
  })
  assert.equal(registered.status, 200, await registered.text())
  await ok(base, 'board_post', { channel: 'babel', text: 'notice for alice', id:'fixture-notice' }, { sub: 'u_2' })
  assert.match((await call(base,'matches',{}, {scope:'board:read'})).error.message,/insufficient_scope/)
  const narrowed = { headers: { 'x-board-can': 'babel=read' } }
  assert.match((await call(base, 'matches', {}, narrowed)).error.message, /narrowed/)
  const { matches } = await ok(base, 'matches', { query: { limit: 1, wait: 3 } })
  assert.equal(matches.length, 1)
  const [match] = matches
  assert.equal(match.event.message.text, 'notice for alice')
  const {matchWindow}=await import('../src/match-window.mjs')
  const data=join(dir,'data')
  assert.ok(match.lease_remaining_ms>0)
  const me=await (await fetch(base+'/api/board/me',{headers:{'cf-access-jwt-assertion':assertion}})).json()
  assert.match(me.principal,/^oidc:[^:]+:alice$/)
  assert.throws(()=>matchWindow(data,me.principal.replace(/alice$/,'bob'),[match]),/unavailable/)
  assert.equal(matchWindow(data,me.principal,[match],()=>Number.MAX_SAFE_INTEGER)[0].lease_remaining_ms,0)
  assert.deepEqual(await ok(base, 'matches', {}), { matches: [] })
  const args = { path: { id: match.id }, body: { lease: match.lease }, contentType: 'application/json' }
  assert.match((await call(base, 'ack', args, narrowed)).error.message, /narrowed/)
  const foreign = await call(base, 'ack', args, { sub: 'u_2' })
  assert.match(foreign.result.content[0].text, /no_match/)
  assert.deepEqual(await ok(base, 'ack', args), { ok: true })
  assert.throws(()=>matchWindow(data,me.principal,[match]),/unavailable/)
  const duplicate = await call(base, 'ack', args)
  assert.match(duplicate.result.content[0].text, /ack_consumed|no_match/)
  assert.deepEqual(await ok(base, 'matches', {}), { matches: [] })
})

test('M6: one observation per dispatch without content or personal identifiers',async t=>{
  const {base,dir}=await startBoard(t)
  const {task}=await ok(base,'board_task_create',{channel:'babel',text:'not in analytics'})
  await ok(base,'board_work_context',{id:task.id})
  await call(base,'board_post',{id:'private-key',text:'secret content',channel:'babel'},{scope:'board:read'})
  await call(base,'unknown-private-tool')
  const db = new DatabaseSync(join(dir,'data','mcp-test-events.sqlite'),{readOnly:true})
  try{
    const events=db.prepare('SELECT event FROM observations ORDER BY rowid').all().map(row=>JSON.parse(row.event))
    assert.deepEqual(events.map(e=>[e.tool,e.result]),[
      ['board_task_create','ok'],['board_work_context','ok'],['board_post','denied'],['other','invalid'],
    ])
    assert.equal(new Set(events.map(e=>e.event_id)).size,4)
    assert.doesNotMatch(JSON.stringify(events),/alice|private-key|secret content|not in analytics|unknown-private-tool/)
    assert.ok(events.every(e=>e.traffic==='test'))
  } finally {db.close()}
})

/** Every row of every table, to show that a denied call changed nothing. */
function rows(dir, only) {
  const db = new DatabaseSync(join(dir, 'data', 'local.db'), { readOnly: true })
  try {
    const tables = db.prepare("select name from sqlite_master where type = 'table' order by name").all()
    return JSON.stringify(tables.filter(({ name }) => !only || only.test(name)).map(({ name }) => [name, db.prepare(`select * from "${name}"`).all()]),
      (_, value) => typeof value === 'bigint' ? String(value) : value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : value)
  } finally {
    db.close()
  }
}

const occurrences = (text, needle) => text.split(needle).length - 1

test('AC-01: the published tools are the routes a person token is served, and each runs', async (t) => {
  const { base } = await startBoard(t)
  const served = MCP_OPERATIONS
  const list = async (options) => (await rpc(base, 'tools/list', {}, options)).json.result.tools
  const tools = await list()
  assert.deepEqual(tools.map((tool) => tool.name), boardTools().map((tool) => tool.name))
  assert.deepEqual(
    boardTools().filter((tool) => !tool.taskCard && !tool.related).map((tool) => `${tool.method} ${tool.path} ${tool.write}`),
    served.map((op) => `${op.method} ${op.path} ${op.scope === 'board:write'}`),
  )
  const schemas = new Ajv2020({ strict: false, validateFormats: false })
  for (const [index, tool] of tools.entries()) {
    assert.equal(tool.annotations.readOnlyHint, !boardTools()[index].write)
    const phrases = tool._meta['com.contedi/intenciones']
    assert.ok(phrases.es.length && phrases.en.length, tool.name)
    assert.equal(tool.inputSchema.type, 'object')
    const help = tool._meta['com.contedi/ayuda']
    assert.equal(help.scope, tool.annotations.readOnlyHint ? 'board:read' : 'board:write')
    assert.equal(help.effect, tool.description)
    assert.ok(help.recovery.length, tool.name)
    assert.ok(schemas.validate(tool.inputSchema, help.example), tool.name + ': ' + schemas.errorsText())
  }
  // The connector lists with a read token and asks for write only to call a write.
  assert.deepEqual(await list({ scope: 'board:read' }), tools)
  assert.deepEqual(await list({ path: '/mcp' }), tools)
  t.diagnostic('TOOLS ' + JSON.stringify(boardTools().map((tool) => [tool.name, tool.write ? 'write' : 'read', `${tool.method} ${tool.path}`])))

  const used = new Set()
  const run = (name, args) => { used.add(name); return ok(base, name, args) }
  const posted = await run('board_post', { channel: 'babel', text: 'synthetic', idempotencyKey: 'k-ac01' })
  const id = posted.message?.id ?? posted.id
  await run('board_me')
  await run('board_inbox_follow', { thread: id })
  const follows = await run('board_inbox_follows', {})
  assert.ok(follows.follows.some((entry) => entry.thread === id))
  await run('board_inbox_add', { id })
  const snapshot = await run('board_inbox', {})
  await run('board_inbox_mark', { id, unread: true })
  const changes = await run('board_inbox_events', { after: snapshot.cursor, wait: 0 })
  assert.ok(changes.events.some((entry) => entry.type === 'inbox.item'))
  await run('board_inbox_snooze', { id, until: new Date(Date.now() + 60000).toISOString() })
  await run('board_inbox_snooze', { id, until: null })
  await run('board_inbox_remove', { id })
  await run('board_inbox_unfollow', { thread: id })
  await run('board_channels', { limit: 5 })
  await run('board_actors')
  await run('board_messages', { channel: 'babel', limit: 5 })
  await run('board_threads', { channel: 'babel', text: 'synthetic' })
  assert.equal((await run('board_thread', { id })).message.id, id)
  const status = await call(base, 'board_post_status', { id: 'unknown-post' })
  used.add('board_post_status')
  assert.match(status.result.content[0].text, /HTTP 404.*post_not_found/s)
  await run('board_label', { id, set: { probe: 'ok' } })
  const task = (await run('board_task_create', { channel: 'babel', text: 'synthetic task' })).task.id
  await run('board_tasks', { channel: 'babel' })
  await run('board_task', { id: task })
  await run('board_work_context', { id: task })
  await run('board_post',{re:task,text:'explicit relation',labels:{goal:'117,12'},id:'compound'})
  const match=await run('board_find_related',{channel:'babel',goal:'12'})
  assert.ok(match.items.some(m=>m.id===task))
  const miss=await run('board_find_related',{channel:'babel',goal:'17'})
  assert.equal(miss.items.some(m=>m.id===task),false)
  const claim = async () => {
    const { epoch, token } = (await run('board_task_claim', { id: task, lease: 60 })).claim
    return { id: task, epoch, token }
  }
  let proof = await claim()
  await run('board_task_renew', { ...proof, lease: 60 })
  await run('board_task_release', proof)
  proof = await claim()
  await run('board_task_complete', { ...proof, result: 'done' })
  const other = (await ok(base, 'board_task_create', { channel: 'babel', text: 'to block' })).task.id
  await run('board_task_block', { id: other, reason: 'synthetic hold' })
  await run('board_schemas')
  assert.equal((await call(base,'board_schema',{id:'missing-schema'})).error.code,-32602)
  const absentSchema = await call(base, 'board_schema', { id: 'missing-schema@1' })
  used.add('board_schema')
  assert.match(absentSchema.result.content[0].text, /HTTP (400|404)/)
  await run('board_channel_create', { path: 'bots/alice/ensayo' })
  const own = (await run('board_post', { id: 'mutable', channel: 'bots/alice/ensayo', text: 'first' })).message.id
  const {message:initial} = await run('board_thread',{id:own})
  assert.equal((await call(base,'board_edit',{id:own,text:'second'})).error.code,-32602)
  await run('board_edit', { id: own, text: 'second', revision:initial.revision })
  assert.equal((await call(base,'board_edit',{id:own,text:'stale',revision:initial.revision})).result.isError,true)
  await run('board_react', { id: own, emoji: 'check' })
  await run('board_react', { id: own, emoji: 'check', remove: true })
  await run('board_typing', { id: own, status: 'editing' })
  await run('board_typing_list', { channel: 'bots/alice/ensayo', wait: 0 })
  await run('board_events', { channel: 'bots/alice/ensayo', last: 2 })
  const {schedule} = await run('board_schedule', {channel:'bots/alice/ensayo', text:'later', every:'1h'})
  await run('board_schedules', {channel:'bots/alice/ensayo'})
  await run('board_schedule_update', {id:schedule.id, every:'2h'})
  await run('board_schedule_cancel', {id:schedule.id})
  await run('board_delete', {id:own})
  const {tasks} = await run('board_tasks_batch', {channel:'bots/alice/ensayo',id:'two',tasks:[{text:'a'},{text:'b'}]})
  await run('board_tasks_batch_status', {id:'two'})
  const leaf = tasks[0].id
  await run('board_task_assign', {id:leaf,for:null})
  await run('board_task_needs', {id:leaf,needs:[tasks[1].id]})
  await run('board_task_needs', {id:leaf,needs:[]})
  await run('board_task_block', {id:leaf,reason:'hold'})
  await run('board_task_unblock', {id:leaf})
  const next = await run('board_task_claim_ready', {channel:'bots/alice/ensayo',wait:0})
  await run('board_task_fail', {id:next.task.id,epoch:next.claim.epoch,token:next.claim.token,reason:'example'})
  await run('board_task_reopen', {id:next.task.id})
  await run('board_task_cancel', {id:next.task.id,reason:'done'})
  assert.deepEqual([...used].sort(), boardTools().map((tool) => tool.name).sort())
  assert.equal((await call(base, 'board_tasks', { channel: 'babel', nope: 1 })).error.code, -32602)
})

test('AC-02: one task read gives current card, revision and state, past the first page', async (t) => {
  const { base } = await startBoard(t)
  const id = (await ok(base, 'board_task_create', { channel: 'babel', text: 'root card' })).task.id
  const first = await ok(base, 'board_task', { id })
  assert.deepEqual(first.card, { id, text: 'root card' })
  assert.equal(first.state, 'ready')
  const reply = async (text, labels) => ok(base, 'board_post', { re: id, id: crypto.randomUUID(), text, ...(labels ? { labels } : {}) })
  await reply('old card', { card: 'v1' })
  for (let i = 0; i < 52; i++) await reply(`note ${i}`)
  const made = await reply('new card', { card: 'v2' })
  const cardId = made.message?.id ?? made.id
  // Enough later replies that the card is in neither the first page nor the newest one.
  for (let i = 0; i < 51; i++) await reply(`later note ${i}`)
  const page = await ok(base, 'board_thread', { id, after: id, limit: 50 })
  assert.equal(page.replies.length, 50)
  assert.equal(page.replies.some((item) => item.id === cardId), false, 'the card is beyond the first page')
  const newest = await ok(base, 'board_thread', { id, limit: 50 })
  assert.equal(newest.replies.some((item) => item.id === cardId), false, 'nor among the newest')
  await ok(base, 'board_task_claim', { id, lease: 60 })
  const read = await ok(base, 'board_task', { id })
  const stored = (await ok(base, 'board_thread', { id, after: id, limit: 500 })).replies.find((item) => item.id === cardId)
  assert.deepEqual(read.card, { id: cardId, text: 'new card' })
  assert.equal(typeof read.revision, 'number')
  assert.equal(read.revision, stored.revision)
  assert.equal(read.state, 'claimed')
  await reply('Approved in the design only', {kind:'decision',goal:'1,12'})
  await reply('Do not restart', {kind:'reply'})
  await reply('Restart is feasible')
  await reply('Change the order', {kind:'note',intake:'scope',amends:cardId})
  const snapshot=await ok(base,'board_work_context',{id})
  assert.deepEqual(snapshot.card,read.card)
  assert.equal(snapshot.state,'claimed')
  assert.equal(snapshot.claim.actor.endsWith(':alice'),true)
  assert.equal(snapshot.next,null)
  assert.equal(snapshot.decisions.length,1)
  assert.deepEqual(snapshot.possibleDecisions.map(item=>[item.text,item.labels.amends]),[['Change the order',cardId]])
  assert.equal(snapshot.answers.at(-1).text,'Do not restart')
  assert.equal(snapshot.references.at(-1).goal,'1,12')
  assert.equal(Object.hasOwn(snapshot.claim,'token'),false)
  const notTask = await call(base, 'board_task', { id: cardId })
  assert.equal(notTask.result.isError, true)
  assert.doesNotMatch(JSON.stringify(notTask), /card|root/)
})

test('AC-03: a repeated write has one effect', async (t) => {
  const { base, dir } = await startBoard(t)
  const post = { channel: 'babel', text: 'once-only-post', idempotencyKey: 'k-ac03' }
  const [a, b] = await Promise.all([call(base, 'board_post', post), call(base, 'board_post', post)])
  const again = await call(base, 'board_post', post)
  const idOf = (answer) => answer.result.structuredContent.message?.id ?? answer.result.structuredContent.id
  assert.deepEqual([idOf(b), idOf(again)], [idOf(a), idOf(a)])
  assert.deepEqual(again.result._meta, { id: 'k-ac03' })
  assert.equal(idOf(await call(base, 'board_post', { channel: post.channel, text: post.text, ...again.result._meta })), idOf(a))
  assert.equal((await call(base, 'board_post', { channel: post.channel, text: post.text })).error.code, -32602)
  const reused = await call(base, 'board_post', { ...post, text: 'another content' })
  assert.match(reused.result.content[0].text, /409.*idempotency_key_reused/s)

  const task = { channel: 'babel', text: 'once-only-task', id: 'task-ac03' }
  const tasks = await Promise.all([call(base, 'board_task_create', task), call(base, 'board_task_create', task)])
  tasks.push(await call(base, 'board_task_create', task))
  assert.equal(new Set(tasks.map((answer) => answer.result.structuredContent.task.id)).size, 1)

  const listed = (await ok(base, 'board_messages', { channel: 'babel', limit: 100 })).messages
  assert.equal(listed.filter((item) => item.text === 'once-only-post').length, 1)
  assert.equal(listed.filter((item) => item.text === 'once-only-task').length, 1)
  assert.equal(listed.filter((item) => item.text === 'another content').length, 0)
  const messages = (await ok(base, 'board_tasks', { channel: 'babel' })).tasks
  assert.equal(messages.length, 1)
  const stored = rows(dir)
  assert.equal(occurrences(stored, 'another content'), 0)
  assert.ok(occurrences(stored, 'once-only-post') >= 1)
})

test('AC-04: a read token, a foreign channel or a removed member shows and changes nothing', async (t) => {
  const { base, dir } = await startBoard(t)
  const secret = await ok(base, 'board_post', { channel: 'bots/alice', text: 'alice-private-text', idempotencyKey: 'k-secret' })
  const secretId = secret.message?.id ?? secret.id
  const taskId = (await ok(base, 'board_task_create', { channel: 'bots/alice', text: 'alice-private-task' })).task.id
  const openId = (await ok(base, 'board_task_create', { channel: 'babel', text: 'open task' })).task.id
  const proof = { epoch: 1, token: 'x'.repeat(43) }
  const writes = (target) => [
    ['board_channel_create', {path:'bots/alice/hidden'}],
    ['board_edit', {id:target,text:'no',revision:1}],
    ['board_delete', {id:target}],
    ['board_react', {id:target,emoji:'check'}],
    ['board_typing', {id:target}],
    ['board_schedule', {re:target,text:'no',in:'1h'}],
    ['board_schedule_cancel', {id:'s999'}],
    ['board_schedule_update', {id:'s999',every:'1h'}],
    ['board_task_assign', {id:target,for:null}],
    ['board_task_needs', {id:target,needs:[]}],
    ['board_task_claim_ready', {channel:'bots/alice',wait:0}],
    ['board_tasks_batch', {channel:'bots/alice',id:'no-batch',tasks:[{text:'no'}]}],
    ['board_task_fail', {id:target,...proof,reason:'no'}],
    ['board_task_unblock', {id:target}],
    ['board_task_reopen', {id:target}],
    ['board_task_cancel', {id:target,reason:'no'}],
    ['board_inbox_add', { id: target }],
    ['board_inbox_remove', { id: target }],
    ['board_inbox_snooze', { id: target, until: null }],
    ['board_inbox_mark', { id: target }],
    ['board_inbox_follow', { thread: target }],
    ['board_inbox_unfollow', { thread: target }],
    ['board_post', { id: 'denied-reply', re: target, text: 'denied-write' }],
    ['board_label', { id: target, set: { probe: 'denied' } }],
    ['board_task_create', { re: target }],
    ['board_task_claim', { id: target }],
    ['board_task_renew', { id: target, ...proof }],
    ['board_task_release', { id: target, ...proof }],
    ['board_task_complete', { id: target, ...proof }],
    ['board_task_block', { id: target, reason: 'denied' }],
  ]
  assert.deepEqual(writes('1').map(([name]) => name).sort(), boardTools().filter((tool) => tool.write).map((tool) => tool.name).sort())
  // Bob's and Alice's actors exist before the snapshot, so only what a denied call stores would differ.
  await ok(base, 'board_me', {}, { sub: 'u_2' })
  const content = /message|event|task|post|label/i
  const before = rows(dir, content)
  assert.notEqual(before, '[]', 'the snapshot holds the content tables')
  assert.match(before, /alice-private-text/)

  for (const [name, args] of writes(openId)) {
    const answer = await call(base, name, args, { scope: 'board:read' })
    assert.equal(answer.error?.code, -32602, `${name}: ${JSON.stringify(answer)}`)
    assert.match(answer.error.message, /insufficient_scope/)
  }

  const bob = { sub: 'u_2' }
  for (const [name, args] of [
    ['board_thread', { id: secretId }],
    ['board_task', { id: taskId }],
    ['board_work_context', { id: taskId }],
    ['board_find_related',{channel:'bots/alice',text:'alice-private'}],
    ['board_post_status', { id: 'k-secret' }],
    ['board_messages', { channel: 'bots/alice' }],
    ['board_threads', { channel: 'bots/alice' }],
    ['board_threads', { text: 'alice-private' }],
    ['board_tasks', { channel: 'bots/alice' }],
    ['board_tasks', {}],
    ['board_channels', {}],
    ...writes(taskId),
    ['board_post', { id: 'denied-root', channel: 'bots/alice', text: 'denied-write' }],
    ['board_task_create', { channel: 'bots/alice', text: 'denied-write' }],
  ]) {
    const answer = await call(base, name, args, bob)
    assert.doesNotMatch(JSON.stringify(answer), /alice-private/, name)
    if (writes(taskId).some(([write]) => write === name)) assert.equal(answer.result.isError, true, `${name}: ${JSON.stringify(answer)}`)
  }
  assert.equal(rows(dir, content), before)

  // No identity of its own: nothing without a person's Caverna token for this resource.
  const anonymous = await fetch(`${base}${ENDPOINT}`, { method: 'POST', body: '{}' })
  assert.equal(anonymous.status, 401)
  assert.match(anonymous.headers.get('www-authenticate'), /resource_metadata=/)
  assert.equal((await rpc(base, 'tools/list', {}, { tokenOptions: { aud: ORIGIN } })).status, 401)
  assert.equal((await rpc(base, 'tools/list', {}, { scope: 'user' })).status, 403)
  assert.equal((await rpc(base, 'tools/list', {}, { headers: { dpop: 'x' } })).status, 401)
  const forged = await fetch(`${base}/api/board/me`, { headers: { authorization: `Bearer board-private-mcp-${'0'.repeat(64)}` } })
  assert.equal(forged.status, 403)

  // Bob leaves the membership.
  await sendPhoto(base, photo(2, ['u_1']))
  for (const [method, params] of [
    ['tools/list', {}],
    ['tools/call', { name: 'board_threads', arguments: {} }],
    ['tools/call', { name: 'board_task', arguments: { id: openId } }],
    ['tools/call', { name: 'board_post', arguments: { channel: 'babel', text: 'denied-write' } }],
  ]) {
    const answer = await rpc(base, method, params, bob)
    assert.equal(answer.status, 401, answer.text)
    assert.doesNotMatch(answer.text, /open task|tools/)
  }
  assert.equal(rows(dir, content), before)
})
