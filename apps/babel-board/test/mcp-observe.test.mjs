import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMcpObserver, memoryRetryStore } from '../src/mcp-observe.mjs'

const config = { service: 'board', version: '1', environment: 'test', tools: ['board_task'], traffic: 'test' }

test('receptor caído, reintento, recepción deduplicada y operación única', async () => {
  let up = false, operations = 0, attempts = 0
  const received = new Map(), store = memoryRetryStore()
  const obs = createMcpObserver({ ...config, store, emit: async event => {
    attempts++
    if (!up) throw Error('offline')
    received.set(event.event_id, event)
  } })
  assert.deepEqual(await obs.dispatch('board_task', async () => { operations++; return { secret: 'personal data' } }), { secret: 'personal data' })
  await obs.flush()
  assert.equal(operations, 1); assert.equal(obs.stats().queued, 1)
  assert.equal(obs.stats().failed, 1)
  up = true
  await Promise.all([obs.flush(), obs.flush()]); await obs.flush()
  assert.equal(operations, 1); assert.equal(attempts, 2); assert.equal(received.size, 1)
  assert.equal(obs.stats().queued, 0)
  assert.doesNotMatch(JSON.stringify([...received.values()]), /personal|secret/)
})

test('acuse perdido: misma referencia, deduplicación corresponde al receptor', async () => {
  const received = new Map(); let calls = 0
  const obs = createMcpObserver({ ...config, emit: async e => { received.set(e.event_id, e); if (++calls === 1) throw Error('ack lost') } })
  await obs.dispatch('board_task', async () => 1)
  await obs.flush(); await obs.flush()
  assert.equal(calls, 2); assert.equal(received.size, 1); assert.equal(obs.stats().queued, 0)
})

test('errores, límites y clasificación no cambian negocio ni filtran nombre desconocido', async () => {
  const store = memoryRetryStore(1), obs = createMcpObserver({ ...config, store, emit: async () => {} })
  const error = Error('private')
  await assert.rejects(obs.dispatch('private_name', async () => { throw error }), e => e === error)
  assert.equal(store.peek().tool, 'other'); assert.equal(store.peek().result, 'error')
  assert.equal(await obs.dispatch('board_task', async () => 7, () => { throw error }), 7)
  assert.equal(obs.stats().lost, 1)
  await obs.flush()
  assert.equal(await obs.dispatch('board_task', async () => 8, () => 'denied'), 8)
  assert.equal(store.peek().result, 'denied')
})

test('flush vacío no impide envíos posteriores; fallo del almacén no altera resultado', async () => {
  const obs = createMcpObserver({ ...config, emit: async () => {} })
  await obs.flush(); await obs.dispatch('board_task', async () => 1); await obs.flush()
  assert.equal(obs.stats().sent, 1)
  const broken = createMcpObserver({ ...config, emit: async () => {}, store: { enqueue() { throw Error() }, size() { throw Error() } } })
  assert.equal(await broken.dispatch('board_task', async () => 42), 42)
  assert.equal(broken.stats().lost, 1)
})
