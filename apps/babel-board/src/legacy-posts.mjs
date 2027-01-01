// Migration reader for Babel's prior key/fingerprint wire format. Never return
// historical message content here: Board must recheck the current caller.
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

const sha = input => createHash('sha256').update(input).digest('hex')
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map(k => [k,canonical(value[k])]))
}
function eventId(me, key) {
  const digest = sha(JSON.stringify(['board-idempotency','post',me.profile ?? '',me.actor,key]))
  const variant = '89ab'[parseInt(digest[16],16) % 4]
  const uuid = [digest.slice(0,8),digest.slice(8,12),'8'+digest.slice(13,16),variant+digest.slice(17,20),digest.slice(20,32)].join('-')
  return 'key:'+me.principal+':'+sha('board-key\x1f'+uuid).slice(0,32)
}

export function legacyPosts(dir, plan = null) {
  const db = new DatabaseSync(join(dir,'local.db'), {readOnly:true})
  const lookup = db.prepare(`SELECT json_extract(payload,'$.channel') AS channel,
    json_extract(payload,'$.re') AS root, json_extract(payload,'$.replyTo') AS parent,
    json_extract(payload,'$.requestFingerprint') AS fingerprint
    FROM a2_events WHERE session_id=? AND event_type='message.posted' AND event_id=?`)
  return {
    close: () => db.close(),
    find(me, key, body) {
      if (!me?.principal || !me.actor || !Object.hasOwn(me,'profile')) throw new Error('Incomplete identity')
      const prior = plan?.priorAuthor(me)
      const found = (prior ? [me,prior] : [me]).map(author=>{
        const id=eventId(author,key)
        return {author,id,row:lookup.get('board\x1fboard',id)}
      }).filter(hit=>hit.row)
      if (!found.length) return null
      if (found.length!==1) return {conflict:true}
      const [{author,id,row}]=found
      if (!body) return {id}
      if (String(row.parent ?? row.root ?? '') !== String(body.re ?? '') ||
          (body.channel !== undefined && body.channel !== row.channel) || !row.fingerprint)
        return {conflict:true}
      const {principal,actor,profile} = author
      const normalized = {
        author:{principal,actor,profile}, channel:row.channel, re:row.root, replyTo:row.parent,
        text:body.text ?? '', labels:body.labels ?? {}, noSync:body.noSync ?? false,
        attachments:body.attachments ?? [], sync:[]
      }
      return row.fingerprint === 'v1:'+sha(JSON.stringify(canonical(normalized))) ? {id} : {conflict:true}
    },
  }
}
