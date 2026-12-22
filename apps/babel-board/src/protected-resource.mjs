import { BOARD_SCOPES } from './board-operations.mjs'

/** RFC 9728 metadata for Board's API resource and its 401 challenge. */
export const BOARD_RESOURCE_PATH = '/api/board'
export const BOARD_RESOURCE_WELL_KNOWN = '/.well-known/oauth-protected-resource'

export function protectedResource({ origin, issuer, scopes = BOARD_SCOPES }) {
  const base = new URL(origin)
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/')
    throw new TypeError('Board resource origin must be a public https origin')
  const server = new URL(issuer)
  if (server.protocol !== 'https:' || server.username || server.password || server.search || server.hash)
    throw new TypeError('Caverna issuer must be a public https issuer')
  if (!Array.isArray(scopes) || scopes.length === 0 || scopes.some((scope) => typeof scope !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(scope)))
    throw new TypeError('Board resource scopes must be a non-empty list of scope names')
  const resource = `${base.origin}${BOARD_RESOURCE_PATH}`
  const metadataPath = `${BOARD_RESOURCE_WELL_KNOWN}${BOARD_RESOURCE_PATH}`
  const challengeFor = (scope = scopes[0]) => {
    if (!scopes.includes(scope)) throw new TypeError(`unknown Board resource scope: ${String(scope)}`)
    return `Bearer resource_metadata="${base.origin}${metadataPath}", scope="${scope}"`
  }
  return {
    resource,
    metadataPath,
    metadata: {
      resource,
      authorization_servers: [server.origin + (server.pathname === '/' ? '' : server.pathname.replace(/\/$/, ''))],
      scopes_supported: [...scopes],
      bearer_methods_supported: ['header'],
    },
    challenge: challengeFor(scopes[0]),
    challengeFor,
  }
}
