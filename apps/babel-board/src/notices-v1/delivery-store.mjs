// Durable delivery state for notices v1 (#14661). Board owns this store; the isolated bank reuses
// it instead of keeping a copy. It owns only what the notices port needs to answer pull/confirm
// durably: assignment by Board message ID + destination, attempts and their receipt digests, and
// the one confirmation. It never stores a message body, a receipt value, an actor, a channel label
// or any other content: the message is read again from Board's own API by ID whenever an attempt
// is issued or confirmed.
//
// The file lives under Board's data directory in its own subdirectory, never inside Board's own
// `local.db` and never in one of its tables. Nothing here reads or writes Board's SQL. A2 sessions
// were not used because notices delivery state is not a Board contract event; adding one is a
// product decision outside this store.
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** The store's own directory under Board's dataDir: never Board's `local.db` or any of its tables. */
export const NOTICES_V1_STORE_DIR = 'notices-v1'

/** The one file this store opens. */
export const NOTICES_V1_STORE_FILE = 'delivery.sqlite'

/** The Board-owned path for the notices delivery state under a Board dataDir. */
export const noticesV1StorePath = (dataDir) => join(dataDir, NOTICES_V1_STORE_DIR, NOTICES_V1_STORE_FILE)

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS deliveries (
    delivery_id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    destination TEXT NOT NULL,
    principal TEXT NOT NULL,
    content_digest TEXT NOT NULL,
    assigned_at INTEGER NOT NULL,
    confirmed_at INTEGER,
    confirmed_attempt INTEGER,
    confirmed_receipt_digest TEXT,
    UNIQUE (message_id, destination)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS attempts (
    delivery_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    receipt_digest TEXT NOT NULL,
    issued_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (delivery_id, attempt)
  ) STRICT;
`

export const digestOf = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

/** The ID a Board message and its one authorized destination get: stable across pulls and receipts. */
export const deliveryIdOf = (messageId, destination) =>
  `dlv-${createHash('sha256').update(`${messageId}\u0000${destination}`, 'utf8').digest('hex')}`

export function createDeliveryStore(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;')
  db.exec(SCHEMA)

  const rowOf = db.prepare('SELECT * FROM deliveries WHERE delivery_id = ?')
  const attemptOf = db.prepare('SELECT * FROM attempts WHERE delivery_id = ? ORDER BY attempt DESC LIMIT 1')
  const attemptCountOf = db.prepare('SELECT COUNT(*) AS count FROM attempts WHERE delivery_id = ?')
  const insertDelivery = db.prepare(`
    INSERT INTO deliveries (delivery_id, message_id, destination, principal, content_digest, assigned_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  const insertAttempt = db.prepare('INSERT INTO attempts (delivery_id, attempt, receipt_digest, issued_at, expires_at) VALUES (?, ?, ?, ?, ?)')
  const markConfirmed = db.prepare(`
    UPDATE deliveries SET confirmed_at = ?, confirmed_attempt = ?, confirmed_receipt_digest = ?
    WHERE delivery_id = ? AND confirmed_at IS NULL
  `)

  const transaction = (work) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const answer = work()
      db.exec('COMMIT')
      return answer
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    path,
    close: () => db.close(),

    /**
     * Records the assignment the first time this delivery is seen. A content digest that changed
     * for the same Board message is a conflict: the delivery stays assigned but never gets a new
     * attempt, so no consumer accepts a different body under the same ID.
     */
    assign({ deliveryId, messageId, destination, principal, contentDigest, now = Date.now() }) {
      return transaction(() => {
        const found = rowOf.get(deliveryId)
        if (found) return found.content_digest === contentDigest ? { row: found, conflict: false } : { row: found, conflict: true }
        insertDelivery.run(deliveryId, messageId, destination, principal, contentDigest, now)
        return { row: rowOf.get(deliveryId), conflict: false }
      })
    },

    row: (deliveryId) => rowOf.get(deliveryId) ?? null,

    /** A new attempt for this delivery, with only the receipt's digest kept. */
    issue({ deliveryId, receiptDigest, ttlMs, now = Date.now() }) {
      return transaction(() => {
        const current = attemptOf.get(deliveryId)
        const attempt = (current?.attempt ?? 0) + 1
        const expiresAt = now + ttlMs
        insertAttempt.run(deliveryId, attempt, receiptDigest, now, expiresAt)
        return { attempt, issuedAt: now, expiresAt }
      })
    },

    /** The durable acceptance, only once, for the current attempt and this principal. */
    confirm({ deliveryId, principal, receiptDigest, now = Date.now() }) {
      return transaction(() => {
        const row = rowOf.get(deliveryId)
        if (!row || row.principal !== principal) return { status: 'not_current' }
        if (row.confirmed_at !== null) {
          return { status: row.confirmed_receipt_digest === receiptDigest ? 'confirmed' : 'not_current' }
        }
        const current = attemptOf.get(deliveryId)
        if (!current || current.receipt_digest !== receiptDigest) return { status: 'not_current' }
        if (now > current.expires_at) return { status: 'not_current' }
        markConfirmed.run(now, current.attempt, receiptDigest, deliveryId)
        return { status: 'confirmed' }
      })
    },

    /** A read-only proof by ID: no content, no receipt value, no message body. */
    receipt(deliveryId) {
      const row = rowOf.get(deliveryId)
      if (!row) return null
      const current = attemptOf.get(deliveryId)
      const attempts = attemptCountOf.get(deliveryId).count
      return {
        delivery_id: row.delivery_id,
        message_id: row.message_id,
        destination: row.destination,
        principal: row.principal,
        assigned_at: new Date(row.assigned_at).toISOString(),
        attempts,
        current_attempt: current?.attempt ?? null,
        current_attempt_expires_at: current ? new Date(current.expires_at).toISOString() : null,
        state: row.confirmed_at === null ? (current ? 'attempted' : 'assigned') : 'confirmed',
        confirmed_attempt: row.confirmed_attempt ?? null,
        confirmed_at: row.confirmed_at === null ? null : new Date(row.confirmed_at).toISOString(),
      }
    },
  }
}
