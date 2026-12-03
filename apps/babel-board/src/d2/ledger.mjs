// D2 durable one-use ledger (#6280). Fail closed: no ledger, no acceptance.
//
// One row per (scope, tenant, node, nonce), inserted atomically before the caller may
// return success. The row is retained at least until its proof can no longer be accepted
// (`retain_until`), then pruned. The ledger keeps no credential, no proof and no body:
// only the tuple that decides a repeat, its key id, and the two times.
//
// Initialization and reopening are two different, non-overlapping operations:
//   - `createLedger` is the bank's explicit, exclusive first boot: it creates the file with
//     O_EXCL and writes the schema and the identity once. It refuses an existing path.
//   - `openLedger` never creates or repairs anything. It proves the file exists by opening it
//     read-only first (a primitive that does not create a missing file in Node 22), checks
//     the recorded identity and the exact shape, and only then reopens for writes over the
//     same file. A missing file, a missing row/table or a swapped file denies: the lane is
//     not recreated at boot and D2 stays closed until an operator reconciles it.
//
// What this does not claim: a restore of an older copy that keeps the same `ledgerId` is not
// detected here (no external witness); a second writer is not tested. Reconciliation after a
// restore stays an operator step, and the new lane must not be assumed safe until it is done.
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { closeSync, openSync, rmSync, statSync } from 'node:fs'

export class LedgerUnavailable extends Error {
  constructor(code, cause) {
    super(code)
    this.name = 'LedgerUnavailable'
    this.code = code
    this.cause = cause
  }
}

// Written once, by `createLedger`, on a file this process created exclusively.
const SCHEMA = `
CREATE TABLE ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE consumed (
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
CREATE INDEX consumed_retain_until ON consumed (retain_until);
`

const CONSUMED_COLUMNS = ['scope', 'tenant', 'node', 'nonce', 'kid', 'iat', 'retain_until', 'consumed_at']
const LEDGER_ID_KEY = 'ledger_id'

const isUniqueViolation = (error) => error?.errcode === 1555 || error?.errcode === 2067
  || /UNIQUE constraint failed/i.test(String(error?.message ?? ''))

const isNonEmptyString = (value) => typeof value === 'string' && value.length > 0 && value.length <= 512
const timeoutValue = (timeoutMs) => (Number.isSafeInteger(timeoutMs) && timeoutMs >= 0 ? timeoutMs : 2000)
const isLedgerConfig = ({ path, ledgerId } = {}) => isNonEmptyString(path) && isNonEmptyString(ledgerId)

/** A fresh ledger identity. The deployment records it durably and passes it on every boot. */
export function newLedgerId() {
  return randomBytes(32).toString('hex')
}

function readIdentity(database) {
  let row
  try {
    row = database.prepare('SELECT value FROM ledger_meta WHERE key = ?').get(LEDGER_ID_KEY)
  } catch (error) {
    throw new LedgerUnavailable('ledger_incomplete', error)
  }
  if (row === undefined || !isNonEmptyString(row.value)) throw new LedgerUnavailable('ledger_incomplete')
  return row.value
}

/** The exact shape this module writes. Anything else is not a ledger it may accredit. */
function assertShape(database) {
  let columns
  try {
    columns = database.prepare('PRAGMA table_info(consumed)').all().map((column) => column.name)
    database.prepare('SELECT count(*) AS total FROM consumed').get()
  } catch (error) {
    throw new LedgerUnavailable('ledger_incomplete', error)
  }
  if (JSON.stringify(columns) !== JSON.stringify(CONSUMED_COLUMNS))
    throw new LedgerUnavailable('ledger_incomplete')
}

function applyRuntimePragmas(database, timeoutMs) {
  database.exec(`PRAGMA busy_timeout = ${timeoutValue(timeoutMs)}`)
  database.exec('PRAGMA journal_mode = WAL')
  // A committed consumption must be on disk before success is returned.
  database.exec('PRAGMA synchronous = FULL')
}

/**
 * Bank-only, exclusive first boot. Creates a brand-new ledger and refuses to touch an
 * existing path: initialization can never be confused with a normal reopen.
 */
export function createLedger({ path, ledgerId, timeoutMs = 2000 }) {
  if (!isLedgerConfig({ path, ledgerId })) throw new LedgerUnavailable('ledger_config_invalid')
  let descriptor
  try {
    descriptor = openSync(path, 'wx', 0o600)
  } catch (error) {
    if (error?.code === 'EEXIST') throw new LedgerUnavailable('ledger_exists', error)
    throw new LedgerUnavailable('ledger_unavailable', error)
  }
  try {
    closeSync(descriptor)
  } catch (error) {
    throw new LedgerUnavailable('ledger_unavailable', error)
  }
  let database
  try {
    database = new DatabaseSync(path)
    applyRuntimePragmas(database, timeoutMs)
    database.exec(SCHEMA)
    database.prepare('INSERT INTO ledger_meta (key, value) VALUES (?, ?)').run(LEDGER_ID_KEY, ledgerId)
    if (readIdentity(database) !== ledgerId) throw new LedgerUnavailable('ledger_identity_mismatch')
    assertShape(database)
  } catch (error) {
    try { database?.close() } catch {}
    for (const suffix of ['', '-wal', '-shm']) {
      try { rmSync(`${path}${suffix}`, { force: true }) } catch {}
    }
    if (error instanceof LedgerUnavailable) throw error
    throw new LedgerUnavailable('ledger_unavailable', error)
  }
  return ledgerFor(database)
}

/**
 * Reopen an existing ledger and accredit its continuity. Throws `LedgerUnavailable` when the
 * file is absent, cannot be read or written, is not this module's exact shape, or records an
 * identity other than `ledgerId`. It never creates the file, its schema or its metadata.
 */
export function openLedger({ path, ledgerId, timeoutMs = 2000 }) {
  if (!isLedgerConfig({ path, ledgerId })) throw new LedgerUnavailable('ledger_config_invalid')
  let before
  try {
    before = statSync(path)
  } catch (error) {
    throw new LedgerUnavailable('ledger_absent', error)
  }
  if (!before.isFile()) throw new LedgerUnavailable('ledger_unavailable')

  // Read-only open: SQLite refuses a missing file here instead of creating one, and this
  // handle cannot write the schema or the metadata back into place.
  let probe
  try {
    probe = new DatabaseSync(path, { readOnly: true })
  } catch (error) {
    throw new LedgerUnavailable('ledger_unavailable', error)
  }
  try {
    if (readIdentity(probe) !== ledgerId) throw new LedgerUnavailable('ledger_identity_mismatch')
    assertShape(probe)
  } finally {
    try { probe.close() } catch {}
  }

  let database
  try {
    database = new DatabaseSync(path)
  } catch (error) {
    throw new LedgerUnavailable('ledger_unavailable', error)
  }
  try {
    // If the path was replaced between the probe and this open, it is not the same file.
    const after = statSync(path)
    if (before.ino !== 0 && after.ino !== 0 && (before.ino !== after.ino || before.dev !== after.dev))
      throw new LedgerUnavailable('ledger_continuity_unknown')
    if (readIdentity(database) !== ledgerId) throw new LedgerUnavailable('ledger_identity_mismatch')
    assertShape(database)
    applyRuntimePragmas(database, timeoutMs)
  } catch (error) {
    try { database.close() } catch {}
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
