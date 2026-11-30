import { serviceSub } from './access.mjs'

/** Seed missing principals as ordinary upstream grants; leave operator-managed grants untouched. */
export async function ensureAccessGrants(board, issuer, nodes = new Map()) {
  const existing = await board.grants()
  const hasPrincipal = (kind, matches) => existing.some((grant) =>
    grant.principals.some((principal) => principal.kind === kind && matches(principal)))
  const initial = []

  if (!hasPrincipal('all-users', () => true))
    initial.push({ principals: [{ kind: 'all-users' }], can: { '*': 'all' } })

  // Grants name each node by its proven common_name (the service token's client_id).
  for (const clientId of nodes.keys()) {
    const present = hasPrincipal('oidc', (principal) => {
      const sub = principal.claims.sub
      return principal.issuer === issuer
        && (sub === serviceSub(clientId) || (Array.isArray(sub) && sub.includes(serviceSub(clientId))))
    })
    if (!present) initial.push({
      principals: [{ kind: 'oidc', issuer, claims: { sub: serviceSub(clientId) } }],
      can: { 'babel/': ['read', 'post', 'label'] },
    })
  }

  if (initial.length) await board.createGrants(initial)
  return initial.length
}
