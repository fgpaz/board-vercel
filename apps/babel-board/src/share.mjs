/**
 * Sharing one channel with a set of people, without an administrator: `POST /babel/share` names the
 * people, the server makes the one grant with its own authority, and the seed reconciler never
 * touches it (it names one principal per grant; a share names at least two).
 */

import { createHash } from 'node:crypto'
import { compileAccess, PERMISSIONS } from '@vercel/board/access'
import { HttpError } from '@vercel/board/local-server'

/** Where a share is asked for, and how the server publishes it in `/openapi.json`. */
export const SHARE_PATH = '/babel/share'
export const shareOpenApi = {
  post: {
    operationId: 'shareChannel',
    security: [{ bearerAuth: [] }],
    summary: 'Share a channel with a set of people, whoever you are',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            type: 'object',
            additionalProperties: false,
            required: ['people'],
            properties: { people: { type: 'array', minItems: 1, maxItems: 31, items: { type: 'string', maxLength: 64 } } },
          },
        },
      },
    },
    responses: {
      200: {
        description: 'The one grant of the people-set',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['channel', 'grant', 'created'],
              properties: { channel: { type: 'string' }, grant: { type: 'string' }, created: { type: 'boolean' } },
            },
          },
        },
      },
    },
  },
}

/** The permissions a shared people-set gets. */
export const SHARE_CAN = ['read', 'post', 'react', 'label']

/**
 * The subspace reserved for new share channels. v1 named them `shared/<people joined by ->/`, one
 * path segment under `shared/`; a v2 channel adds another segment, so no v1 name can ever equal a
 * v2 one, whatever the people are called (`-` and `_` are both legal in a name).
 */
export const SHARE_V2_ROOT = 'shared/v2/'

/** How much of the digest names a v2 channel: 128 bits, well inside the channel path limit. */
const SHARE_ID_LENGTH = 32

/** The canonical form of a people-set: sorted, deduplicated, as one JSON array. */
export const shareCanonical = (names) => JSON.stringify([...new Set(names)].sort())

/** A v2 channel's name: a digest of the canonical people-set. Only the exact principals decide. */
export const shareChannel = (names) =>
  `${SHARE_V2_ROOT}${createHash('sha256').update(shareCanonical(names)).digest('hex').slice(0, SHARE_ID_LENGTH)}`

/** A refusal the route answers as JSON, with the status and code its caller reads. */
export class ShareError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

/**
 * The person a verified identity is, by `BOARD_PEOPLE`: a person's login or any of their
 * installations (whose facts carry their owner's person and email). Null for anyone else.
 */
export function shareRequester(identity, people) {
  const email = identity?.facts?.claims?.email
  if (typeof email === 'string') {
    const found = [...people.values()].find((person) => person.email.toLowerCase() === email.toLowerCase())
    if (found) return found.name
  }
  if (identity?.kind === 'person' && people.has(identity.handle)) return identity.handle
  return null
}

/**
 * The people a share names, sorted: the caller's own person always joins them. `unknown_person`
 * names the first name `BOARD_PEOPLE` doesn't have; a set of one is no share.
 */
export function sharePeople(body, caller, people) {
  const asked = body?.people
  if (!Array.isArray(asked)) throw new ShareError(400, 'invalid_people', 'the body names the people to share with: {"people": ["name", ...]}')
  for (const name of asked) {
    if (typeof name === 'string' && people.has(name)) continue
    throw new ShareError(400, 'unknown_person', `unknown person: ${typeof name === 'string' ? name : JSON.stringify(name)}`)
  }
  const names = [...new Set([caller, ...asked])].sort()
  if (names.length < 2) throw new ShareError(400, 'invalid_people', 'a share names two or more people, the caller included')
  return names
}

// Key order differs between stored and seeded forms: compare canonically.
const canon = (value) => Array.isArray(value) ? value.map(canon)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canon(value[key])]))
  : value
const same = (left, right) => JSON.stringify(canon(left)) === JSON.stringify(canon(right))
// Board stores a user principal with `email: null`; a created one names it without.
const bare = (principal) => Object.fromEntries(Object.entries(principal).filter(([, value]) => value !== null))
const principalKey = (principal) => JSON.stringify(canon(bare(principal)))

/** The grant a share of `names` makes, and what each principal of it is. */
export function shareGrantInput(issuer, names) {
  const people = [...new Set(names)].sort()
  const channel = shareChannel(people)
  const principals = people.flatMap((person) => [
    { kind: 'user', userId: person },
    { kind: 'oidc', issuer, claims: { sub: `installation:${person}:*` } },
  ])
  const can = { [`${channel}/`]: SHARE_CAN }
  return { channel, principals, can }
}

/**
 * The permissions a grant's `can` gives on `channel`, by Board's own matcher. A `can` it can't read
 * is treated as covering the channel: this check refuses, it never guesses in favour of sharing.
 */
