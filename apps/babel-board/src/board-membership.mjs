// Custody only: no route or authorization. Lookups read the stored photo and
// return the link and role; they never decide access.
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const MAX_BYTES = 256 * 1024
const TTL = 4 * 60 * 1000
const ISSUED_AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const exact = (v, keys) => object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k))
const identifier = (v) => typeof v === 'string' && v.length > 0 && Buffer.byteLength(v) <= 128 && v === v.trim() && !/[\u0000-\u001f\u007f]/.test(v)
const fail = (message) => { throw new Error(`board membership: ${message}`) }

// provider is an explicitly injected bank capability, not an HTTP header or Access claim.
// It must authenticate the caller independently and return exactly true.
export function boardMembership({ dir, tenant, project, epoch, provider, clock = () => Date.now() }) {
  if (typeof dir !== 'string' || !dir || ![tenant, project, epoch].every(identifier) || typeof provider !== 'function' || typeof clock !== 'function') fail('invalid configuration')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'board-membership.db'))
  db.exec(`CREATE TABLE IF NOT EXISTS snapshot (
    tenant TEXT NOT NULL, project TEXT NOT NULL, epoch TEXT NOT NULL,
    revision INTEGER NOT NULL, digest TEXT NOT NULL, body BLOB NOT NULL,
    valid_until TEXT NOT NULL, PRIMARY KEY (tenant, project)
  ) STRICT`)
  const get = db.prepare('SELECT epoch, revision, digest, valid_until FROM snapshot WHERE tenant = ? AND project = ?')
  const current = db.prepare('SELECT epoch, revision, digest, valid_until, body FROM snapshot WHERE tenant = ? AND project = ?')
  const put = db.prepare(`INSERT INTO snapshot VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant, project) DO UPDATE SET epoch=excluded.epoch, revision=excluded.revision,
    digest=excluded.digest, body=excluded.body, valid_until=excluded.valid_until`)

  // One structural reader for both the ACK path and lookups: the stored raw bytes are parsed
  // once into the same shape, so no lookup can accept a photo the custody path would reject.
  function parsePhoto(raw) {
    if (!Buffer.isBuffer(raw) || raw.length === 0 || raw.length > MAX_BYTES) fail('invalid raw body size')
    // Fatal UTF-8 decoding prevents hashing bytes different from those parsed.
    let photo
    try { photo = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) } catch { fail('invalid JSON') }
    if (!exact(photo, ['schema', 'kind', 'destination', 'tenant', 'project', 'epoch', 'revision', 'issued_at', 'people']) ||
        photo.schema !== 'caverna.membership/v0' || photo.kind !== 'project' || photo.destination !== 'board' ||
        photo.tenant !== tenant || photo.project !== project || photo.epoch !== epoch ||
        !Number.isSafeInteger(photo.revision) || photo.revision < 1 || !Array.isArray(photo.people)) fail('invalid snapshot')
    const accessPairs = new Set()
    const accounts = new Set()
    for (const person of photo.people) {
      if (!exact(person, ['access_iss', 'access_sub', 'subject', 'role']) ||
          ![person.access_iss, person.access_sub, person.subject].every(identifier) ||
          !['owner', 'member'].includes(person.role)) fail('invalid person')
      const pair = JSON.stringify([person.access_iss, person.access_sub])
      if (accessPairs.has(pair) || accounts.has(person.subject)) fail('duplicate identity')
      accessPairs.add(pair)
      accounts.add(person.subject)
    }
    if (typeof photo.issued_at !== 'string' || !ISSUED_AT.test(photo.issued_at)) fail('invalid issued_at')
    return photo
  }

  async function receive(raw, authentication) {
    if (await provider(authentication) !== true) fail('provider not authenticated')
    const photo = parsePhoto(raw)
    const issued = Date.parse(photo.issued_at)
    const now = clock()
    if (!Number.isFinite(issued) || !Number.isFinite(now) || issued > now || now >= issued + TTL) fail('snapshot not fresh')
    const digest = createHash('sha256').update(raw).digest('hex')
    const until = new Date(issued + TTL).toISOString()
    db.exec('BEGIN IMMEDIATE')
    let validUntil = until
    try {
      const previous = get.get(tenant, project)
      if (previous) {
        if (previous.epoch !== epoch || photo.revision < previous.revision) fail('epoch or revision conflict')
        if (photo.revision === previous.revision) {
          if (previous.digest !== digest) fail('digest conflict')
          validUntil = previous.valid_until
        } else put.run(tenant, project, epoch, photo.revision, digest, raw, until)
      } else put.run(tenant, project, epoch, photo.revision, digest, raw, until)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    return { kind: 'project', tenant, destination: 'board', epoch, applied_revision: photo.revision, applied_digest: digest, valid_until: validUntil }
  }

  // The single stored photo is the only source: no index, side table or cached revision. A lookup
  // re-reads it, re-checks its digest and expiry, and answers only for the photo now in custody.
  function currentPhoto() {
    const row = current.get(tenant, project)
    if (!row) fail('snapshot missing')
    if (row.epoch !== epoch) fail('snapshot epoch mismatch')
    const raw = Buffer.from(row.body)
    if (createHash('sha256').update(raw).digest('hex') !== row.digest) fail('snapshot digest mismatch')
    const photo = parsePhoto(raw)
    if (photo.revision !== row.revision) fail('snapshot revision mismatch')
    const now = clock()
    const issued = Date.parse(photo.issued_at)
    const until = Date.parse(row.valid_until)
    if (!Number.isFinite(issued) || until !== issued + TTL) fail('snapshot validity mismatch')
    if (!Number.isFinite(now) || now < issued || now >= until) fail('snapshot not fresh')
    return {
      photo,
      scope: { tenant, project, epoch: photo.epoch, revision: photo.revision, digest: row.digest, valid_until: row.valid_until },
    }
  }

  // `verified` must be produced by the caller's verification boundary (Access assertion or Caverna
  // bearer), never copied from a request header or body. This bench checks its shape and tenant; it
  // does not verify signatures, and it never turns a link into access.
  function verifiedIdentity(value, keys) {
    if (!exact(value, keys) || !Object.values(value).every(identifier)) fail('invalid verified identity')
    if (value.tenant !== tenant) fail('identity tenant mismatch')
    return value
  }

  function uniquePerson(people, match, what) {
    const found = people.filter(match)
    if (found.length === 0) fail(`${what} absent`)
    if (found.length > 1) fail(`${what} ambiguous`)
    return found[0]
  }

  // Link and role plus the scope of the photo that answered. Never ACL, grants or an access decision.
  const binding = (person, scope) => ({
    subject: person.subject,
    role: person.role,
    access: { iss: person.access_iss, sub: person.access_sub },
    photo: scope,
  })

  // Exact read by the Access pair of the verified assertion, under this tenant.
  function resolveAccess(verified) {
    const access = verifiedIdentity(verified, ['tenant', 'issuer', 'subject'])
    const { photo, scope } = currentPhoto()
    const person = uniquePerson(photo.people, (p) => p.access_iss === access.issuer && p.access_sub === access.subject, 'access pair')
    uniquePerson(photo.people, (p) => p.subject === person.subject, 'account binding')
    return binding(person, scope)
  }

  // Inverse read by the Caverna account `sub` of the verified bearer, under this tenant.
  function resolveCavernaSubject(verified) {
    const account = verifiedIdentity(verified, ['tenant', 'subject'])
    const { photo, scope } = currentPhoto()
    const person = uniquePerson(photo.people, (p) => p.subject === account.subject, 'caverna subject')
    uniquePerson(photo.people, (p) => p.access_iss === person.access_iss && p.access_sub === person.access_sub, 'access pair')
    return binding(person, scope)
  }

  // The narrow read face another mount may share: the two lookups only, never `receive`.
  const readers = Object.freeze({ resolveAccess, resolveCavernaSubject })
  return { receive, resolveAccess, resolveCavernaSubject, readers, close: () => db.close() }
}
