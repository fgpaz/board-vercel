import { serviceSub } from './access.mjs'

// Key order differs between stored and seeded forms: compare canonically.
const canon = (value) => Array.isArray(value) ? value.map(canon)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canon(value[key])]))
  : value
const same = (left, right) => JSON.stringify(canon(left)) === JSON.stringify(canon(right))
// Board stores a user principal with `email: null`; a seed names it without.
const bare = (principal) => Object.fromEntries(Object.entries(principal).filter(([, value]) => value !== null))
/** A seed's grant: it names that principal alone, only on the seed's patterns (`*`, `c/`, `config/`), never a shared channel's. */
const seeded = (grant, seed) => grant.principals?.length === 1 && same(bare(grant.principals[0]), seed.principal)
  && Object.keys(grant.can ?? {}).every((pattern) => Object.hasOwn(seed.can, pattern))

/** Reconcile the tenant's seed grants from configuration on every startup. */
export async function ensureAccessGrants(board, issuer, people, installations) {
  const existing = await board.grants()
  let writes = 0
  // `config/` holds the tenant's settings (one thread per key): everyone reads, only administrators write.
  const config = { 'config/': ['read'] }
  const desired = [
    { principal: { kind: 'all-users' }, can: { '*': 'all', 'c/': [], ...config } },
    // Installations are workflows, outside all-users: the same base access, by their sub prefix.
    { principal: { kind: 'oidc', issuer, claims: { sub: 'installation:*' } }, can: { '*': 'all', 'c/': [], ...config } },
    // Upstream's starting grants g2 and g3 also post everywhere: same cap on `config/`.
    { principal: { kind: 'all-projects', environments: ['production', 'preview', 'development'] }, can: { '*': ['read', 'post', 'react', 'label', 'sync'], ...config } },
    { principal: { kind: 'all-apps' }, can: { '*': ['read', 'post', 'react', 'label'], ...config } },
    ...[...people.values()].filter((person) => person.admin).flatMap((person) => [
      { principal: { kind: 'user', userId: person.name }, can: { '*': 'all', 'c/': 'all' } },
      { principal: { kind: 'oidc', issuer, claims: { sub: `installation:${person.name}:*` } }, can: { '*': 'all', 'c/': 'all' } },
    ]),
  ]

  for (const seed of desired) {
    const [grant, ...repeated] = existing.filter((item) => seeded(item, seed))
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
