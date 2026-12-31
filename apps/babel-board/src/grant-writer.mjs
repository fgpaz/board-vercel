import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { HttpError } from '@vercel/board'
import { grantHistory } from './grant-history.mjs'
import { reaches, shareGrantPolicy } from './share.mjs'

// Only this process may own a local volume. The lock is on a separate SQLite
// file so it never prevents Board from committing its own writes. Every grant
// mutation and rename is serialized, including the inspector and seed writes.
export function grantWriter(backend, dir, issuer) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lock = new DatabaseSync(join(dir, 'babel-writer.sqlite'))
  try { lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE') }
  catch (err) { lock.close(); throw err }
  const validate = shareGrantPolicy({ issuer })
  const deny = () => { throw new HttpError(409,'channel_not_exclusive','The shared/v2 namespace is reserved') }
  const reserved = path => path === 'shared' || path === 'shared/v2' || path.startsWith('shared/v2/')
  const trust = { ...backend.trust, ...grantHistory(dir, backend.trust) }
  const guarded = { ...backend, trust }
  let tail = Promise.resolve(), closing = false
  for (const op of ['createGrant','createGrants','updateGrant','revokeGrant','renameChannel']) {
    guarded[op] = (caller, input, signal) => {
      if (closing) throw new HttpError(503,'closing','Board is closing')
      const operation = tail.then(async () => {
        signal?.throwIfAborted()
        if (!lock.isTransaction) throw new HttpError(503,'writer_lost','No exclusive writer')
        if (op === 'renameChannel') {
          if (reserved(input.from) || reserved(input.to)) deny()
        } else if (op !== 'revokeGrant') {
          const before = await trust.grants()
          if (op === 'updateGrant') {
            const old = before.find(g => g.id === input.id)
            // A share is immutable: revoke and recreate through /babel/share.
            // A startup seed can narrow an older broad grant to deny shared/.
            if (old && reaches(input.can ?? old.can,'shared/v2')) deny()
          } else {
            const proposed = op === 'createGrant' ? [input] : input.grants
            if (proposed.some(g => reaches(g.can,'shared/v2'))) {
              if (!Object.hasOwn(caller,'self')) deny()
              const after = [...before,...proposed.map((g,i)=>({...g,id:'new-'+i}))]
              validate({before,after})
            }
          }
        }
        // Do not synthesize, replace or elevate any caller. Native grants still apply.
        return backend[op](caller, input, signal)
      })
      tail = operation.catch(() => {})
      return operation
    }
  }
  guarded.close = async () => {
    closing = true
    await tail
    try { await backend.close() } finally { lock.close() }
  }
  return guarded
}
