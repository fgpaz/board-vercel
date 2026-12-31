// Read-only compatibility projection for current, already authorized message views.
// Neither an inbox cursor nor a read, label or reply starts a new ready occurrence.
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const session = 'board\x1fboard'
const taskEvents = `SELECT idx,event_id,created_at,event_type,json_extract(payload,'$.id') AS task_id,
 json_extract(payload,'$.for') AS assignee, json_extract(payload,'$.epoch') AS epoch,
 json_array_length(payload,'$.needs') AS dependencies
 FROM a2_events WHERE session_id=? AND event_type LIKE 'task.%'
 AND idx >= ? AND json_extract(payload,'$.id') IN (SELECT value FROM json_each(?)) ORDER BY idx`

function occurrence(history, task) {
  let recipient = null, start = null, epoch = 0, initialized = false
  for (const event of history) {
    if (!initialized && event.event_type !== 'task.created') return null
    switch (event.event_type) {
      case 'task.created':
        if (initialized) return null
        initialized = true
        recipient = event.assignee
        if (event.dependencies === 0) start = event
        break
      case 'task.assigned':
        if (recipient !== event.assignee) start = event
        recipient = event.assignee
        break
      case 'task.claimed':
        if (event.epoch !== epoch + 1) return null
        epoch = event.epoch
        start = null
        break
      case 'task.needs_changed':
        start = event.dependencies === 0 ? start ?? event : null
        break
      case 'task.ready':
      case 'task.reopened':
      case 'task.unblocked':
        start = event
        break
      case 'task.released':
      case 'task.expired':
        if (event.epoch !== epoch) return null
        start = event
        break
      case 'task.blocked':
      case 'task.failed':
      case 'task.completed':
      case 'task.canceled':
        start = null
        break
      case 'task.renewed': break
      default: return null
    }
  }
  if (!start || !start.event_id || !Number.isSafeInteger(start.created_at) ||
      !recipient || recipient !== task.for || epoch !== task.epoch) return null
  // Stable wire format of the existing ready consumer. Never expose a raw event ID.
  const frame = ['board.ready-transition.v1', start.idx, start.event_id, start.created_at]
  return {cursor: String(start.idx), stamp: createHash('sha256').update(JSON.stringify(frame)).digest('hex')}
}

export function messageEvidence(dir, data) {
  const views = [data.message, ...(data.messages ?? []), ...(data.threads ?? []).map(t => t.message),
    ...(data.tasks ?? []).map(t => t.message), ...(data.replies ?? [])].filter(m => m && !m.deleted && /^[1-9][0-9]*$/.test(m.id))
  if (!views.length) return data
  const db = new DatabaseSync(join(dir, 'local.db'), {readOnly: true})
  try {
    db.exec('BEGIN')
    const current = db.prepare(`SELECT json_extract(data,'$.revision') AS revision, channel,
      json_extract(data,'$.platformText') AS platform, from_key,
      json_extract(data,'$.task.state') AS state, json_extract(data,'$.task.for') AS assignee,
      json_extract(data,'$.task.epoch') AS epoch FROM board_messages WHERE id=? AND deleted=0`)
    const pending = new Map()
    for (const m of views) {
      if (!Number.isSafeInteger(Number(m.id))) continue
      const row = current.get(Number(m.id))
      if (!row || row.channel !== m.channel || row.revision !== m.revision) continue
      if (row.from_key === null && !row.platform && m.from === null) m.nativeText = true
      if (!m.task) continue
      m.task.readyTransition = null
      if (row.state !== 'ready' || m.task.state !== 'ready' || !m.task.for ||
          row.assignee !== m.task.for || row.epoch !== m.task.epoch) continue
      pending.set(Number(m.id), {task: m.task, events: []})
    }
    if (pending.size) {
      const ids = Array.from(pending.keys())
      for (const row of db.prepare(taskEvents).iterate(session, Math.min(...ids), JSON.stringify(ids))) {
        pending.get(row.task_id)?.events.push(row)
      }
      for (const {task, events} of pending.values()) task.readyTransition = occurrence(events, task)
    }
    return data
  } finally { db.close() }
}
