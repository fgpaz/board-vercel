import { DatabaseSync } from 'node:sqlite'

// A bounded outbox, apart from Board's data and business transactions.
// The receiver deduplicates by event_id if its acknowledgment was lost.
export function observationStore(path, capacity = 1000) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new TypeError('invalid capacity')
  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout=0; CREATE TABLE IF NOT EXISTS observations (id TEXT PRIMARY KEY, event TEXT NOT NULL) STRICT')
  const next = db.prepare('SELECT event FROM observations ORDER BY rowid LIMIT 1')
  const insert = db.prepare('INSERT INTO observations(id,event) SELECT ?,? WHERE (SELECT COUNT(*) FROM observations) < ?')
  const remove = db.prepare('DELETE FROM observations WHERE id=?')
  const count = db.prepare('SELECT COUNT(*) AS total FROM observations')
  return {
    enqueue(event) { return insert.run(event.event_id,JSON.stringify(event),capacity).changes === 1 },
    peek() { const row = next.get(); return row && JSON.parse(row.event) },
    remove(id) { if (!remove.run(id).changes) throw new Error('missing event') },
    size() { return count.get().total },
    close() { db.close() }
  }
}
