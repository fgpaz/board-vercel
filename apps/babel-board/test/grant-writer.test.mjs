import {board} from '@vercel/board'
import {local} from '@vercel/board/backend-local'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import {grantWriter} from '../src/grant-writer.mjs'
import {ensureAccessGrants} from '../src/grants.mjs'
import {grupos} from '../src/grupos.mjs'

test('one cooperating writer, one share, same policy for changes and renames', async t=>{
 const dir=mkdtempSync(join(tmpdir(),'board-sole-'))
 const issuer='https://access.example.com'
 const backend=grantWriter(local({dir}),dir,issuer)
 t.after(async()=>{await backend.close();rmSync(dir,{recursive:true,force:true})})
 assert.throws(()=>grantWriter(local({dir}),dir,issuer),/locked/)
 const app=board({backend,url:'https://demo.invalid'})
 const people=new Map(['ana','bob','dan'].map(name=>[name,{name,email:name+'@example.com'}]))
 await ensureAccessGrants(app,issuer,people,new Map())
 const share=grupos(app,issuer)
 const made=await Promise.all(Array.from({length:8},()=>share(['ana','bob'])))
 assert.equal(made.filter(s=>s.created).length,1)
 const {channel,grant}=made[0]
 const extra={kind:'user',userId:'dan'}
 await assert.rejects(app.createGrants([{principals:[extra],can:{[channel+'/sub']:['read']}}]),/reserved/)
 await assert.rejects(app.updateGrant(grant,{add:[extra]}),/reserved/)
 await assert.rejects(app.renameChannel(channel,'renamed'),/reserved/)
 const generation=await backend.trust.grantGeneration(grant)
 assert.equal(generation.grant.id,grant)
 await app.revokeGrant(grant)
 assert.equal(await backend.trust.grantGeneration(grant),null)
})
