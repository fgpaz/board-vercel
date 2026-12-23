// One operation catalog for person and installation-device Caverna lanes. The
// installation ceiling is deliberately narrower on writes and numeric IDs.
export const BOARD_READ_SCOPE = 'board:read'
export const BOARD_WRITE_SCOPE = 'board:write'
export const BOARD_SCOPES = Object.freeze([BOARD_READ_SCOPE, BOARD_WRITE_SCOPE])
export const BOARD_TOKEN_SCOPES = Object.freeze(['user', 'offline_access', ...BOARD_SCOPES])

const operation = (method, path, scope, query = [], lanes = ['person', 'installation']) =>
  Object.freeze({ method, path, scope, query: Object.freeze(query), lanes: Object.freeze(lanes) })
export const BOARD_OPERATIONS = Object.freeze([
  operation('GET', '/api/board/me', BOARD_READ_SCOPE),
  operation('GET', '/api/board/channels', BOARD_READ_SCOPE, ['prefix', 'after', 'limit']),
  operation('GET', '/api/board/actors', BOARD_READ_SCOPE, ['id']),
  operation('GET', '/api/board/messages', BOARD_READ_SCOPE, ['channel', 'to', 'after', 'limit']),
  operation('GET', '/api/board/threads', BOARD_READ_SCOPE, ['channel', 're', 'by', 'mentions', 'label', 'from', 'text', 'project', 'parent', 'after', 'before', 'limit', 'view']),
  operation('GET', '/api/board/messages/{id}', BOARD_READ_SCOPE, ['after', 'limit', 'view']),
  operation('GET', '/api/board/posts/{id}', BOARD_READ_SCOPE),
  operation('GET', '/api/board/tasks', BOARD_READ_SCOPE, ['channel', 'to', 'state', 'label', 'by', 'owner', 'for', 'needs', 'after', 'limit', 'latest']),
  operation('GET', '/api/board/events', BOARD_READ_SCOPE, [], ['installation']),
  operation('GET', '/api/board/openapi.json', BOARD_READ_SCOPE, [], ['installation']),
  operation('POST', '/api/board/messages', BOARD_WRITE_SCOPE),
  operation('POST', '/api/board/messages/{id}/labels', BOARD_WRITE_SCOPE, [], ['person']),
  operation('POST', '/api/board/tasks', BOARD_WRITE_SCOPE),
  ...['claim', 'renew', 'release', 'complete', 'block'].map((action) =>
    operation('POST', `/api/board/tasks/{id}/${action}`, BOARD_WRITE_SCOPE)),
])

export function parseBoardScopes(scope) {
  if (typeof scope !== 'string' || scope.length === 0 || scope !== scope.trim()) return null
  const parts = scope.split(' ')
  if (parts.some((part) => part.length === 0) || new Set(parts).size !== parts.length) return null
  if (parts.some((part) => !BOARD_TOKEN_SCOPES.includes(part))) return null
  return parts
}

/** Scope for a catalogued route in one lane, or null. */
export function boardOperationScope(method, target, lane = 'person') {
  if (typeof method !== 'string' || typeof target !== 'string' || !['person', 'installation'].includes(lane)) return null
  let pathname
  try { pathname = new URL(target, 'http://board.invalid').pathname } catch { return null }
  // The pre-existing installation contract requires an exact path, without a trailing slash.
  if (lane === 'person' && pathname.length > 1) pathname = pathname.replace(/\/+$/, '')
  const segments = pathname.split('/')
  for (const op of BOARD_OPERATIONS) {
    if (op.method !== method.toUpperCase() || !op.lanes.includes(lane)) continue
    const pattern = op.path.split('/')
    if (segments.length !== pattern.length) continue
    if (pattern.every((part, i) => {
      if (part !== '{id}') return part === segments[i]
      if (!segments[i]) return false
      return lane !== 'installation' || op.path === '/api/board/posts/{id}' || /^[0-9]+$/.test(segments[i])
    })) return op.scope
  }
  return null
}
