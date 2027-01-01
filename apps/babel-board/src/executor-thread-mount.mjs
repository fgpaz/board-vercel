// Composes the C5 reader, its connection registry, proof store and private listener.
// Off unless BOARD_EXECUTOR_READER=on; incomplete configuration stops the start.
import { readFile, stat } from 'node:fs/promises'
import { connectionRegistry, proofStore } from './executor-thread-authority.mjs'
import { executorThreadReader } from './executor-thread-reader.mjs'
import { startExecutorThreadListener } from './executor-thread-listener.mjs'

export function executorThreadMount({ env, trust }) {
  const mode = env.BOARD_EXECUTOR_READER ?? 'off'
  if (!['off', 'on'].includes(mode)) throw new TypeError('BOARD_EXECUTOR_READER is off or on')
  if (mode === 'off') return { wrapAuthenticate: authenticate => authenticate, start: async () => null }
  const value = name => {
    const result = env['BOARD_EXECUTOR_READER_' + name]
    if (!result || result.trim() !== result) throw new TypeError('missing BOARD_EXECUTOR_READER_' + name)
    return result
  }
  const dir = value('PROOF_DIR')
  const reader = executorThreadReader({
    issuer: env.BOARD_CAVERNA_API_ISSUER, jwksUri: env.BOARD_CAVERNA_API_JWKS_URI,
    tenant: env.BOARD_CAVERNA_API_TENANT, clientIds: value('CLIENT_IDS').split(','),
    trust, resolve: connectionRegistry(value('REGISTRY_FILE')), consumeProof: proofStore(dir),
  })
  const host = value('BIND')
  const files = [value('TLS_KEY_FILE'), value('TLS_CERT_FILE')]
  return {
    wrapAuthenticate: reader.wrapAuthenticate,
    async start(app) {
      if (!(await stat(dir)).isDirectory()) throw new TypeError('C5 proof directory is missing')
      const [key, cert] = await Promise.all(files.map(file => readFile(file)))
      return startExecutorThreadListener({ reader, app, host, key, cert })
    },
  }
}
