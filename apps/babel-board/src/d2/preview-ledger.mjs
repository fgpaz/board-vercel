// Preview ledger continuity (#6553). Two deliberate, non-overlapping steps:
//   - `init` creates the first test volume's ledger and a separate continuity record beside it,
//     exclusively. It refuses any existing file; it is not a boot mode.
//   - `open` requires that continuity record and then reopens the ledger through `openLedger`,
//     which never creates or repairs. A missing record, a foreign identity or a mismatch closes
//     the preview.
//
// What this does not claim: a whole-volume restore that keeps both files is not detected (no
// external witness), and a second writer is not tested. Reconciliation stays an operator step.
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { LedgerUnavailable, createLedger, openLedger } from './ledger.mjs'

const CONTINUITY_VERSION = 1
const MAX_CONTINUITY_BYTES = 4096

const exists = (path) => {
  try {
    statSync(path)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function writeContinuity({ continuityPath, ledgerId, initializedAt }) {
  try {
    writeFileSync(continuityPath, `${JSON.stringify({ v: CONTINUITY_VERSION, ledgerId, initializedAt })}\n`, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error?.code === 'EEXIST') throw new LedgerUnavailable('continuity_exists', error)
    throw new LedgerUnavailable('continuity_write_failed', error)
  }
}

/** The operator's one-time first-volume step. Never called by `open` or by the ordinary server. */
export function initPreviewLedger({ path, ledgerId, continuityPath } = {}) {
  let ledger
  try {
    if (exists(path)) throw new LedgerUnavailable('ledger_exists')
    if (exists(continuityPath)) throw new LedgerUnavailable('continuity_exists')
    ledger = createLedger({ path, ledgerId })
    const initializedAt = Math.floor(Date.now() / 1000)
    writeContinuity({ continuityPath, ledgerId, initializedAt })
    return { ledger, continuity: { ledgerId, initializedAt } }
  } catch (error) {
    ledger?.close()
    if (error instanceof LedgerUnavailable) throw error
    throw new LedgerUnavailable('ledger_unavailable', error)
  }
}

function readContinuity({ continuityPath, ledgerId }) {
  let stat
  try {
    stat = statSync(continuityPath)
  } catch (error) {
    throw new LedgerUnavailable(error?.code === 'ENOENT' ? 'continuity_absent' : 'continuity_unreadable', error)
  }
  if (!stat.isFile() || stat.size > MAX_CONTINUITY_BYTES) throw new LedgerUnavailable('continuity_incomplete')
  let record
  try {
    record = JSON.parse(readFileSync(continuityPath, 'utf8'))
  } catch (error) {
    throw new LedgerUnavailable('continuity_incomplete', error)
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new LedgerUnavailable('continuity_incomplete')
  if (record.v !== CONTINUITY_VERSION) throw new LedgerUnavailable('continuity_version')
  if (record.ledgerId !== ledgerId) throw new LedgerUnavailable('continuity_identity_mismatch')
  if (!Number.isSafeInteger(record.initializedAt) || record.initializedAt <= 0) throw new LedgerUnavailable('continuity_incomplete')
  return { ledgerId, initializedAt: record.initializedAt }
}

/** The normal preview boot: a continuity record and an existing ledger, or D2 stays closed. */
export function openPreviewLedger({ path, ledgerId, continuityPath } = {}) {
  const continuity = readContinuity({ continuityPath, ledgerId })
  return { ledger: openLedger({ path, ledgerId }), continuity }
}
