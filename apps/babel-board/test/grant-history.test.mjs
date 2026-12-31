import {board} from '@vercel/board'
import {local} from '@vercel/board/backend-local'
import {grantHistory} from '../src/grant-history.mjs'
import {deviceReaderAuthority} from '../src/device-reader.mjs'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
const dir=mkdtempSync(tmpdir()+'/board-71935-')
const issuer='https://identity.example.com',sub='service-reader:reader-1',channel='c/one'
const identity={kind:'workflow',handle:'reader-1',id:'oidc:identity.example.com:'+sub,facts:{iss:issuer,claims:{sub},deviceReader:{channel,routeRef:'reader-1',destination:'https://board.example.com/api/board'}}}
let backend,app,history
const open=()=>{backend=local({dir});app=board({backend});history=grantHistory(dir,backend.trust)}
const read=()=>deviceReaderAuthority(history,identity)
const grant={principals:[{kind:'oidc',issuer,claims:{sub}}],can:{[channel]:['read']}}
open()
try{
 await app.createGrants([grant])
 const first=await read()
 assert.equal(first,'g4.r1')
 await app.updateGrant('g4',{can:{'c/two':['read']}})
 assert.equal(await read(),null)
 await app.updateGrant('g4',{can:grant.can})
 assert.equal(await read(),'g4.r3')
 await backend.close();open()
 assert.equal(await read(),'g4.r3')
 await app.revokeGrant('g4')
 assert.equal(await read(),null)
 await app.createGrants([grant])
 assert.equal(await read(),'g5.r5')
 console.log('PASS grant generation g4.r1 → denied → g4.r3 → restart → g4.r3 → denied → g5.r5')
}finally{await backend.close();rmSync(dir,{recursive:true,force:true})}
