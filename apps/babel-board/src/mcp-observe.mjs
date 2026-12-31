import { randomUUID } from 'node:crypto'

// Storage holds only these constructed records. An injected durable store must provide
// synchronous enqueue(record), peek(), remove(id), and size(); enqueue returns false when full.
export function memoryRetryStore(capacity = 1000) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new TypeError('invalid capacity')
  const records = []
  return {
    enqueue(record) { if (records.length >= capacity) return false; records.push(Object.freeze({ ...record })); return true },
    peek() { return records[0] },
    remove(id) { if (records[0]?.event_id !== id) throw new Error('queue changed'); records.shift() },
    size() { return records.length },
  }
}

const RESULTS = new Set(['ok', 'error', 'denied', 'invalid', 'unknown'])
const TRAFFIC = new Set(['product', 'test', 'check'])
const safeLabel = (s) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(s)
const band = (ms) => ms < 10 ? 'lt10ms' : ms < 100 ? 'lt100ms' : ms < 1000 ? 'lt1s' : ms < 10000 ? 'lt10s' : 'gte10s'

// Labels MUST be public, reviewed constants, not request-derived data or private names.
// emit(record) must resolve only on acceptance and deduplicate event_id at its destination.
export function createMcpObserver({ service, version, environment, tools, traffic, emit, store = memoryRetryStore() }) {
  if (![service, version, environment].every(safeLabel) || !TRAFFIC.has(traffic) || !Array.isArray(tools) || !tools.every(safeLabel) || typeof emit !== 'function') throw new TypeError('invalid observer configuration')
  const allowed = new Set(tools)
  let lost = 0, failed = 0, sent = 0, draining
  function record(tool, result, duration) {
    try {
      const event = Object.freeze({ event_id: randomUUID(), service, version, environment, tool: allowed.has(tool) ? tool : 'other', traffic, result: RESULTS.has(result) ? result : 'unknown', latency_band: band(duration) })
      if (!store.enqueue(event)) lost++
    } catch { lost++ }
  }
  async function dispatch(tool, operation, classify = () => 'ok') {
    const start = performance.now()
    try {
      const value = await operation()
      let result = 'unknown'
      try { result = classify(value) } catch { /* classification cannot affect the operation */ }
      record(tool, result, performance.now() - start)
      return value
    } catch (error) {
      record(tool, 'error', performance.now() - start)
      throw error
    }
  }
  function flush() {
    if (draining) return draining
    draining = Promise.resolve().then(async () => {
        for (;;) {
          let event
          try { event = store.peek() } catch { failed++; break }
          if (!event) break
          try { await emit({ ...event }) } catch { failed++; break }
          try { store.remove(event.event_id); sent++ } catch { failed++; break }
        }
    }).finally(() => { draining = undefined })
    return draining
  }
  function stats() {
    let queued
    try { queued = store.size() } catch { queued = undefined }
    return { lost, failed, sent, queued }
  }
  return { dispatch, flush, stats }
}
