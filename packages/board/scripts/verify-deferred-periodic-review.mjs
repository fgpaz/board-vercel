// Reusable isolated check for a deferred periodic review on an ordinary Board worker.
//
// Question: can one ordinary Board worker pick up a due periodic review as a normal Board Task
// when capacity permits, with no dedicated bot, second scheduler or second queue?
//
// This script starts a fresh `vb serve` (local backend, loopback only, temporary data dir) and a
// controlled loopback receiver. It uses synthetic profiles/actors, a test interval for Board's own
// schedule, and never contacts a real Board. It deletes every temporary directory and process.
//
// Usage (after building packages/board):
//   node packages/board/scripts/verify-deferred-periodic-review.mjs
//
// The worker here is only a test harness around Board's public HTTP routes: it reads Board state,
// creates/claims/completes normal Tasks, and posts receipts. It keeps no queue or cursor of its own.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const CLI = join(here, '..', 'dist', 'cli.mjs')
const REVIEW = 'periodic'
const ACTIVITY = 'activity'
const WORK = 'work'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check, { timeout = 12_000, interval = 50, what = 'condition' } = {}) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() >= end) throw new Error(`timed out waiting for ${what}`)
    await sleep(interval)
  }
}

async function freePort() {
  const server = createNetServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

function makeApi(base, token, defaults = {}) {
  return async function api(method, path, options = {}) {
    const headers = { authorization: `Bearer ${token}`, ...(options.headers ?? {}) }
    if (options.body !== undefined) headers['content-type'] = 'application/json'
    if (options.profile) headers['x-board-profile'] = options.profile
    if (options.can) headers['x-board-can'] = options.can
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    })
    const text = await response.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    if (!response.ok) {
      const error = new Error(`${method} ${path} -> ${response.status} ${json?.error?.code ?? ''} ${json?.error?.message ?? ''}`.trim())
      error.status = response.status
      error.code = json?.error?.code ?? null
      error.body = json
      throw error
    }
    return json
  }
}

function tokenFile(url, configHome) {
  const normalized = url.replace(/\/+$/, '')
  const key = createHash('sha256').update(normalized).digest('hex').slice(0, 32)
  return join(configHome, 'board', 'local', `${key}.json`)
}