function reaches(can, subtree) {
  try {
    const access = compileAccess(can).narrow({ [`${subtree}/`]: 'all' })
    return PERMISSIONS.some((permission) => access.anywhere(permission))
  } catch {
    return true
  }
}

/** A v2 channel's shape: one 32-hex id, no further segments. */
const SHARE_ID = /^shared\/v2\/([0-9a-f]{32})$/
/** Whether `grant` is exactly the share of `channel`: its people-set's digest, and only the share's permissions. */
function canonicalShare(grant, channel, issuer) {
  const found = SHARE_ID.exec(channel)
  if (!found || !same(Object.keys(grant.can ?? {}).sort(), [`${channel}/`])) return false
  const can = grant.can[`${channel}/`]
  if (!Array.isArray(can) || !same([...can].sort(), [...SHARE_CAN].sort())) return false
  const users = []
  const installs = []
  for (const principal of grant.principals ?? []) {
    if (principal?.kind === 'user' && typeof principal.userId === 'string') users.push(principal.userId)
    else if (principal?.kind === 'oidc') installs.push(principal)
    else return false
  }
  const names = [...new Set(users)].sort()
  if (names.length < 2 || names.length !== users.length || installs.length !== names.length || typeof issuer !== 'string') return false
  const expected = shareGrantInput(issuer, names).principals.map(principalKey).sort()
  const actual = (grant.principals ?? []).map(principalKey).sort()
  return same(actual, expected) && shareChannel(names) === channel
}

/**
 * The share policy a deployment opts into: `board({ grantPolicy: shareGrantPolicy({ issuer }) })`.
 *
 * It runs at Board's authoritative grant mutation frontier (`createTrust`, before the conditional
 * append), so every ordinary path is covered alike: `POST /babel/share`, the startup seed
 * reconciler, and any API caller that may change grants. In the reserved `shared/v2/` subspace a
 * grant that gives access must be exactly one share: its principals must be the canonical
 * people-set of the channel's digest and its `can` only `SHARE_CAN` on that one channel. Anything
 * wider fails before the commit, even if it raced another write, and nothing on the route is what
 * makes it hold.
 *
 * Seeds that deny the subspace (`shared/ = []`) and revocations leave no grant giving access there,
 * so they pass. v1 `shared/<people>/` and `c/` channels aren't in the subspace: untouched.
 */
export function shareGrantPolicy({ issuer } = {}) {
  return function sharePolicy({ before, after }) {
    const was = new Map(before.map((grant) => [grant.id, grant]))
    for (const grant of after) {
      const old = was.get(grant.id)
      // Only what this write makes or changes is its business: untouched grants stand as they are.
      if (old && same({ principals: old.principals, can: old.can }, { principals: grant.principals, can: grant.can })) continue
      if (!reaches(grant.can, 'shared/v2')) continue
      const pattern = Object.keys(grant.can ?? {})[0]
      const channel = typeof pattern === 'string' && pattern.endsWith('/') ? pattern.slice(0, -1) : ''
      // Check the entire subtree, including more specific rules in every other grant.
      if (!canonicalShare(grant, channel, issuer)
        || after.some((other) => other.id !== grant.id && reaches(other.can, channel)))
        throw new HttpError(409, 'channel_not_exclusive', `${SHARE_V2_ROOT} is reserved for one share per people-set: this grant was not made by the share route`)
    }
  }
}

/**
 * Ensures the one grant of a share, with the board's own authority: an existing grant with the same
 * principals and pattern is answered, not duplicated. `created` says which it was. The exclusivity
 * the share needs is enforced at the grant frontier and checked again before reuse.
 */
export async function ensureShareGrant(board, issuer, names) {
  const { channel, principals, can } = shareGrantInput(issuer, names)
  const wanted = principals.map(principalKey).sort()
  const grants = await board.grants()
  const existing = grants.find((grant) => {
    const named = (grant.principals ?? []).map(principalKey).sort()
    return named.length === wanted.length && named.every((key, index) => key === wanted[index]) && same(grant.can, can)
  })
  if (existing) {
    if (!canonicalShare(existing, channel, issuer) || grants.some((other) => other.id !== existing.id && reaches(other.can, channel)))
      throw new ShareError(409, 'channel_not_exclusive', `${SHARE_V2_ROOT} is reserved for one share per people-set: this grant was not made by the share route`)
    return { channel, grant: existing.id, created: false }
  }
  try {
    const made = await board.createGrants([{ principals, can }])
    const grant = made?.grants?.[0]?.id
    if (!grant) throw new Error('the board answered no grant for the share it made')
    return { channel, grant, created: true }
  } catch (error) {
    // The grant frontier's refusal, answered generically: never the grants or people that made it.
    if (error instanceof HttpError && error.status === 409) throw new ShareError(409, error.code, error.message)
    throw error
  }
}
