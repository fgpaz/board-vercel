import { serviceSub } from './access.mjs'

// Key order differs between stored and seeded forms: compare canonically.
const canon = (value) => Array.isArray(value) ? value.map(canon)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canon(value[key])]))
  : value
const same = (left, right) => JSON.stringify(canon(left)) === JSON.stringify(canon(right))
// Board stores a user principal with `email: null`; a seed names it without.
const bare = (principal) => Object.fromEntries(Object.entries(principal).filter(([, value]) => value !== null))
/** A grant a seed owns: it names that principal alone, and says one of the seed's shapes, current or earlier. */
const seeded = (grant, seed, shapes) => grant.principals?.length === 1 && same(bare(grant.principals[0]), seed.principal)
  && shapes.some((shape) => same(grant.can, shape))

/**
 * Upstream's starting grants (g1 `all-users`, g2 `all-projects`, g3 `all-apps`), exactly as a board
 * begins with them. The v3 seeds close the families they left open, in place: without these shapes a
 * fresh board would keep `* = all` alongside the seeds, leaving `shared/` (and with it `shared/v2/`)
 * open to everyone.
 */
const STARTING = {
  base: { '*': 'all' },
  projects: { '*': ['read', 'post', 'react', 'label', 'sync'] },
  apps: { '*': ['read', 'post', 'react', 'label'] },
}

/**
 * The shapes every seed had before v3 (02/12/2026). A grant of one is that seed's own: the reconciler
 * updates it in place, so changing a seed's patterns leaves no duplicate and no orphan. Append the
 * shape a seed has now whenever its patterns change again.
 */
const LEGACY = {
  base: { '*': 'all', 'c/': [], 'config/': ['read'] },
  projects: { '*': ['read', 'post', 'react', 'label', 'sync'], 'config/': ['read'] },
  apps: { '*': ['read', 'post', 'react', 'label'], 'config/': ['read'] },
  admin: { '*': 'all', 'c/': 'all' },
}

/**
 * The tenant's channel design v3: each family has one audience rule, and nothing is `* = all` but a
 * channel the design names. `config` is one thread per tenant key: everyone reads, administrators
 * write; `config/<person>/` is that person's. `babel/` keeps the access the history already assumes.
 */
const BASE = {
  '*': [],
  'babel/': 'all',
  'c/': [],
  'config': ['read'],
  'config/': [],
  'bots/': [],
  'shared/': [],
  'project/': [],
}
const UPLINK = ['read', 'post', 'react', 'label', 'sync']
const UPAPP = ['read', 'post', 'react', 'label']
/** What upstream's starting grants keep, now that the v3 families are named: the history and shared channels, `config` to read. */
const upstream = (permissions) => ({
  '*': permissions,
  'babel/': permissions,
  'c/': permissions,
  'config': ['read'],
  'config/': [],
  'bots/': [],
  'shared/': [],
  'project/': [],
})
const adminCan = (people) => ({
  ...BASE,
  '*': 'all',
  'babel/': 'all',
  'c/': 'all',
  'config': 'all',
  [`bots/${people}/`]: 'all',
  [`config/${people}/`]: 'all',
})
/**
 * The administrator's v3 shape while `shared/` was manageable (02/12/2026, 6be156f4): sharing no
 * longer needs it, since `/babel/share` grants each people-set with the server's own authority.
 */
const adminShared = (people) => ({ ...adminCan(people), 'shared/': 'all' })
/** A person's own channel and their personal configuration: nobody else's. */
const personal = (person) => ({ [`bots/${person}/`]: 'all', [`config/${person}/`]: 'all' })

/** Every seed the tenant's configuration implies, each naming one principal. */
function seeds(issuer, people) {
  const configured = [...people.values()]
  const admin = (userId) => ({ kind: 'user', userId })
  const installation = (person) => ({ kind: 'oidc', issuer, claims: { sub: `installation:${person}:*` } })
  const seed = (principal, can, legacy) => ({ principal, can, legacy })
  return [
    // People and their installations: the history channel, the shared channels already granted to
    // each set of people, and their own bots/ and config/<person>/.
    seed({ kind: 'all-users' }, BASE, [LEGACY.base, STARTING.base]),
    seed({ kind: 'oidc', issuer, claims: { sub: 'installation:*' } }, BASE, [LEGACY.base]),
    // Upstream's starting grants stay seeded; the v3 families are closed to them too.
    seed({ kind: 'all-projects', environments: ['production', 'preview', 'development'] }, upstream(UPLINK), [LEGACY.projects, STARTING.projects]),
    seed({ kind: 'all-apps' }, upstream(UPAPP), [LEGACY.apps, STARTING.apps]),
    // Administrators write the tenant's configuration, in `config` and in their own channel.
    ...configured.filter((person) => person.admin).flatMap((person) => [
      seed(admin(person.name), adminCan(person.name), [LEGACY.admin, adminShared(person.name)]),
      seed(installation(person.name), adminCan(person.name), [LEGACY.admin, adminShared(person.name)]),
    ]),
    // Everyone else: their own bots/ and config/<person>/, nothing more.
    ...configured.filter((person) => !person.admin).flatMap((person) => [
      seed(admin(person.name), personal(person.name), []),
      seed(installation(person.name), personal(person.name), []),
    ]),
  ]
}

/** Reconcile the tenant's seed grants from configuration on every startup. */
export async function ensureAccessGrants(board, issuer, people, installations) {
  const existing = await board.grants()
  let writes = 0

  for (const seed of seeds(issuer, people)) {
    const [grant, ...repeated] = existing.filter((item) => seeded(item, seed, [seed.can, ...seed.legacy]))
    // Earlier startups added a seed again when they missed the stored form: keep one.
    for (const extra of repeated) {
      await board.revokeGrant(extra.id)
      writes++
    }
    if (!grant) {
      await board.createGrants([{ principals: [seed.principal], can: seed.can }])
      writes++
    } else if (!same(grant.can, seed.can)) {
      await board.updateGrant(grant.id, { can: seed.can })
      writes++
    }
  }

  const oldNodeSubs = new Set([...installations.keys()].map(serviceSub))
  for (const grant of existing) {
    const legacy = grant.principals?.some((principal) => principal.kind === 'oidc'
      && principal.issuer === issuer
      && (typeof principal.claims?.sub === 'string' ? oldNodeSubs.has(principal.claims.sub)
        : Array.isArray(principal.claims?.sub) && principal.claims.sub.some((sub) => oldNodeSubs.has(sub))))
    if (legacy) {
      await board.revokeGrant(grant.id)
      writes++
    }
  }
  return writes
}
