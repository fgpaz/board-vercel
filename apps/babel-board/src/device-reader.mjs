// The private device-reader response gate. It verifies a dedicated workflow identity against
// Board's own persisted grant generation before and after the read, buffers the body, and only
// then releases bytes with the generation obtained from that authority. No listener or route is
// opened here; the caller supplies the authenticated private ingress.
import { AsyncLocalStorage } from 'node:async_hooks'
import { requestTargets } from './request-target.mjs'
import { validBoardChannel } from './caverna-installations.mjs'

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exactKeys = (value, allowed) => plain(value) && Object.keys(value).every(key => allowed.includes(key))
const denied = () => new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } })
const isDate = value => value instanceof Date && Number.isFinite(value.getTime())

function relativePath(requestUrl, destination) {
  let url, base
  try { url = new URL(requestUrl); base = new URL(destination) } catch { return null }
  if (url.origin !== base.origin) return null
  const prefix = base.pathname === '/' ? '' : base.pathname
  if (prefix && !url.pathname.startsWith(prefix + '/')) return null
  return prefix ? url.pathname.slice(prefix.length) : url.pathname
}

function exactGrant(grant, issuer, subject, channel) {
  if (!plain(grant) || !Array.isArray(grant.principals) || grant.principals.length !== 1) return false
  const p = grant.principals[0]
  if (!plain(p) || p.kind !== 'oidc' || p.issuer !== issuer || !exactKeys(p.claims, ['sub']) || p.claims.sub !== subject) return false
  return plain(grant.can) && Object.keys(grant.can).length === 1 && Object.keys(grant.can)[0] === channel
    && Array.isArray(grant.can[channel]) && grant.can[channel].length === 1 && grant.can[channel][0] === 'read'
}

export async function deviceReaderAuthority(trust, identity, binding = null) {
  if (!trust || typeof trust.grants !== 'function' || typeof trust.grantGeneration !== 'function') return null
  const facts = identity?.facts
  const reader = facts?.deviceReader
  const issuer = facts?.iss
  const subject = facts?.claims?.sub
  if (identity?.kind !== 'workflow' || typeof issuer !== 'string' || typeof subject !== 'string'
    || !plain(reader) || typeof reader.routeRef !== 'string' || typeof reader.destination !== 'string'
    || !validBoardChannel(reader.channel)) return null
  if (binding) {
    if (binding.kind !== 'reader' || binding.subject !== subject || binding.issuer !== issuer ||
      binding.routeRef !== reader.routeRef || binding.channel !== reader.channel ||
      binding.destination !== reader.destination || identity.handle !== subject) return null
  } else if (subject !== `service-reader:${reader.routeRef}` || identity.handle !== reader.routeRef) return null
  let expectedId
  try { expectedId = `oidc:${new URL(issuer).host.toLowerCase()}:${subject}` } catch { return null }
  if (identity.id !== expectedId) return null
  const grants = await trust.grants()
  const matching = grants.filter(grant => exactGrant(grant, issuer, subject, reader.channel))
  if (matching.length !== 1) return null
  const current = await trust.grantGeneration(matching[0].id)
  if (!current || !plain(current.grant) || current.grant.id !== matching[0].id
    || !exactGrant(current.grant, issuer, subject, reader.channel)
    || typeof current.generation !== 'string' || !/^g[1-9][0-9]*\.r[0-9]+$/.test(current.generation)) return null
  return current.generation
}

function validMessage(message, channel) {
  return plain(message) && message.channel === channel
}