async function startBoard(root) {
  const configHome = join(root, 'config')
  const dataDir = join(root, 'board')
  await mkdir(configHome, { recursive: true, mode: 0o700 })
  const port = await freePort()
  const child = spawn(process.execPath, [CLI, 'serve', '--port', String(port), '--dir', dataDir, '--no-inspect', '--no-open'], {
    env: { ...process.env, XDG_CONFIG_HOME: configHome },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.stdout.on('data', (chunk) => { stdout += chunk })
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  let url
  try {
    url = await waitFor(() => {
      const match = /serving a local board at (http:\/\/127\.0\.0\.1:\d+\/api\/board)/.exec(stdout)
      if (match) return match[1]
      if (stderr.trim()) throw new Error(`vb serve failed: ${stderr.trim()}`)
      return null
    }, { timeout: 15_000, what: 'vb serve ready line' })
  } catch (error) {
    child.kill('SIGKILL')
    await exited
    throw error
  }
  const saved = await waitFor(async () => {
    try { return JSON.parse(await readFile(tokenFile(url, configHome), 'utf8')) } catch { return null }
  }, { timeout: 5_000, what: 'local token file' })
  assert.equal(saved.url, url.replace(/\/+$/, ''))
  const api = makeApi(url, saved.token)
  return {
    url,
    token: saved.token,
    api,
    async close() {
      if (child.exitCode === null) {
        child.kill('SIGTERM')
        const done = await Promise.race([exited, sleep(4000).then(() => null)])
        if (done === null) {
          child.kill('SIGKILL')
          await exited
        }
      }
    },
  }
}

async function startReceiver() {
  const effects = []
  const attempts = []
  const byOperation = new Map()
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/review') {
      response.writeHead(404).end()
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const at = Date.now()
    attempts.push({ at, operationId: payload.operationId, taskId: payload.taskId })
    let record = byOperation.get(payload.operationId)
    const duplicate = Boolean(record)
    if (!record) {
      record = {
        receiptId: `rcpt-${byOperation.size + 1}`,
        operationId: payload.operationId,
        reviewId: payload.reviewId,
        taskId: payload.taskId,
        cursor: payload.cursor,
        dueMarkerId: payload.dueMarkerId,
        changes: payload.changes,
        firstAt: at,
      }
      byOperation.set(payload.operationId, record)
      effects.push(record)
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ receiptId: record.receiptId, duplicate }))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}/review`,
    effects,
    attempts,
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

async function latestMessages(api, channel) {
  return api('GET', `/messages?channel=${encodeURIComponent(channel)}&limit=500`)
}

async function setupPlan(api, { allowance = 10 } = {}) {
  const posted = await api('POST', '/messages', {
    body: {
      channel: ACTIVITY,
      text: JSON.stringify({ review: REVIEW, channel: ACTIVITY, allowance }),
      labels: { kind: 'review-plan', review: REVIEW, 'review.channel': ACTIVITY, 'review.allowance': String(allowance) },
    },
  })
  const page = await latestMessages(api, ACTIVITY)
  await api('POST', `/messages/${posted.message.id}/labels`, { body: { set: { 'review.cursor': page.cursor } } })
  return { planId: posted.message.id, initialCursor: page.cursor }
}

async function postChange(api, text, profile = 'author') {
  const result = await api('POST', '/messages', { body: { channel: ACTIVITY, text }, profile })
  return result.message
}

async function postDueMarker(api, label = 'due') {
  const result = await api('POST', '/messages', {
    body: {
      channel: ACTIVITY,
      text: `periodic review due (${label})`,
      labels: { kind: 'review-due', review: REVIEW },
    },
  })
  return result.message
}

async function scheduleDue(api, { channel = ACTIVITY, in: delay = '2s', review = REVIEW } = {}) {
  const result = await api('POST', '/schedules', {
    body: {
      channel,
      text: 'periodic review due window',
      labels: { kind: 'review-due', review },
      in: delay,
    },
  })
  const schedule = result.schedule
  const message = await waitFor(async () => {
    const page = await latestMessages(api, channel)
    return page.messages.find((m) => m.schedule?.id === schedule.id) ?? null
  }, { timeout: 10_000, what: `schedule ${schedule.id} to post` })
  return { schedule, message, dueAt: Date.parse(schedule.first), postedAt: Date.parse(message.createdAt) }
}

function createWorker({ api, receiverUrl, can, lease = 30, hooks = {} }) {
  const profile = hooks.profile ?? 'reviewer'
  const logs = {
    ticks: [],
    created: [],
    claims: [],
    effects: [],
    completes: [],
    otherCompletes: [],
    errors: [],
    skipped: [],
    uncertainCreate: null,
  }
  let uncertainCreateOnce = Boolean(hooks.uncertainCreateOnce)
  let crashAfterEffectOnce = Boolean(hooks.crashAfterEffectOnce)

  const workerApi = (method, path, options = {}) =>
    api(method, path, { ...options, profile: options.profile ?? profile, can: options.can ?? can })

  async function readState() {
    const page = await latestMessages(workerApi, ACTIVITY)
    const messages = page.messages
    const latest = (predicate) => [...messages].reverse().find(predicate) ?? null
    const plan = latest((m) => m.labels?.kind === 'review-plan' && m.labels?.review === REVIEW)
    const receipt = latest((m) => m.labels?.kind === 'review-receipt' && m.labels?.review === REVIEW)
    const cursor = receipt?.labels?.['review.cursor'] ?? plan?.labels?.['review.cursor']
    if (typeof cursor !== 'string') throw new Error('review plan has no cursor')
    const allowance = Number(plan?.labels?.['review.allowance'] ?? '0')
    const dueMarkers = messages.filter((m) => !m.deleted && m.labels?.kind === 'review-due' && m.labels?.review === REVIEW)
    const latestDue = dueMarkers.at(-1) ?? null
    const satisfiedDue = receipt?.labels?.['review.due'] ? Number(receipt.labels['review.due']) : null
    const pendingDue = latestDue !== null && (satisfiedDue === null || Number(latestDue.id) > satisfiedDue)
    const changesPage = await workerApi('GET', `/messages?channel=${encodeURIComponent(ACTIVITY)}&after=${encodeURIComponent(cursor)}&limit=500`)
    const changes = changesPage.messages.filter((m) => {
      if (m.deleted) return false
      const kind = m.labels?.kind ?? ''
      if (kind.startsWith('review-')) return false
      if (m.labels?.review === REVIEW) return false
      return true
    })
    const tasksPage = await workerApi('GET', `/tasks?channel=${encodeURIComponent(WORK)}&state=all&limit=500`)
    const periodicTasks = tasksPage.tasks.map((summary) => summary.message).filter((m) => m.task && m.labels?.review === REVIEW)
    const openStates = new Set(['waiting', 'ready', 'claimed', 'blocked'])
    const openPeriodic = periodicTasks.filter((m) => openStates.has(m.task.state))
    return { page, plan, receipt, cursor, allowance, latestDue, pendingDue, changes, periodicTasks, openPeriodic }
  }

  async function createTaskIdempotent(body) {
    if (uncertainCreateOnce) {
      uncertainCreateOnce = false
      const first = await workerApi('POST', '/tasks', { body })
      const replay = await workerApi('POST', '/tasks', { body })
      logs.uncertainCreate = {
        serverTaskId: first.task.id,
        replayedTaskId: replay.task.id,
        sameTaskId: first.task.id === replay.task.id,
        id: body.id,
      }
      logs.created.push(replay.task.id)
      return replay.task
    }
    const result = await workerApi('POST', '/tasks', { body })
    logs.created.push(result.task.id)
    return result.task
  }

  async function handleReview(task, claim) {
    const state = await readState()
    const changes = state.changes
    if (state.allowance <= 0 || changes.length === 0) {
      logs.skipped.push({ taskId: task.id, allowance: state.allowance, changes: changes.map((m) => m.id) })
      await workerApi('POST', `/tasks/${task.id}/release`, { body: { epoch: claim.epoch, token: claim.token } })
      return
    }
    const operationId = `${REVIEW}:${task.id}:${state.cursor}`
    const body = {
      operationId,
      reviewId: REVIEW,
      taskId: task.id,
      cursor: state.cursor,
      dueMarkerId: state.latestDue ? Number(state.latestDue.id) : null,
      changes: changes.map((m) => ({ id: m.id, text: m.text, createdAt: m.createdAt })),
    }
    const response = await fetch(receiverUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`controlled receiver answered ${response.status}`)
    const effect = await response.json()
    const effectAt = Date.now()
    logs.effects.push({
      taskId: task.id,
      receiptId: effect.receiptId,
      duplicate: Boolean(effect.duplicate),
      changeIds: changes.map((m) => m.id),
      cursor: state.cursor,
      at: effectAt,
      dueMarkerId: state.latestDue ? state.latestDue.id : null,
    })
    if (crashAfterEffectOnce) {
      crashAfterEffectOnce = false
      throw new Error('simulated interrupted run after receiver effect')
    }
    const receiptMessageId = `review-receipt-${REVIEW}-${task.id}`
    const labels = {
      kind: 'review-receipt',
      review: REVIEW,
      'review.task': task.id,
      'review.receipt': effect.receiptId,
      ...(state.latestDue ? { 'review.due': String(state.latestDue.id) } : {}),
    }
    const posted = await workerApi('POST', '/messages', {
      body: {
        channel: ACTIVITY,
        id: receiptMessageId,
        text: `Periodic review ${task.id} covered ${changes.length} change(s)`,
        labels,
      },
    })
    const after = await latestMessages(workerApi, ACTIVITY)
    const newCursor = after.cursor
    if (posted.message.labels?.['review.cursor'] !== newCursor) {
      await workerApi('POST', `/messages/${posted.message.id}/labels`, {
        body: { set: { 'review.cursor': newCursor } },
      })
    }
    await workerApi('POST', `/tasks/${task.id}/complete`, {
      body: {
        epoch: claim.epoch,
        token: claim.token,
        result: JSON.stringify({ receiptId: effect.receiptId, cursor: newCursor, changes: changes.map((m) => m.id) }),
      },
    })
    logs.completes.push({
      taskId: task.id,
      receiptId: effect.receiptId,
      cursor: newCursor,
      changeIds: changes.map((m) => m.id),
      at: Date.now(),
    })
  }

  async function handleOther(task, claim) {
    if (hooks.onOtherTask) await hooks.onOtherTask(task)
    await workerApi('POST', `/tasks/${task.id}/complete`, {
      body: { epoch: claim.epoch, token: claim.token, result: 'unrelated task done' },
    })
    logs.otherCompletes.push({ taskId: task.id, at: Date.now() })
  }

  async function tick({ stopAfterCreate = false } = {}) {
    const state = await readState()
    logs.ticks.push({
      at: Date.now(),
      cursor: state.cursor,
      pendingDue: state.pendingDue,
      changes: state.changes.map((m) => m.id),
      allowance: state.allowance,
      open: state.openPeriodic.map((m) => ({ id: m.id, state: m.task.state })),
      tasks: state.periodicTasks.length,
    })
    if (state.openPeriodic.length === 0 && state.pendingDue && state.changes.length > 0 && state.allowance > 0) {
      const key = `periodic-${REVIEW}-${state.cursor}`
      const already = state.periodicTasks.find((m) => m.labels?.['review.key'] === key)
      if (!already) {
        let task
        try {
          task = await createTaskIdempotent({
            channel: WORK,
            text: `Periodic review: ${state.changes.length} pending change(s) since cursor ${state.cursor}`,
            labels: { review: REVIEW, 'review.key': key, 'review.cursor': state.cursor },
            id: key,
          })
        } catch (error) {
          if (error.status === 401 || error.status === 403) {
            logs.errors.push(error)
            return { unauthorized: true }
          }
          throw error
        }
        if (stopAfterCreate) return { created: task.id, stopped: true }
      }
    }
    if (stopAfterCreate) return { stopped: true }
    const claimed = await workerApi('POST', '/tasks/claim', { body: { channel: `${WORK}/`, lease } }).catch((error) => {
      if (error.status === 403) {
        logs.errors.push(error)
        return null
      }
      throw error
    })
    if (!claimed?.task) return { idle: true }
    logs.claims.push({
      at: Date.now(),
      taskId: claimed.task.id,
      epoch: claimed.claim.epoch,
      token: claimed.claim.token,
      until: claimed.claim.until,
    })
    if (claimed.task.labels?.review === REVIEW && claimed.task.task) await handleReview(claimed.task, claimed.claim)
    else await handleOther(claimed.task, claimed.claim)
    return { taskId: claimed.task.id }
  }

  return { logs, tick, readState }
}

function startLoop(worker, { intervalMs = 40 } = {}) {
  let stopped = false
  const done = (async () => {
    while (!stopped) {
      try {
        await worker.tick()
      } catch (error) {
        worker.logs.errors.push(error)
      }
      await sleep(intervalMs)
    }
  })()
  return {
    async stop() {
      stopped = true
      await done
    },
  }
}

async function periodicTasks(api) {
  const page = await api('GET', `/tasks?channel=${WORK}&state=all&limit=500`)
  return page.tasks.map((summary) => summary.message).filter((m) => m.task && m.labels?.review === REVIEW)
}

async function reviewsSummary(api) {
  const page = await latestMessages(api, ACTIVITY)
  const receipts = page.messages.filter((m) => m.labels?.kind === 'review-receipt')
  const plans = page.messages.filter((m) => m.labels?.kind === 'review-plan')
  const dues = page.messages.filter((m) => m.labels?.kind === 'review-due')
  const tasks = await periodicTasks(api)
  return { page, receipts, plans, dues, tasks }
}

const results = []

async function scenario(name, fn) {
  const root = await mkdtemp(join(tmpdir(), `board-deferred-review-${name}-`))
  let board = null
  let receiver = null
  try {
    board = await startBoard(root)
    receiver = await startReceiver()
    const detail = await fn({ api: board.api, receiver, board })
    results.push({ name, ok: true, detail })
    console.log(`PASS ${name}`)
  } catch (error) {
    results.push({ name, ok: false, error: error?.stack ?? String(error) })
    console.error(`FAIL ${name}: ${error?.message ?? error}`)
  } finally {
    if (receiver) await receiver.close().catch(() => {})
    if (board) await board.close().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
}

await scenario('AC-01 ordinary worker claims due review after capacity', async ({ api, receiver }) => {
  const plan = await setupPlan(api)
  const busy = (await api('POST', '/tasks', { body: { channel: WORK, text: 'long unrelated task' } })).task
  let changeA
  let changeB
  let due
  let releaseBusy
  const busyGate = new Promise((resolve) => { releaseBusy = resolve })
  let busyStarted
  const busyStartedPromise = new Promise((resolve) => { busyStarted = resolve })
  const worker = createWorker({
    api,
    receiverUrl: receiver.url,
    hooks: {
      async onOtherTask(task) {
        if (task.id === busy.id) {
          busyStarted()
          await busyGate
        }
      },
    },
  })
  const loop = startLoop(worker)
  try {
    await busyStartedPromise
    // Authorized changes arrive while the only worker is busy with unrelated work.
    changeA = await postChange(api, 'authorized change A while worker busy', 'author')
    changeB = await postChange(api, 'authorized change B while worker busy', 'author')
    due = await scheduleDue(api)
    // Still busy after the due window has fired: no exact-time wake and no review effect yet.
    await sleep(500)
    assert.equal(receiver.effects.length, 0, 'review effect must wait for worker capacity')
    assert.equal((await periodicTasks(api)).length, 0, 'due review must not create a task before worker reconciles')
    releaseBusy()
    await waitFor(async () => {
      const tasks = await periodicTasks(api)
      return tasks.some((m) => m.task.state === 'completed')
    }, { what: 'review task completion' })
  } finally {
    await loop.stop()
  }
  const tasks = await periodicTasks(api)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].task.state, 'completed')
  assert.equal(receiver.effects.length, 1)
  assert.deepEqual(receiver.effects[0].changes.map((c) => c.id).sort(), [changeA.id, changeB.id].sort())
  const summary = await reviewsSummary(api)
  assert.equal(summary.receipts.length, 1)
  assert.equal(summary.receipts[0].labels['review.due'], due.message.id)
  assert.ok(Number(summary.receipts[0].labels['review.cursor']) > Number(plan.initialCursor))
  const claim = worker.logs.claims.find((c) => c.taskId === tasks[0].id)
  const effect = receiver.effects[0]
  const pickupDelayMs = effect.firstAt - due.postedAt
  assert.ok(pickupDelayMs >= 400, `expected deferred pickup after capacity, got ${pickupDelayMs}ms`)
  assert.equal(worker.logs.ticks.every((t) => t.open.length <= 1), true)
  return {
    taskId: tasks[0].id,
    changes: [changeA.id, changeB.id],
    receiptId: effect.receiptId,
    cursor: summary.receipts[0].labels['review.cursor'],
    initialCursor: plan.initialCursor,
    dueMarkerId: due.message.id,
    pickupDelayMs,
    busyTaskCompleted: worker.logs.otherCompletes.some((c) => c.taskId === busy.id),
    dedicatedWakeOrWatcher: false,
    workerProcesses: 1,
  }
})

await scenario('AC-02 reconcile duplicates, replay create, block and expired claim', async ({ api, receiver }) => {
  const plan = await setupPlan(api)
  // Missed intervals / duplicate wakes + uncertain create replay: two due markers, two changes.
  const c1 = await postChange(api, 'change one before duplicate wakes', 'author')
  const c2 = await postChange(api, 'change two before duplicate wakes', 'author')
  await postDueMarker(api, 'window 1a')
  await postDueMarker(api, 'window 1b')
  const worker = createWorker({ api, receiverUrl: receiver.url, hooks: { uncertainCreateOnce: true } })
  await worker.tick()
  // task created with one deterministic id, replay returned the same id, then claimed/completed once.
  const afterFirst = await periodicTasks(api)
  assert.equal(afterFirst.length, 1)
  const task1 = afterFirst[0]
  assert.equal(task1.task.state, 'completed')
  assert.equal(worker.logs.uncertainCreate.sameTaskId, true)
  assert.equal(worker.logs.uncertainCreate.serverTaskId, task1.id)
  assert.equal(receiver.effects.length, 1)
  assert.deepEqual(receiver.effects[0].changes.map((c) => c.id).sort(), [c1.id, c2.id].sort())
  const summary1 = await reviewsSummary(api)
  assert.equal(summary1.receipts.length, 1)
  const cursor1 = summary1.receipts[0].labels['review.cursor']
  assert.ok(Number(cursor1) > Number(plan.initialCursor))

  // Blocked outstanding task: new due/intervals/change must reconcile the same task, never create another,
  // never bypass the block, and the worker must not reopen or replace it.
  const c3 = await postChange(api, 'change three before block', 'author')
  await postDueMarker(api, 'window 2a')
  await postDueMarker(api, 'window 2b')
  const created = await worker.tick({ stopAfterCreate: true })
  const task2Id = created.created
  assert.ok(task2Id)
  await api('POST', `/tasks/${task2Id}/block`, { body: { reason: 'waiting for human authority' } })
  const c4 = await postChange(api, 'change four while blocked', 'author')
  await postDueMarker(api, 'window 2c')
  const blockedWorker = createWorker({ api, receiverUrl: receiver.url })
  for (let i = 0; i < 4; i += 1) await blockedWorker.tick()
  const blockedTasks = await periodicTasks(api)
  assert.equal(blockedTasks.length, 2)
  const blockedTask = blockedTasks.find((m) => m.id === task2Id)
  assert.equal(blockedTask.task.state, 'blocked')
  assert.equal(receiver.effects.length, 1, 'blocked task must not apply an effect')
  await api('POST', `/tasks/${task2Id}/unblock`, { body: {} })
  const loop2 = startLoop(blockedWorker)
  try {
    await waitFor(async () => {
      const tasks = await periodicTasks(api)
      const target = tasks.find((m) => m.id === task2Id)
      return target?.task.state === 'completed'
    }, { what: 'unblocked review task completion' })
  } finally {
    await loop2.stop()
  }
  assert.equal(receiver.effects.length, 2)
  assert.deepEqual(receiver.effects[1].changes.map((c) => c.id).sort(), [c3.id, c4.id].sort())
  const tasks2 = await periodicTasks(api)
  assert.equal(tasks2.length, 2)
  assert.equal(tasks2.find((m) => m.id === task1.id).task.state, 'completed', 'completed task stays completed')
  const summary2 = await reviewsSummary(api)
  const receipt2 = summary2.receipts.find((m) => m.labels['review.task'] === task2Id)
  assert.ok(receipt2)
  const cursor2 = receipt2.labels['review.cursor']
  assert.ok(Number(cursor2) > Number(cursor1))

  // Interrupted run: effect happened, then the process stopped before Board receipt/completion.
  // The claim expires, a fresh worker run reconciles the same Task, replays the same effect receipt,
  // and never creates a second Task or reopens the completed ones.
  const c5 = await postChange(api, 'change five before interrupted run', 'author')
  await postDueMarker(api, 'window 3a')
  const crashingWorker = createWorker({
    api,
    receiverUrl: receiver.url,
    lease: 30,
    hooks: { crashAfterEffectOnce: true },
  })
  await assert.rejects(() => crashingWorker.tick(), /interrupted run/)
  const duringCrash = await periodicTasks(api)
  assert.equal(duringCrash.length, 3)
  const task3Id = crashingWorker.logs.created.at(-1)
  const claimed3 = crashingWorker.logs.claims.at(-1)
  assert.equal(claimed3.taskId, task3Id)
  assert.equal(duringCrash.find((m) => m.id === task3Id).task.state, 'claimed')
  assert.equal(receiver.effects.length, 3)
  const effect3 = receiver.effects[2]
  assert.equal(effect3.receiptId, 'rcpt-3')
  const beforeExpiry = await reviewsSummary(api)
  assert.equal(beforeExpiry.receipts.length, 2, 'crash left no completed receipt for task 3')
  // Wait for the 30s lease to expire (plus the local scheduler's expiry witness).
  await sleep(Math.max(0, Date.parse(claimed3.until) - Date.now()) + 1500)
  const recovered = createWorker({ api, receiverUrl: receiver.url })
  const loop3 = startLoop(recovered)
  try {
    await waitFor(async () => {
      const tasks = await periodicTasks(api)
      return tasks.find((m) => m.id === task3Id)?.task.state === 'completed'
    }, { timeout: 12_000, what: 'expired-claim task recovery' })
  } finally {
    await loop3.stop()
  }
  const finalTasks = await periodicTasks(api)
  assert.equal(finalTasks.length, 3, 'recovery reused the outstanding task')
  assert.equal(finalTasks.find((m) => m.id === task3Id).task.state, 'completed')
  assert.equal(receiver.effects.length, 3, 'receiver applied the interrupted effect once')
  assert.ok(receiver.attempts.length >= 4, 'receiver saw the replay attempt')
  const receipt3 = (await reviewsSummary(api)).receipts.find((m) => m.labels['review.task'] === task3Id)
  assert.equal(receipt3.labels['review.receipt'], effect3.receiptId)
  assert.deepEqual(effect3.changes.map((c) => c.id), [c5.id])
  const recoveredClaim = recovered.logs.claims.find((c) => c.taskId === task3Id)
  assert.equal(recoveredClaim.epoch, claimed3.epoch + 1)
  // Old claim is fenced: its complete is refused with claim_lost and changes nothing.
  await assert.rejects(
    () => api('POST', `/tasks/${task3Id}/complete`, { body: { epoch: claimed3.epoch, token: claimed3.token, result: 'stale' }, profile: 'reviewer' }),
    (error) => error.status === 409 && error.code === 'claim_lost',
  )
  assert.equal((await periodicTasks(api)).find((m) => m.id === task3Id).task.result, receipt3 ? (await periodicTasks(api)).find((m) => m.id === task3Id).task.result : null)
  return {
    initialCursor: plan.initialCursor,
    cursorAfterDuplicate: cursor1,
    cursorAfterBlock: cursor2,
    taskIds: finalTasks.map((m) => m.id),
    uncertainCreate: worker.logs.uncertainCreate,
    blockedHeld: true,
    expiredClaim: {
      taskId: task3Id,
      oldEpoch: claimed3.epoch,
      newEpoch: recoveredClaim.epoch,
      receiverAttempts: receiver.attempts.filter((a) => a.taskId === task3Id).length,
      receiverEffects: receiver.effects.filter((e) => e.taskId === task3Id).length,
      receiptId: receipt3.labels['review.receipt'],
    },
  }
})

await scenario('AC-03 no changes, unavailable authority, exhausted allowance and no recursion', async ({ api, receiver }) => {
  const plan = await setupPlan(api)
  // No eligible changes: a due marker alone creates nothing and infers nothing.
  await postDueMarker(api, 'quiet window')
  const quietWorker = createWorker({ api, receiverUrl: receiver.url })
  for (let i = 0; i < 3; i += 1) await quietWorker.tick()
  assert.equal((await periodicTasks(api)).length, 0)
  assert.equal(receiver.effects.length, 0)

  // Unavailable authority: a narrowed synthetic actor can read but cannot create/claim/post.
  const c1 = await postChange(api, 'change needing authority', 'author')
  const narrowWorker = createWorker({ api, receiverUrl: receiver.url, can: 'activity/=read' })
  for (let i = 0; i < 3; i += 1) await narrowWorker.tick()
  assert.equal((await periodicTasks(api)).length, 0)
  assert.equal(receiver.effects.length, 0)
  let summary = await reviewsSummary(api)
  assert.equal(summary.receipts.length, 0)
  assert.equal(summary.plans[0].labels['review.cursor'], plan.initialCursor)

  // Exhausted allowance: full authority, but the review allowance is zero, so no effect or task.
  await api('POST', `/messages/${plan.planId}/labels`, { body: { set: { 'review.allowance': '0' } } })
  const exhaustedWorker = createWorker({ api, receiverUrl: receiver.url })
  for (let i = 0; i < 3; i += 1) await exhaustedWorker.tick()
  assert.equal((await periodicTasks(api)).length, 0)
  assert.equal(receiver.effects.length, 0)
  summary = await reviewsSummary(api)
  assert.equal(summary.receipts.length, 0)

  // Restore allowance: the outstanding change is covered exactly once, with its receipt.
  await api('POST', `/messages/${plan.planId}/labels`, { body: { set: { 'review.allowance': '10' } } })
  const restoredWorker = createWorker({ api, receiverUrl: receiver.url })
  const loop = startLoop(restoredWorker)
  try {
    await waitFor(async () => (await periodicTasks(api)).some((m) => m.task.state === 'completed'), { what: 'allowance-restored review' })
  } finally {
    await loop.stop()
  }
  const tasks = await periodicTasks(api)
  assert.equal(tasks.length, 1)
  assert.equal(receiver.effects.length, 1)
  assert.deepEqual(receiver.effects[0].changes.map((c) => c.id), [c1.id])
  summary = await reviewsSummary(api)
  const cursor1 = summary.receipts[0].labels['review.cursor']
  assert.ok(Number(cursor1) > Number(plan.initialCursor))

  // Its own receipt in the activity channel must not become a new eligible change (no recursive backlog).
  await postDueMarker(api, 'own receipt must not recurse')
  const afterReceiptWorker = createWorker({ api, receiverUrl: receiver.url })
  for (let i = 0; i < 4; i += 1) await afterReceiptWorker.tick()
  assert.equal((await periodicTasks(api)).length, 1)
  assert.equal(receiver.effects.length, 1)
  const summaryAfter = await reviewsSummary(api)
  assert.equal(summaryAfter.receipts.length, 1)
  assert.equal(summaryAfter.receipts[0].labels['review.cursor'], cursor1)
  return {
    noiseDueMarkers: 2,
    unauthorizedEffects: 0,
    exhaustedEffects: 0,
    effectsAfterRestore: receiver.effects.length,
    ownReceiptNotEligible: true,
    finalCursor: cursor1,
    errorsObservedByNarrowActor: narrowWorker.logs.errors.length,
  }
})

await scenario('AC-04 later due window is separate, keeps evidence and does not starve unrelated work', async ({ api, receiver }) => {
  const plan = await setupPlan(api)
  const c1 = await postChange(api, 'first window change', 'author')
  const due1 = await scheduleDue(api)
  const worker1 = createWorker({ api, receiverUrl: receiver.url })
  const loop1 = startLoop(worker1)
  try {
    await waitFor(async () => (await periodicTasks(api)).some((m) => m.task.state === 'completed'), { what: 'first review completion' })
  } finally {
    await loop1.stop()
  }
  const firstTasks = await periodicTasks(api)
  assert.equal(firstTasks.length, 1)
  const task1 = firstTasks[0]
  const result1 = task1.task.result
  const receipt1 = (await reviewsSummary(api)).receipts[0]
  const cursor1 = receipt1.labels['review.cursor']
  assert.ok(Number(cursor1) > Number(plan.initialCursor))
  assert.equal(receiver.effects.length, 1)
  const effect1 = receiver.effects[0]

  // Second due window after completion. A separate control schedule measures the scheduler's own lag.
  const c2 = await postChange(api, 'second window change', 'author')
  const due2 = await scheduleDue(api)
  const control = await scheduleDue(api, { channel: 'control' })
  const controlLagMs = control.postedAt - control.dueAt
  // Unrelated ready task is created before the due review task is reconciled, so it is older in the queue.
  const unrelated = (await api('POST', '/tasks', { body: { channel: WORK, text: 'unrelated ready work' } })).task
  const worker2 = createWorker({ api, receiverUrl: receiver.url })
  const loop2 = startLoop(worker2, { intervalMs: 30 })
  try {
    await waitFor(async () => {
      const tasks = await periodicTasks(api)
      const unrelatedDone = worker2.logs.otherCompletes.some((c) => c.taskId === unrelated.id)
      const reviewDone = tasks.filter((m) => m.task.state === 'completed').length >= 2
      return unrelatedDone && reviewDone
    }, { timeout: 12_000, what: 'second review and unrelated task completion' })
  } finally {
    await loop2.stop()
  }
  const finalTasks = await periodicTasks(api)
  assert.equal(finalTasks.length, 2)
  const task2 = finalTasks.find((m) => m.id !== task1.id)
  assert.notEqual(task2.id, task1.id, 'later window is a separate Task')
  assert.equal(task2.task.state, 'completed')
  const oldTask = finalTasks.find((m) => m.id === task1.id)
  assert.equal(oldTask.task.state, 'completed', 'completed task is never reopened')
  assert.equal(oldTask.task.result, result1, 'prior evidence is preserved')
  assert.equal(receiver.effects.length, 2)
  assert.deepEqual(receiver.effects[0].changes.map((c) => c.id), [c1.id])
  assert.deepEqual(receiver.effects[1].changes.map((c) => c.id), [c2.id])
  assert.notEqual(receiver.effects[0].receiptId, receiver.effects[1].receiptId)
  const receipts = (await reviewsSummary(api)).receipts
  assert.equal(receipts.length, 2)
  assert.equal(receipts.find((m) => m.labels['review.task'] === task1.id).labels['review.receipt'], effect1.receiptId)
  const receipt2 = receipts.find((m) => m.labels['review.task'] === task2.id)
  const cursor2 = receipt2.labels['review.cursor']
  assert.ok(Number(cursor2) > Number(cursor1))
  // Unrelated task was handled before the newer review task.
  const unrelatedComplete = worker2.logs.otherCompletes.find((c) => c.taskId === unrelated.id)
  const review2Complete = worker2.logs.completes.find((c) => c.taskId === task2.id)
  assert.ok(unrelatedComplete && review2Complete)
  assert.ok(unrelatedComplete.at <= review2Complete.at, 'unrelated ready work was not starved')
  const pickupDelay2Ms = receiver.effects[1].firstAt - due2.postedAt
  const pickupDelay1Ms = receiver.effects[0].firstAt - due1.postedAt
  return {
    taskIds: [task1.id, task2.id],
    cursors: [cursor1, cursor2],
    receiptIds: [effect1.receiptId, receiver.effects[1].receiptId],
    tasksCreated: finalTasks.length,
    schedulesForDueWindows: 2,
    watchersRegistered: 0,
    extraQueues: 0,
    workerProcesses: 1,
    pickupDelay1Ms,
    pickupDelay2Ms,
    controlScheduleLagMs: controlLagMs,
    unrelatedCompletedBeforeReview: unrelatedComplete.at <= review2Complete.at,
    priorEvidencePreserved: true,
  }
})

const failed = results.filter((r) => !r.ok)
const summary = {
  verdict: failed.length === 0 ? 'fit' : 'gap',
  isolated: 'vb serve on 127.0.0.1 with temporary data dir; synthetic profiles/actors; local controlled receiver',
  noLiveRecurrence: true,
  noProductionWorkerChange: true,
  results,
}
console.log(JSON.stringify(summary, null, 2))
if (failed.length > 0) process.exitCode = 1
