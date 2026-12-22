// A deployment can bind a verified Caverna reader device to an existing Board installation.
// The binding creates a dedicated workflow principal, never a person and never an installation
// principal; claims, photos and token fields cannot create or rename installations.
const ROUTE_REF = /^[a-z0-9][a-z0-9-]{0,63}$/
const CHANNEL = /^[^/\s*]+(?:\/[^/\s*]+)*$/
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const q = (value) => typeof value === 'string' && value.length > 0 && value === value.trim()

export function validBoardChannel(value) {
  return q(value) && CHANNEL.test(value) && !value.split('/').some(part => part === '.' || part === '..')
}

export function deviceReaderSubject(routeRef) {
  if (!q(routeRef) || !ROUTE_REF.test(routeRef)) throw new TypeError('invalid reader routeRef')
  return `service-reader:${routeRef}`
}

export function deviceBindings(raw, installations, audience) {
  let rows
  try { rows = JSON.parse(raw ?? '[]') } catch { throw new TypeError('invalid device bindings') }
  if (!Array.isArray(rows)) throw new TypeError('invalid device bindings')
  if (!q(audience) || !audience.startsWith('https://') || audience.endsWith('/')) throw new TypeError('invalid board audience')
  const devices = new Map()
  const keys = new Set()
  const names = new Set()
  const routes = new Set()
  for (const row of rows) {
    if (!plain(row) || Object.keys(row).length !== 7) throw new TypeError('invalid or ambiguous device binding')
    const { subject, device, jkt, installation, routeRef, destination, channel } = row
    const node = [...installations.values()].find(entry => entry.name === installation)
    if (!node || ![subject, device, jkt, installation, routeRef, destination, channel].every(q)
      || !/^[A-Za-z0-9_-]{43}$/.test(jkt)
      || !ROUTE_REF.test(routeRef)
      || destination !== audience
      || !validBoardChannel(channel)
      || devices.has(device) || keys.has(jkt) || names.has(installation) || routes.has(routeRef))
      throw new TypeError('invalid or ambiguous device binding')
    devices.set(device, { subject, jkt, node, routeRef, destination, channel })
    keys.add(jkt)
    names.add(installation)
    routes.add(routeRef)
  }
  return devices
}

// Scope is a ceiling on the existing ACL. Reader tokens are read-only and may only reach
// the five snapshots/event operations the private reader contract requires.
export function deviceOperation(method, uri, scope, audience) {
  if (!q(uri) || !q(audience) || !uri.startsWith(audience + '/') || typeof scope !== 'string') return false
  const scopes = scope.split(' ')
  if (scopes.length === 0 || !scopes.includes('board:read')
    || scopes.some(s => s !== 'board:read' && s !== 'offline_access')) return false
  if (method !== 'GET') return false
  const path = uri.slice(audience.length)
  return /^\/(?:me|channels|events|tasks|messages\/[1-9][0-9]{0,15})$/.test(path)
}

// Request-shape guard for the fixed-channel reader contract. Board grants and the final
// response gate still decide the data; this refuses another channel or a profile before work.
export function deviceRequestAllowed(request, entry, audience) {
  if (!request || request.method !== 'GET' || !plain(entry) || !validBoardChannel(entry.channel)) return false
  if (!request.headers || typeof request.headers.has !== 'function' || request.headers.has('x-board-profile')) return false
  if (typeof request.url !== 'string') return false
  let url
  try { url = new URL(request.url) } catch { return false }
  if (!q(audience)) return false
  const base = new URL(audience)
  if (url.origin !== base.origin) return false
  const prefix = base.pathname === '/' ? '' : base.pathname
  if (prefix && !url.pathname.startsWith(prefix + '/')) return false
  const path = prefix ? url.pathname.slice(prefix.length) : url.pathname
  if (!/^\/(?:me|channels|events|tasks|messages\/[1-9][0-9]{0,15})$/.test(path)) return false
  const params = url.searchParams
  const onlyOnce = keys => keys.every(key => params.getAll(key).length <= 1)
  const allowed = path === '/me' ? []
    : path === '/channels' ? ['prefix', 'limit']
      : path === '/events' ? ['channel', 'after', 'wait', 'all', 'last']
        : path === '/tasks' ? ['channel', 'state', 'for', 'after', 'limit']
          : ['limit', 'after']
  for (const key of new Set(params.keys())) if (!allowed.includes(key)) return false
  if (!onlyOnce(allowed)) return false
  if (path === '/channels' && params.has('prefix') && params.get('prefix') !== entry.channel) return false
  if ((path === '/events' || path === '/tasks') && params.has('channel') && params.get('channel') !== entry.channel) return false
  return true
}
