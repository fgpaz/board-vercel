import { serviceSub } from './access.mjs'

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

/** Reconcile the tenant's seed grants from configuration on every startup. */
export async function ensureAccessGrants(board, issuer, people, installations) {
  const existing = await board.grants()
  let writes = 0
  const desired = [
    { principal: { kind: 'all-users' }, can: { '*': 'all', 'c/': [] } },
    ...[...people.values()].filter((person) => person.admin).map((person) => ({
      principal: { kind: 'user', userId: person.name }, can: { '*': 'all', 'c/': 'all' },
    })),
  ]

  for (const seed of desired) {
    const grant = existing.find((item) => item.principals?.some((principal) => same(principal, seed.principal)))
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
