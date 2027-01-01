// C5 private transport (#77811): TLS on a dedicated internal interface, one canonical GET.
// Unmounted: nothing imports this. No client certificate: the caller proves itself with DPoP.
import { createServer } from 'node:https'
import { isIP } from 'node:net'

const NAME = 'board.contedi.com'
const TARGET = /^\/api\/board\/messages\/([1-9][0-9]{0,15})$/

function privateBind(value) {
  if (typeof value !== 'string' || isIP(value) !== 4) return false
  const octets = value.split('.').map(Number)
  return octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168)
}

// The operator supplies the bind address and the TLS material; none of it comes from a request.
export async function startExecutorThreadListener({ reader, app, host, key, cert, port = 443 }) {
  if (typeof reader?.read !== 'function' || !app || !privateBind(host) || !key || !cert)
    throw new TypeError('C5 listener requires a reader, a private IPv4 bind and TLS material')
  const deny = res => {
    if (res.headersSent) return res.destroy()
    res.writeHead(403, { 'cache-control': 'no-store' })
    res.end()
  }
  const server = createServer({ key, cert, minVersion: 'TLSv1.3', maxHeaderSize: 16384 }, async (req, res) => {
    try {
      const count = name => req.rawHeaders.filter((value, i) => i % 2 === 0 && value.toLowerCase() === name).length
      const id = typeof req.url === 'string' && TARGET.exec(req.url)?.[1]
      if (!id || req.method !== 'GET' || req.socket.servername !== NAME ||
          count('host') !== 1 || (req.headers.host !== NAME && req.headers.host !== NAME + ':443') ||
          count('authorization') !== 1 || count('dpop') !== 1 || count('transfer-encoding') !== 0 ||
          count('content-length') > 1 || ![undefined, '0'].includes(req.headers['content-length'])) return deny(res)
      const response = await reader.read(app, { id, authorization: req.headers.authorization, proof: req.headers.dpop })
      const body = Buffer.from(await response.arrayBuffer())
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(body)
    } catch { deny(res) }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => { server.off('error', reject); resolve() })
  })
  return server
}
