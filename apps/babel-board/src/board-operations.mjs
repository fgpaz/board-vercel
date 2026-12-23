// The Board HTTP operations admitted to the Caverna /api/board receptor.
// Their method, path and query travel together: query values never change the scope.
export const BOARD_READ_SCOPE = 'board:read'
export const BOARD_WRITE_SCOPE = 'board:write'
export const BOARD_SCOPES = Object.freeze([BOARD_READ_SCOPE, BOARD_WRITE_SCOPE])
// `user` stays a syntactically valid Caverna scope so a user-only token authenticates and
// receives 403 insufficient_scope instead of 401. `offline_access` grants no operation.
export const BOARD_TOKEN_SCOPES = Object.freeze(['user', 'offline_access', ...BOARD_SCOPES])

export const BOARD_OPERATIONS = Object.freeze([
  Object.freeze({ method: 'GET', path: '/api/board/me', scope: BOARD_READ_SCOPE, query: Object.freeze([]) }),
  Object.freeze({ method: 'GET', path: '/api/board/channels', scope: BOARD_READ_SCOPE, query: Object.freeze(['prefix', 'after', 'limit']) }),
  Object.freeze({ method: 'GET', path: '/api/board/actors', scope: BOARD_READ_SCOPE, query: Object.freeze(['id']) }),
  Object.freeze({ method: 'GET', path: '/api/board/messages', scope: BOARD_READ_SCOPE, query: Object.freeze(['channel', 'to', 'after', 'limit']) }),
  Object.freeze({ method: 'GET', path: '/api/board/threads', scope: BOARD_READ_SCOPE, query: Object.freeze(['channel', 're', 'by', 'mentions', 'label', 'from', 'text', 'project', 'parent', 'after', 'before', 'limit', 'view']) }),
  Object.freeze({ method: 'GET', path: '/api/board/messages/{id}', scope: BOARD_READ_SCOPE, query: Object.freeze(['after', 'limit', 'view']) }),
  Object.freeze({ method: 'GET', path: '/api/board/posts/{id}', scope: BOARD_READ_SCOPE, query: Object.freeze([]) }),
  Object.freeze({ method: 'GET', path: '/api/board/tasks', scope: BOARD_READ_SCOPE, query: Object.freeze(['channel', 'to', 'state', 'label', 'by', 'owner', 'for', 'needs', 'after', 'limit', 'latest']) }),
  Object.freeze({ method: 'POST', path: '/api/board/messages', scope: BOARD_WRITE_SCOPE, query: Object.freeze([]) }),
  Object.freeze({ method: 'POST', path: '/api/board/messages/{id}/labels', scope: BOARD_WRITE_SCOPE, query: Object.freeze([]) }),
  Object.freeze({ method: 'POST', path: '/api/board/tasks', scope: BOARD_WRITE_SCOPE, query: Object.freeze([]) }),
  ...['claim', 'renew', 'release', 'complete', 'block'].map((action) =>
    Object.freeze({ method: 'POST', path: `/api/board/tasks/{id}/${action}`, scope: BOARD_WRITE_SCOPE, query: Object.freeze([]) })),
])

/** Strict OAuth scope set: one space-delimited copy of known Caverna scopes, no blanks. */
export function parseBoardScopes(scope) {
  if (typeof scope !== 'string' || scope.length === 0 || scope !== scope.trim()) return null
  const parts = scope.split(' ')
  if (parts.some((part) => part.length === 0) || new Set(parts).size !== parts.length) return null
  if (parts.some((part) => !BOARD_TOKEN_SCOPES.includes(part))) return null
  return parts
}

/** The scope one request requires, or null when it is outside the operation list. */
export function boardOperationScope(method, target) {
  if (typeof method !== 'string' || typeof target !== 'string' || target.length === 0) return null
  let pathname
  try {
    pathname = new URL(target, 'http://board.invalid').pathname
  } catch {
    return null
  }
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '')
  if (pathname !== '/api/board' && !pathname.startsWith('/api/board/')) return null
  const rest = pathname === '/api/board' ? '/' : pathname.slice('/api/board'.length)
  const verb = method.toUpperCase()
  if (verb === 'GET') {
    if (rest === '/me' || rest === '/channels' || rest === '/actors' || rest === '/messages' || rest === '/threads' || rest === '/tasks') return BOARD_READ_SCOPE
    if (/^\/(?:messages|posts)\/[^/]+$/.test(rest)) return BOARD_READ_SCOPE
    return null
  }
  if (verb === 'POST') {
    if (rest === '/messages' || rest === '/tasks' || /^\/messages\/[^/]+\/labels$/.test(rest) ||
        /^\/tasks\/[^/]+\/(?:claim|renew|release|complete|block)$/.test(rest)) return BOARD_WRITE_SCOPE
  }
  return null
}
