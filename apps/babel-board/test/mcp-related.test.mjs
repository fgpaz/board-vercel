import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchRelated } from '../src/mcp-related.mjs'
const root = (id, labels = {}) => ({id,channel:'team',labels,text:id,author:{id:'alice'}})
const a = root('a',{goal:'67098, 67144',state:'open',tag:'x'})
const b = root('b',{goal:'a'})
const c = root('c',{goal:'670980'})
const replies = {a:[{id:'r1',labels:{cause:'incident'},author:{id:'bob'},text:'hello'}, {id:'r2',labels:{},text:'other'}],b:[],c:[]}
const fetchPage = async ({before}) => before ? {threads:[{message:c,replies:0,last:null}],older:null,cursor:'x'} : {threads:[{message:a,replies:2,last:replies.a[1]},{message:b,replies:0,last:null}],older:'older',cursor:'x'}
const fetchThread = async ({id,after,limit}) => { const all = replies[id]; const start = after === id ? 0 : all.findIndex(x => x.id === after)+1; return {message:{a,b,c}[id],replies:all.slice(start,start+limit),cursor:'x'} }
const search = filters => searchRelated({channels:['team'],fetchPage,fetchThread,filters,limit:1})
test('exact composite membership and independent message filters', async () => {
 const r = await search({goal:'67098',actor:'bob',cause:'incident',state:'open',labels:{tag:'x'},text:'HELLO'})
 assert.deepEqual(r.results.map(x=>x.message.id),['a']); assert.equal(r.complete,true)
 assert.deepEqual((await search({goal:'67144'})).results.map(x=>x.message.id),['a'])
})
test('explicit direct and inverse relations', async () => {
 assert.deepEqual((await search({relation:{id:'b',direction:'direct'}})).results.map(x=>x.message.id),['a'])
 assert.deepEqual((await search({relation:{id:'a',direction:'inverse'}})).results.map(x=>x.message.id),['b'])
})
test('missing old-page capability is reported, never claimed complete', async () => {
 const r = await searchRelated({channels:['team'],fetchPage:async()=>({threads:[]}),fetchThread})
 assert.equal(r.complete,false); assert.equal(r.issues[0].reason,'older_unavailable')
})
test('page limits and invalid scope are explicit', async () => {
 const r = await searchRelated({channels:['team'],fetchPage,fetchThread,maxPages:1,limit:1})
 assert.equal(r.complete,false); assert.ok(r.issues.some(x=>x.reason==='thread_page_limit')); assert.ok(r.issues.some(x=>x.reason==='reply_page_limit'))
 await assert.rejects(()=>searchRelated({channels:['team/'],fetchPage,fetchThread}),TypeError)
})
