import {attachmentReceipts} from '../src/attachments.mjs'
import { directFiles } from '../src/direct-files.mjs'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { existsSync, mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const dir=mkdtempSync(join(tmpdir(),'direct-demo-')),origin='https://demo.invalid'
const digest=b=>createHash('sha256').update(b).digest('base64')
let backend, app, files, clock = Date.now()
function open(){
 backend=local({dir})
 app=board({backend,url:origin,authenticate:({headers})=>{
 const handle=headers.get('x-test');if(!handle)return null
 return {id:'babel:user:'+handle,kind:'person',handle}
 }})
 files=directFiles({dir,origin,send:req=>app.fetch(req),now:()=>clock})
}
async function close(){files.close();await backend.close()}
function req(path,handle,method='GET',body,headers={}){
 return files.fetch(new Request(new URL(path,origin),{headers:{'x-test':handle,...headers},method,body}))
}
async function json(r){const res=await r;const data=await res.json();assert.ok(res.ok,JSON.stringify(data.error));return data}
open()
try{
 for(const g of await app.grants())await app.revokeGrant(g.id)
 await app.createGrants(['autor','lector','ajeno'].map(userId=>({principals:[{kind:'user',userId}],can:userId==='autor'?{'c/prueba':'all'}:userId==='lector'?{'c/prueba':['read']}:{otro:['read']}})))
 const stale=await json(req('/api/board/attachments/uploads','autor','POST',JSON.stringify({size:16})))
 const tmp=join(dir,'babel-direct',stale.id+'.'+'a'.repeat(24)+'.part')
 const pending=join(dir,'babel-direct',stale.id)
 writeFileSync(tmp,'interrupted')
 writeFileSync(pending,'before commit')
 await close();open()
 assert.deepEqual(await files.sweep(),{partial:0,abandoned:0})
 clock+=20*60*1000
 assert.deepEqual(await files.sweep(),{partial:1,abandoned:1})
 assert.equal(existsSync(tmp)||existsSync(pending),false)
 assert.equal((await req(stale.url,'autor','PUT',Buffer.alloc(16),stale.headers)).status,404)
 assert.equal((await req('/attachments/'+stale.id,'autor')).status,404)
 assert.deepEqual(await files.sweep(),{partial:0,abandoned:0})
 for(const n of [4194305,8388608,104857600]){
 const bytes=Buffer.alloc(n,37),sha256=digest(bytes)
 const ticket=await json(req('/api/board/attachments/uploads','autor','POST',JSON.stringify({size:bytes.length,...(n===8388608 ? {} : {sha256}),name:'ensayo.bin'})))
 assert.equal((await req(ticket.url,'ajeno','PUT',new Uint8Array(2))).status,404)
 assert.equal((await req(ticket.url,'autor','PUT',bytes,ticket.headers)).status,204)
 const base='/attachments/'+ticket.id
 const finish='/attachments/uploads/'+ticket.id
 assert.equal((await req(finish,'ajeno','POST','{}')).status,404)
 const {attachment}=await json(req(finish,'autor','POST','{}'))
 assert.equal(attachment.size,bytes.length)
 const sent=await json(req('/messages','autor','POST',JSON.stringify({channel:'c/prueba',text:'Archivo',attachments:[ticket.id]}),{'content-type':'application/json'}))
 await close();open()
 assert.equal((await req(base,'ajeno')).status,404)
 const part=await req(base,'lector','GET',undefined,{range:'bytes=100-109'})
 assert.equal(part.status,206);assert.equal((await part.arrayBuffer()).byteLength,10)
 const full=await req('/api/board'+base,'lector')
 assert.equal(full.status,200);assert.equal(digest(Buffer.from(await full.arrayBuffer())),sha256)
 assert.equal(sent.message.attachments[0].size,n)
 const receipts=attachmentReceipts({dataDir:dir,directFiles:files})
 const request=(actor)=>new Request(origin+'/api/board'+base,{headers:{'x-test':actor}})
 const check=async(actor,status)=>assert.equal((await receipts.gone(request(actor),await files.fetch(request(actor)),app)).status,status)
 await receipts.served(request('lector'),part.status,app)
 await receipts.served(request('autor'),200,app)
 await check('lector',200)
 if(n===4194305) await receipts.served(request('lector'),full.status,app)
 else if(n===8388608) await receipts.watch['attachments-received'].run({event:{type:'reaction.added',message:sent.message,payload:{by:{principal:'babel:user:lector'},emoji:'check'}},board:app})
 else {
   const day=24*60*60*1000
   await receipts.sweep(app,Date.now()+29*day)
   await check('lector',200)
   assert.equal(await receipts.sweep(app,Date.now()+31*day),1)
 }
 await check('lector',410)
 await check('ajeno',404)
 console.log('PASS',n===4194305?'recepción':n===8388608?'reacción':'caducidad 29/31 días')
 }
}finally{await close();rmSync(dir,{recursive:true,force:true})}
