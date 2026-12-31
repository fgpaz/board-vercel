import { ensureShareGrant } from './share.mjs'

// Coalesce concurrent requests for one membership set. The grant writer alone
// validates exclusivity against every mutation (including a non-share write).
export function grupos(app, issuer) {
  let queue = Promise.resolve()
  return function share(verifiedNames) {
    const group = [...verifiedNames]
    const result = queue.then(() => ensureShareGrant(app, issuer, group))
    queue = result.then(() => {}, () => {})
    return result
  }
}
