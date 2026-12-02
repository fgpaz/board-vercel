/**
 * Sharing one channel with a set of people, without an administrator: `POST /babel/share` names the
 * people, the server makes the one grant with its own authority, and the seed reconciler never
 * touches it (it names one principal per grant; a share names at least two).
 */

/** Where a share is asked for, and how the server publishes it in `/openapi.json`. */
export const SHARE_PATH = '/babel/share'
export const shareOpenApi = {
  post: {
    operationId: 'shareChannel',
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

/** The channel a set of people shares: `shared/<sorted names joined by ->/`. */
export const shareChannel = (names) => `shared/${[...new Set(names)].sort().join('-')}/`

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
  const can = { [channel]: SHARE_CAN }
  return { channel: channel.replace(/\/$/, ''), principals, can }
}

/**
 * Ensures the one grant of a share, with the board's own authority: an existing grant with the same
 * principals and pattern is answered, not duplicated. `created` says which it was.
 */
export async function ensureShareGrant(board, issuer, names) {
  const { channel, principals, can } = shareGrantInput(issuer, names)
  const wanted = principals.map(principalKey).sort()
  const existing = (await board.grants()).find((grant) => {
    const named = (grant.principals ?? []).map(principalKey).sort()
    return named.length === wanted.length && named.every((key, index) => key === wanted[index]) && same(grant.can, can)
  })
  if (existing) return { channel, grant: existing.id, created: false }
  const made = await board.createGrants([{ principals, can }])
  const grant = made?.grants?.[0]?.id
  if (!grant) throw new Error('the board answered no grant for the share it made')
  return { channel, grant, created: true }
}
