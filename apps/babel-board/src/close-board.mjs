// Stop ingress first. A process exit code alone never certifies a cold copy.
export function closeBoard({ server, files, postLedger, backend, exit, log, drain, observations, history, membership, projection, grace = 30_000 }) {
  let stopping
  const streams = new Set()
  // Event streams never finish by themselves; server.close() would wait on them forever.
  server.on('request', (req, res) => {
    if (req.method !== 'GET' || !req.headers.accept?.includes('text/event-stream')) return
    streams.add(res)
    res.once('close', () => streams.delete(res))
  })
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
      // Whatever is still connected after the grace period is cut; keep it below the stop timeout.
      const cut = setTimeout(() => server.closeAllConnections(), grace)
      server.close(error => { clearTimeout(cut); error ? reject(error) : resolve() })
      server.closeIdleConnections()
      for (const res of streams) res.destroy()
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
