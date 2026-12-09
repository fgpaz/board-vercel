import Ajv from 'ajv'
import addFormats from 'ajv-formats'

const invalid = () => Object.assign(new Error('Invalid label policy or labels'), { code: 'INVALID_PAYLOAD' })
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * readPolicy(board) must read the tenant's canonical Board configuration, not a
 * caller's credentials or a local configuration copy. It returns null only for
 * an absent key; read errors and malformed records must throw.
 */
export function labelPolicy({ readPolicy }) {
  if (typeof readPolicy !== 'function') throw new TypeError('trusted policy reader required')
  let cachedContent = null
  let cachedEntries = null
  return async ({ write, board, next }) => {
    if (write.kind !== 'post') return next()
    let policy
    try {
      policy = await readPolicy(board)
      if (policy === null) return next() // rollout: no configured policy means no restriction
      if (!object(policy) || policy.schema !== 1 || !object(policy.prefixes)) throw invalid()
      const content = JSON.stringify(policy)
      if (content !== cachedContent) {
        const ajv = new Ajv({ strict: true, allErrors: false })
        addFormats(ajv)
        const entries = Object.entries(policy.prefixes).map(([prefix, schema]) => {
          if (!object(schema) && typeof schema !== 'boolean') throw invalid()
          return [prefix, ajv.compile(schema)]
        })
        cachedContent = content
        cachedEntries = entries
      }
      const match = cachedEntries.filter(([prefix]) => write.channel.startsWith(prefix))
        .sort((a, b) => b[0].length - a[0].length)[0]
      if (match && !match[1](write.labels)) throw invalid()
    } catch {
      throw invalid()
    }
    return next()
  }
}
