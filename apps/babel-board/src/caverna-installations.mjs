// A deployment can bind a verified Caverna device to an existing Board workflow.
// Neither claims nor a membership photo can create or rename installations.
export function deviceBindings(raw, installations) {
  let rows
  try { rows = JSON.parse(raw ?? '[]') } catch { throw new TypeError('invalid device bindings') }
  if (!Array.isArray(rows)) throw new TypeError('invalid device bindings')
  const devices = new Map()
  const keys = new Set()
  const names = new Set()
  for (const row of rows) {
    const { subject, device, jkt, installation } = row ?? {}
    const node = [...installations.values()].find(entry => entry.name === installation)
    if (!node || ![subject, device, jkt].every(v => typeof v === 'string' && v && v === v.trim())
      || !/^[A-Za-z0-9_-]{43}$/.test(jkt) || Object.keys(row).length !== 4
      || devices.has(device) || keys.has(jkt) || names.has(installation))
      throw new TypeError('invalid or ambiguous device binding')
    devices.set(device, { subject, jkt, node })
    keys.add(jkt)
    names.add(installation)
  }
  return devices
}

// Scope is a ceiling on the existing ACL. New routes require explicit review.
export function deviceOperation(method, uri, scope, audience) {
  if (!uri?.startsWith(audience + '/') || typeof scope !== 'string') return false
  const scopes = scope.split(' ')
  if (!scopes.includes('board:read') || scopes.some(s => !['board:read', 'board:write', 'offline_access'].includes(s))) return false
  const path = uri.slice(audience.length)
  if (method === 'GET') return /^\/(?:me|openapi\.json|actors|threads|tasks|messages(?:\/[0-9]+)?|events|channels)$/.test(path)
  return method === 'POST' && scopes.includes('board:write')
    && /^\/(?:messages|tasks(?:\/[0-9]+\/(?:claim|renew|release|complete|block))?)$/.test(path)
}
