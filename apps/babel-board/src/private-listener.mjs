import { createServer } from 'node:https'
import { createSecureContext } from 'node:tls'
import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { randomBytes } from 'node:crypto'

const SNI = 'board-reader.internal'
const PORT = 8443
const PRIVATE_PATH = /^\/api\/board\/(?:me|channels|events|tasks|messages\/[1-9][0-9]{0,15})$/
const PRIVATE_HEADER = 'board-private-'

function privateBind(value) {
  const octets = value.split('.').map(Number)
  return isIP(value) === 4 && (octets[0] === 10
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168))
}

// All values are deployment-owned references or selectors, never inferred from the request.
export async function startPrivateListener({ env, app, gate, deviceAuth, origin, context, port = PORT }) {
  const mode = env.BOARD_PRIVATE_READER ?? 'off'
  if (mode === 'off') return null
  if (mode !== 'on') throw new TypeError('invalid private reader mode')
  if (typeof deviceAuth !== 'function' || !gate || !context) throw new TypeError('private reader requires authenticated device binding and response gate')
  const requireValue = key => {
    const value = env[key]
    if (!value || value.trim() !== value) throw new TypeError(`missing private reader configuration: ${key}`)
    return value
  }
  const host = requireValue('BOARD_PRIVATE_READER_BIND')
  if (!privateBind(host)) throw new TypeError('private reader bind must be an explicit private IPv4 address')
  if (env.BOARD_CAVERNA_API_AUDIENCE !== `${origin}/api/board`)
    throw new TypeError('private reader destination must match Board audience')
  const fingerprint = requireValue('BOARD_PRIVATE_READER_PEER_SHA256')
  if (!/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fingerprint)) throw new TypeError('invalid peer fingerprint')
  const [key, cert, ca] = await Promise.all(['BOARD_PRIVATE_READER_TLS_KEY_FILE', 'BOARD_PRIVATE_READER_TLS_CERT_FILE', 'BOARD_PRIVATE_READER_TLS_CA_FILE'].map(name => readFile(requireValue(name))))
  const tls = { key, cert, ca, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' }
  const secure = createSecureContext(tls)
  const deny = (res) => {
    if (!res.headersSent) { res.writeHead(403, { 'cache-control': 'no-store' }); res.end() }
    else res.destroy()
  }
  const server = createServer({
    ...tls,
    maxHeaderSize: 16384,
    SNICallback: (name, callback) => name === SNI ? callback(null, secure) : callback(new Error('unrecognized server name')),
  }, async (req, res) => {
    try {
      const count = name => req.rawHeaders.filter((_, index) => index % 2 === 0 && req.rawHeaders[index].toLowerCase() === name).length
      const socketCert = req.socket.getPeerCertificate?.()
      if (!req.socket.authorized || req.socket.servername !== SNI
        || !socketCert?.fingerprint256 || socketCert.fingerprint256.toUpperCase() !== fingerprint
        || count('transfer-encoding') !== 0 || count('content-length') > 1
        || (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')
        || count('authorization') !== 1 || count('dpop') !== 1 || count('x-board-grant-generation') !== 1
        || count('x-board-profile') !== 0
        || typeof req.url !== 'string' || req.url.length > 4096 || req.url.split('?')[0].includes('%') || req.url.split('?')[0].includes('\\')
        || req.method !== 'GET') return deny(res)
      const target = new URL(req.url, origin)
      if (!PRIVATE_PATH.test(target.pathname) || target.search.length > 2049) return deny(res)
      const sourceHeaders = new Headers()
      for (const name of ['authorization', 'dpop', 'x-board-grant-generation']) {
        const value = req.headers[name]
        if (typeof value !== 'string') return deny(res)
        sourceHeaders.set(name, value)
      }
      sourceHeaders.set('accept', 'application/json')
      const identity = await deviceAuth(new Request(target, { method: 'GET', headers: sourceHeaders }))
      if (!identity?.facts?.deviceReader) return deny(res)
      const credential = `${PRIVATE_HEADER}${randomBytes(32).toString('hex')}`
      const internalHeaders = new Headers({
        accept: 'application/json',
        authorization: `Bearer ${credential}`,
        // A reader device is read-only in exactly its fixed channel, whatever else its grants may name.
        'x-board-can': `${identity.facts.deviceReader.channel}=read`,
        'x-board-grant-generation': sourceHeaders.get('x-board-grant-generation'),
      })
      const internalRequest = new Request(target, { method: 'GET', headers: internalHeaders })
      const response = await context.run({ principal: identity, credential }, () => gate.fetch(app, internalRequest))
      const body = Buffer.from(await response.arrayBuffer())
      const headers = Object.fromEntries(response.headers)
      // The public ingress rejects this marker before Board can cache the capability.
      delete headers.authorization
      res.writeHead(response.status, headers)
      res.end(body)
    } catch { deny(res) }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  return server
}
