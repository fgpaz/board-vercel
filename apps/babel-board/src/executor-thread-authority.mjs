// C5 deployment-owned sources for executorThreadReader. Unmounted: nothing imports this.
// Both fail closed: any read, shape or storage error rejects the call.
import { createHash } from 'node:crypto'
import { open, readFile, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'

const KEYS = ['channel', 'clientId', 'connection', 'destination', 'device', 'expiresAt', 'generation',
  'issuer', 'jkt', 'project', 'revision', 'subject', 'tenant']
const exact = row => row !== null && typeof row === 'object' && !Array.isArray(row) &&
  Object.keys(row).sort().join() === KEYS.join()

// The registry is read on every lookup, so removing a row also stops an in-flight delivery.
// Board never writes it. Value checks on each field stay in the reader.
export function connectionRegistry(file) {
  return async ({ issuer, subject }) => {
    const info = await stat(file)
    if (!info.isFile() || (info.mode & 0o022) !== 0) throw new Error('unprotected C5 registry')
    const rows = JSON.parse(await readFile(file, 'utf8'))
    if (!Array.isArray(rows) || !rows.every(exact)) throw new Error('invalid C5 registry')
    return rows.filter(row => row.issuer === issuer && row.subject === subject)
  }
}

async function sync(path) {
  const handle = await open(path, 'r')
  try { await handle.sync() } finally { await handle.close() }
}

// One exclusive file per proof, shared by every process on the same volume. The directory
// must already exist: recreating a lost one would silently accept spent proofs.
export function proofStore(dir, { clock = Date.now } = {}) {
  async function prune() {
    for (const name of await readdir(dir)) {
      const path = join(dir, name)
      const until = Number(await readFile(path, 'utf8').catch(() => ''))
      // An empty or partial entry is being written: keep it.
      if (Number.isSafeInteger(until) && until > 0 && until < clock()) await unlink(path).catch(() => {})
    }
  }
  return async ({ jkt, jti, expiresAt }) => {
    if (typeof jkt !== 'string' || typeof jti !== 'string' || !jti || !Number.isSafeInteger(expiresAt)) return false
    await prune()
    const path = join(dir, createHash('sha256').update(jkt + '\0' + jti).digest('hex'))
    let handle
    try { handle = await open(path, 'wx', 0o600) } catch (error) {
      if (error.code === 'EEXIST') return false
      throw error
    }
    try {
      await handle.writeFile(String(expiresAt))
      await handle.sync()
    } finally { await handle.close() }
    await sync(dir)
    return true
  }
}
