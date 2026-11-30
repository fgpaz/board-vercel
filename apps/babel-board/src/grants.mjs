const NODE_NAMES = ['tesla', 'yoga', 'contabo']

/** Seed missing principals as ordinary upstream grants; leave operator-managed grants untouched. */
export async function ensureAccessGrants(board, issuer) {
  const existing = await board.grants()
  const hasPrincipal = (kind, matches) => existing.some((grant) =>
    grant.principals.some((principal) => principal.kind === kind && matches(principal)))
  const initial = []

  if (!hasPrincipal('all-users', () => true))
    initial.push({ principals: [{ kind: 'all-users' }], can: { '*': 'all' } })

  for (const node of NODE_NAMES) {
    const present = hasPrincipal('oidc', (principal) => {
      const commonName = principal.claims.common_name
      return principal.issuer === issuer
        && (commonName === node || (Array.isArray(commonName) && commonName.includes(node)))
    })
    if (!present) initial.push({
      principals: [{ kind: 'oidc', issuer, claims: { common_name: node } }],
      can: { 'babel/': ['read', 'post', 'label'] },
    })
  }

  if (initial.length) await board.createGrants(initial)
  return initial.length
}
