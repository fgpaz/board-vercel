// Only annotate an already-authorized match, never read or claim an offering.
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
export function matchWindow(dir,owner,matches,clock=Date.now) {
 if(!Array.isArray(matches)||!matches.length)return matches
 if(typeof owner!=='string'||!owner||owner.includes('\x1f'))throw Error('unknown recipient')
 const db=new DatabaseSync(join(dir,'local.db'),{readOnly:true})
 try{
  db.exec('BEGIN')
  const latest=db.prepare(`select event_type,json_extract(payload,'$.lease')=? as same,
   json_extract(payload,'$.until') as deadline from a2_events
   where session_id=? and json_extract(payload,'$.matched')=? order by idx desc limit 1`)
  const deadlines=matches.map(m=>{
   const row=latest.get(m.lease,'board-watch\x1fwatch:@'+owner,m.id)
   if(row?.event_type!=='watch.leased'||row.same!==1||!Number.isSafeInteger(row.deadline))
    throw Error('window unavailable')
   return row.deadline
  })
  const now=clock()
  return matches.map((m,i)=>({...m,lease_remaining_ms:Math.max(0,deadlines[i]-now)}))
 }finally{db.close()}
}
