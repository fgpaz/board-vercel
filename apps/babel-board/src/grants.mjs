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
      const commonName = principal.claims.common_name
      return principal.issuer === issuer
        && (commonName === clientId || (Array.isArray(commonName) && commonName.includes(clientId)))
    })
    if (!present) initial.push({
      principals: [{ kind: 'oidc', issuer, claims: { common_name: clientId } }],
      can: { 'babel/': ['read', 'post', 'label'] },
    })
  }

  if (initial.length) await board.createGrants(initial)
  return initial.length
}
