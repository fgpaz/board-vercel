import test from 'node:test'
import assert from 'node:assert/strict'
import {pendingWork} from '../src/close-board.mjs'

test('drain waits for late work from the final response, including a failed backup', async () => {
  const requests = pendingWork(), work = pendingWork()
  const order = []
  let finish
  const gate = new Promise(resolve => { finish = resolve })
  const response = requests.run(async () => {
    await gate
    order.push('response')
    work.run(async () => {
      await new Promise(resolve => setImmediate(resolve))
      order.push('receipt')
    })
    work.run(async () => {
      await new Promise(resolve => setImmediate(resolve))
      throw Error('backup')
    }).catch(() => {})
  })
  const stop = requests.drain().then(work.drain)
  finish()
  await response
  await assert.rejects(stop,/incomplete/)
  assert.deepEqual(order,['response','receipt'])
  await assert.rejects(work.run(() => {}),/closing/)
})
