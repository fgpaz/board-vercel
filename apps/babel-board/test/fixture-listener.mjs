import { X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFile,writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
export { privateIPv4,makeCertificates }
function privateIPv4() {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address)) return entry.address
    }
  }
  return null
}

function openssl(args, cwd) {
  execFileSync('openssl', args, { cwd, stdio: 'ignore' })
}

async function makeCertificates(dir) {
  const config = join(dir, 'server.ext')
  await writeFile(config, 'subjectAltName=DNS:board-reader.internal\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n')
  openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=Board Reader Test CA'], dir)
  openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=board-reader.internal'], dir)
  openssl(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '2', '-extfile', 'server.ext'], dir)
  openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'client.key', '-out', 'client.csr', '-subj', '/CN=executor-board-reader'], dir)
  openssl(['x509', '-req', '-in', 'client.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'client.crt', '-days', '2'], dir)
  const certs = {}
  for (const name of ['ca', 'server', 'client']) {
    certs[name] = await readFile(join(dir, `${name}.crt`))
    certs[`${name}Key`] = await readFile(join(dir, `${name}.key`))
  }
  return { ...certs, clientFingerprint: new X509Certificate(certs.client).fingerprint256 }
}
