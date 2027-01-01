// Stop ingress first. A process exit code alone never certifies a cold copy.
export function closeBoard({ server, files, postLedger, backend, exit, log, drain, observations, history, membership, projection }) {
  let stopping
  async function shutdown() {
    let failed = false
    const attempt = async (stage, close) => {
      try { await close() }
      catch {
        failed = true
        try { log('[board] shutdown failed: ' + stage) } catch {}
      }
    }
    await attempt('http', () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
    }))
    if (drain) await attempt('pending work', drain)
    await attempt('attachments', () => files.close())
    if (postLedger) await attempt('post ledger', () => postLedger.close())
    if (observations) await attempt('observations', () => observations.close())
    if (history) await attempt('history', () => history.close())
    if (membership) await attempt('membership', () => membership.close())
    if (projection) await attempt('projection', () => projection.close())
    await attempt('backend', () => backend.close())
    exit(failed ? 1 : 0)
  }
  return () => stopping ??= Promise.resolve().then(shutdown)
}

export function pendingWork() {
  const running = new Set()
  let draining = false
  function run(start) {
    if (draining) return Promise.reject(Error('server is closing'))
    const job = Promise.resolve().then(start)
    running.add(job)
    const done = () => running.delete(job)
    job.then(done, done)
    return job
  }
  async function drain() {
    draining = true
    const results = await Promise.allSettled(running)
    if (results.some(result => result.status === 'rejected')) throw Error('incomplete background operation')
  }
  return { run, drain }
}
