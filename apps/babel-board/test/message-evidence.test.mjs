import {board} from '@vercel/board'
import {local} from '@vercel/board/backend-local'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import {messageEvidence} from '../src/message-evidence.mjs'

test('same assignment across inbox reads; a new occurrence after release and after reassignment', async t => {
  const dir = mkdtempSync(join(tmpdir(),'board-evidence-'))
  let backend, app
  function open(){
    backend = local({dir})
    app = board({backend,url:'https://example.invalid',authenticate:()=>({id:'babel:user:ana',handle:'ana',kind:'person'})})
  }
  open()
  t.after(async()=>{await backend.close();rmSync(dir,{recursive:true,force:true})})
  async function request(path, body) {
    const res = await app.fetch(new Request('https://example.invalid'+path, {
      method: body ? 'POST' : 'GET', headers:{'content-type':'application/json','x-board-profile':'worker'},
      body: body ? JSON.stringify(body) : undefined
    }))
    const data = await res.json()
    assert.ok(res.ok, data.error?.message)
    return body ? data : messageEvidence(dir, data)
  }
  const target = 'babel:user:ana+worker'
  const {task} = await request('/tasks',{text:'native',channel:'test',for:target})
  const id = task.id
  const read = async () => (await request('/messages/'+id)).message
  const proof = async () => (await read()).task.readyTransition
  const first = await proof()
  assert.match(first.stamp,/^[a-f0-9]{64}$/)
  assert.equal((await read()).nativeText,true)
  await request('/me/inbox',{id})
  await request('/me/inbox/read',{id})
  await request('/messages',{re:id,text:'reply'})
  assert.deepEqual(await proof(), first)
  const {claim} = await request('/tasks/'+id+'/claim',{lease:60})
  assert.equal(await proof(),null)
  await request('/tasks/'+id+'/release',{epoch:claim.epoch,token:claim.token})
  const second = await proof()
  assert.notEqual(second.stamp,first.stamp)
  await backend.close();open()
  assert.deepEqual(await proof(),second)
  await request('/tasks/'+id+'/assign',{for:null})
  assert.equal(await proof(),null)
  await request('/tasks/'+id+'/assign',{for:target})
  const third = await proof()
  assert.notEqual(third.stamp,second.stamp)
  const listing = await request('/tasks?channel=test')
  assert.deepEqual(listing.tasks[0].message.task.readyTransition,third)
  t.diagnostic('ready cursors: '+[first,second,third].map(x=>x.cursor).join(' → '))
})