export function validDeviceReaderResult(path, body, identity, now) {
  if (!plain(body)) return false
  const reader = identity.facts.deviceReader
  const channel = reader.channel
  const id = identity.id
  if (path === '/me') {
    if (body.principal !== id || body.kind !== 'workflow' || body.actor !== id || body.profile !== null) return false
    if (typeof body.expiresAt !== 'string') return false
    const deadline = Date.parse(body.expiresAt)
    return Number.isFinite(deadline) && new Date(deadline).toISOString() === body.expiresAt
      && deadline <= identity.expiresAt.getTime() && deadline > now
  }
  if (path === '/channels') {
    return Array.isArray(body.channels) && body.channels.every(c => plain(c) && c.path === channel)
  }
  if (path === '/events') {
    return typeof body.cursor === 'string' && Array.isArray(body.events) && body.events.every(e => plain(e)
      && (e.payload?.channel === channel || validMessage(e.message, channel))
      && (!e.message || validMessage(e.message, channel))
      && (!e.payload?.channel || e.payload.channel === channel))
  }
  if (path === '/tasks') {
    return typeof body.cursor === 'string' && Array.isArray(body.tasks)
      && body.tasks.every(t => plain(t) && validMessage(t.message, channel) && (!t.last || validMessage(t.last, channel)))
  }
  const message = /^\/messages\/([1-9][0-9]{0,15})$/.exec(path)
  if (message) {
    return validMessage(body.message, channel) && body.message.id === message[1]
      && Array.isArray(body.replies) && body.replies.every(reply => validMessage(reply, channel))
  }
  return false
}

export function createDeviceReaderGate({ trust, clock = Date.now } = {}) {
  if (!trust || typeof trust.grants !== 'function' || typeof trust.grantGeneration !== 'function')
    throw new TypeError('device reader gate requires internal grant authority')
  const context = new AsyncLocalStorage()
  const targets = requestTargets()

  // Only the verifier may attach a reader to this request; never add host
  // fields to the principal returned by the public OIDC verifier.
  const bindReader = (identity, binding, current) => {
    const store = context.getStore()
    if (!store || store.bound || typeof current !== 'function' || !identity?.facts) return false
    const {channel,routeRef,destination} = binding
    store.bound = {identity,binding:{...binding},current,reader:{channel,routeRef,destination}}
    return true
  }
  const wrapAuthenticate = (authenticate) => async (request) => {
    const identity = await targets.wrap(authenticate)(request)
    const store = context.getStore()
    // A reader identity is never valid outside the response gate's boundary.
    if (!store) return identity?.facts?.deviceReader ? null : identity
    if (store.privateOnly && !store.bound) return null
    if (store.bound && store.bound.identity !== identity) return null
    if (!store.bound && !identity?.facts?.deviceReader) return identity
    if (!isDate(identity.expiresAt) || identity.expiresAt.getTime() <= clock()) return null
    const view = store.bound ? {...identity,facts:{...identity.facts,deviceReader:store.bound.reader}} : identity
    const generation = await deviceReaderAuthority(trust, view, store.bound?.binding)
    if (!generation) return null
    if (request.headers?.get('x-board-grant-generation') !== generation) return null
    store.identity = view
    store.generation = generation
    return identity
  }

  const guardResponse = async (store, request, response) => {
    if (response.status !== 200) return response
    const identity = store.identity
    if (!isDate(identity.expiresAt) || identity.expiresAt.getTime() <= clock()) return denied()
    let body
    try { body = await response.arrayBuffer() } catch { return denied() }
    if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) return denied()
    let parsed
    try { parsed = JSON.parse(new TextDecoder().decode(body)) } catch { return denied() }
    const path = relativePath(request.url, identity.facts.deviceReader.destination)
    if (!path || !validDeviceReaderResult(path, parsed, identity, clock())) return denied()
    if (store.bound) {
      try { if (await store.bound.current() !== true) return denied() } catch { return denied() }
    }
    const authority = await deviceReaderAuthority(trust, identity, store.bound?.binding)
    if (!authority || authority !== store.generation || request.headers.get('x-board-grant-generation') !== authority
      || !isDate(identity.expiresAt) || identity.expiresAt.getTime() <= clock()) return denied()
    const headers = new Headers(response.headers)
    headers.set('cache-control', 'no-store')
    headers.set('x-board-grant-generation', authority)
    return new Response(body, { status: 200, headers })
  }

  const fetchPrivate = (app, request) => context.run({privateOnly:true}, async () => {
    const response = await targets.fetch(app,request)
    const store = context.getStore()
    if (!store?.bound || !store.identity || response.status !== 200) return denied()
    return guardResponse(store,request,response)
  })

  const fetch = (app, request) => context.run({}, async () => {
    const response = await targets.fetch(app, request)
    const store = context.getStore()
    if (!store?.identity) return response
    return guardResponse(store, request, response)
  })

  return { wrapAuthenticate, fetch, fetchPrivate, guardResponse, bindReader }
}
