// D2 durable one-use ledger (#6280). Fail closed: no ledger, no acceptance.
//
// One row per (scope, tenant, node, nonce), inserted atomically before the caller may
// return success. The row is retained at least until its proof can no longer be accepted
// (`retain_until`), then pruned. The ledger keeps no credential, no proof and no body:
// only the tuple that decides a repeat, its key id, and the two times.
//
// What this does not claim: a normal restart reopens the same file and keeps denying
// repeats; a restore of an older copy, a second writer or a re-pointed file is not
// detected here. `ledgerId` is the caller's durable record of which ledger this is, so a
// swapped or misconfigured file denies instead of accepting. Reconciliation after a
// restore stays an operator step; the new lane must not be assumed safe until it is done.
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'

export class LedgerUnavailable extends Error {
  constructor(code, cause) {
    super(code)
    this.name = 'LedgerUnavailable'
    this.code = code
    this.cause = cause
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS consumed (
  scope TEXT NOT NULL,
  tenant TEXT NOT NULL,
  node TEXT NOT NULL,
  nonce TEXT NOT NULL,
  kid TEXT NOT NULL,
  iat INTEGER NOT NULL,
  retain_until INTEGER NOT NULL,
  consumed_at INTEGER NOT NULL,
  PRIMARY KEY (scope, tenant, node, nonce)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS consumed_retain_until ON consumed (retain_until);
`

const isUniqueViolation = (error) => error?.errcode === 1555 || error?.errcode === 2067
  || /UNIQUE constraint failed/i.test(String(error?.message ?? ''))

const isNonEmptyString = (value) => typeof value === 'string' && value.length > 0 && value.length <= 512

/** A fresh ledger identity. The deployment records it durably and passes it on every boot. */
export function newLedgerId() {
  return randomBytes(32).toString('hex')
}

/**
 * Open the ledger file and accredit its continuity. Throws `LedgerUnavailable` when the
 * file cannot be opened, read or written, or when its recorded identity is not `ledgerId`.
 */
export function openLedger({ path, ledgerId, timeoutMs = 2000 }) {
  if (!isNonEmptyString(path) || !isNonEmptyString(ledgerId)) throw new LedgerUnavailable('ledger_config_invalid')
  let database
  try {
    database = new DatabaseSync(path)
    database.exec(`PRAGMA busy_timeout = ${Number.isSafeInteger(timeoutMs) && timeoutMs >= 0 ? timeoutMs : 2000}`)
    database.exec('PRAGMA journal_mode = WAL')
    // A committed consumption must be on disk before success is returned.
    database.exec('PRAGMA synchronous = FULL')
    database.exec('PRAGMA foreign_keys = ON')
    database.exec(SCHEMA)
    const row = database.prepare('SELECT value FROM ledger_meta WHERE key = ?').get('ledger_id')
    if (row === undefined) {
      database.prepare('INSERT INTO ledger_meta (key, value) VALUES (?, ?)').run('ledger_id', ledgerId)
    } else if (row.value !== ledgerId) {
      throw new LedgerUnavailable('ledger_identity_mismatch')
    }
    database.prepare('SELECT count(*) AS total FROM consumed').get()
  } catch (error) {
    try { database?.close() } catch {}
    if (error instanceof LedgerUnavailable) throw error
    throw new LedgerUnavailable('ledger_unavailable', error)
  }
  return ledgerFor(database)
}

function ledgerFor(database) {
  let closed = false
  return {
    path: database.location?.() ?? null,
    /** Consume the proof's one use. `replay` means another reception already won. */
    consume({ scope, tenant, node, nonce, kid, iat, retainUntil, now }) {
      for (const value of [scope, tenant, node, nonce, kid]) if (!isNonEmptyString(value)) throw new LedgerUnavailable('ledger_input_invalid')
      if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(retainUntil) || !Number.isSafeInteger(now))
        throw new LedgerUnavailable('ledger_input_invalid')
      if (closed) throw new LedgerUnavailable('ledger_closed')
      try {
        database.exec('BEGIN IMMEDIATE')
      } catch (error) {
        throw new LedgerUnavailable('ledger_unavailable', error)
      }
      try {
        database.prepare('INSERT INTO consumed (scope, tenant, node, nonce, kid, iat, retain_until, consumed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(scope, tenant, node, nonce, kid, iat, retainUntil, now)
        database.prepare('DELETE FROM consumed WHERE retain_until < ?').run(now)
        database.exec('COMMIT')
        return { ok: true }
      } catch (error) {
        try { database.exec('ROLLBACK') } catch {}
        if (isUniqueViolation(error)) return { ok: false, code: 'replay' }
        throw new LedgerUnavailable('ledger_write_failed', error)
      }
    },
    close() {
      if (closed) return
      closed = true
      database.close()
    },
  }
}
