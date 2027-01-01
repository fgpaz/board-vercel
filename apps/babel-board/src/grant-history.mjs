// The stock local backend supplies live grants but not their last change.
// Read only the immutable access stream. Never infer continuity from equal IDs or ACLs.
// This adapter is pinned to the local SQLite format, not a general Board API.
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'

const accessSession = 'board-access\x1faccess'
const allowed = new Set(['grant.created','grant.updated','grant.deleted','channel.renamed',
  'grant.set','grant.revoked','token.minted','token.revoked'])

function cursor(dir, id) {
  const db = new DatabaseSync(join(dir,'local.db'), { readOnly: true })
  try {
    // Require the complete session: a trimmed prefix must not renumber grants.
    const rows = db.prepare('SELECT idx,event_type,payload,event_id FROM a2_events WHERE session_id=? ORDER BY idx')
    const target = Number(id.slice(1))
    let last = 0, created = 0, mutation = null, tip = null
    for (const row of rows.iterate(accessSession)) {
      if (row.idx !== ++last || !allowed.has(row.event_type) || !row.event_id) return null
      tip = row.event_id
      if (!['grant.created','grant.updated','grant.deleted'].includes(row.event_type)) continue
      const data = JSON.parse(row.payload)
      // local() seeds grants 1–3; later numbers are the ordinal of the create plus three.
      const number = row.event_type === 'grant.created' ? 3 + ++created : data.id
      if (!Number.isSafeInteger(number) || number < 1 || number > created + 3) return null
      if (number !== target) continue
      if (row.event_type === 'grant.deleted') return null
      mutation = { index: last, principals: data.principals, can: data.can }
    }
    return mutation && { mutation, last, tip }
  } finally { db.close() }
}

export function grantHistory(dir, trust) {
  if (typeof trust?.grants !== 'function') throw new TypeError('local trust required')
  return {
    grants: () => trust.grants(),
    async grantGeneration(id) {
      if (typeof id !== 'string' || !/^g[1-9][0-9]*$/.test(id)) return null
      try {
        const before = cursor(dir, id)
        if (!before) return null
        const live = await trust.grants()
        const after = cursor(dir, id)
        if (!isDeepStrictEqual(before, after)) return null
        const grant = live.find(item => item.id === id)
        const { mutation } = before
        if (!grant || !isDeepStrictEqual(grant.can, mutation.can) ||
            !isDeepStrictEqual(grant.principals, mutation.principals)) return null
        return { grant, generation: id + '.r' + mutation.index }
      } catch { return null }
    },
  }
}
