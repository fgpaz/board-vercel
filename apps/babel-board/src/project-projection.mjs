import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { compileAccess, union } from '@vercel/board/access'

// Caverna's project memberships, as Board keeps its own copy: one complete snapshot per tenant, its
// version, epoch, digest and an absolute expiry it computes itself. It is never a second role engine:
// it produces only `project/<slug>/` patterns, which the one `Access` a request resolves unions on top
// of the grants (`finalAccess` in `@vercel/board`, applied by `src/server.mjs` only when the deployment
// turns it on). Nothing here reads or writes grants, channels or shared channels.
//
// Activation is deliberately incomplete: this module applies nothing by itself. It has no HTTP route
// and no public receiver, so a snapshot reaches it only in-process (an isolated harness today). See
// README.md, "The project copy", for the gates that stay open.

/** The body's schema: one identifier for the shape every publisher and this receiver agree on. */
export const PROJECTION_SCHEMA = 'caverna.project-projection/1'

/**
 * This receiver's ceiling for a lease. A sanity bound, not an agreed revocation budget: the value a
 * deployment uses is its operator's measured budget, passed in (`BOARD_CAVERNA_LEASE_MS`), and no
 * default exists.
 */
export const MAX_LEASE_MS = 10 * 60 * 1000

/** What a membership may give: every grant permission but `manage`, which is the board's own bookkeeping. */
const PROJECT_PERMISSIONS = new Set(['read', 'post', 'react', 'label', 'sync'])
const STATES = new Set(['active', 'archived'])
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,179}$/
const EPOCH = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const TENANT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const MAX_PROJECTS = 1000
const MAX_MEMBERS = 5000

/** A snapshot this receiver refuses: a 4xx for its publisher, never a partial apply. */
export class ProjectionError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = 'ProjectionError'
    this.status = status
    this.code = code
  }
}

const refuse = (code, message) => new ProjectionError(400, code, message)

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `value`'s own fields, which must be exactly `allowed`: a body that names another is not this contract. */
function fieldsOf(value, allowed, what) {
  if (!isObject(value)) throw refuse('invalid_body', `${what} is an object`)
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw refuse('invalid_body', `${what} names ${key}, which this contract doesn't have`)
  return value
}

const text = (value, pattern, what) => {
  if (typeof value !== 'string' || !pattern.test(value)) throw refuse('invalid_body', `${what} is not a valid identifier`)
  return value
}

/**
 * The body as this receiver reads it, checked whole: schema, one tenant, one epoch, a version, and
 * every project with its channel and members. Anything partial, unknown or out of family refuses the
 * whole body, so no field of it is ever applied alone.
 */
export function readSnapshot(body, tenant) {
  fieldsOf(body, new Set(['schema', 'tenant', 'epoch', 'version', 'projects', 'digest']), 'the body')
  if (body.schema !== PROJECTION_SCHEMA) throw refuse('invalid_body', `the body's schema is ${PROJECTION_SCHEMA}`)
  if (body.tenant !== tenant) throw refuse('tenant_mismatch', 'the body is another tenant\'s')
  const epoch = text(body.epoch, EPOCH, 'epoch')
  if (!Number.isSafeInteger(body.version) || body.version < 1) throw refuse('invalid_body', 'version is a positive integer')
  if (!Array.isArray(body.projects) || body.projects.length > MAX_PROJECTS) throw refuse('invalid_body', `projects is a list of at most ${MAX_PROJECTS}`)
  if (body.digest !== undefined && (typeof body.digest !== 'string' || !/^[0-9a-f]{64}$/.test(body.digest)))
    throw refuse('invalid_body', 'digest is a sha256 in lowercase hex')
  const channels = new Set()
  const ids = new Set()
  const projects = body.projects.map((project) => {
    fieldsOf(project, new Set(['id', 'channel', 'state', 'members']), 'a project')
    const id = text(project.id, ID, 'project id')
    if (typeof project.channel !== 'string' || !project.channel.startsWith('project/') || !SLUG.test(project.channel.slice('project/'.length)))
      throw refuse('invalid_body', 'a project channel is project/<slug>')
    if (channels.has(project.channel)) throw refuse('invalid_body', `two projects name ${project.channel}`)
    if (ids.has(id)) throw refuse('invalid_body', `two projects share id ${id}`)
    channels.add(project.channel)
    ids.add(id)
    if (!STATES.has(project.state)) throw refuse('invalid_body', 'a project state is active or archived')
    if (!Array.isArray(project.members) || project.members.length > MAX_MEMBERS) throw refuse('invalid_body', `members is a list of at most ${MAX_MEMBERS}`)
    const members = new Map()
    for (const member of project.members) {
      fieldsOf(member, new Set(['userId', 'permissions']), 'a member')
      const userId = text(member.userId, ID, 'member userId')
      if (members.has(userId)) throw refuse('invalid_body', `${project.channel} lists ${userId} twice`)
      if (!Array.isArray(member.permissions)) throw refuse('invalid_body', 'a member\'s permissions is a list')
      for (const permission of member.permissions)
        if (!PROJECT_PERMISSIONS.has(permission)) throw refuse('invalid_body', `a membership may give ${[...PROJECT_PERMISSIONS].join(', ')}: not ${String(permission)}`)
      members.set(userId, [...new Set(member.permissions)].sort())
    }
    return { id, channel: project.channel, state: project.state, members: [...members].map(([userId, permissions]) => ({ userId, permissions })) }
  })
  return { schema: PROJECTION_SCHEMA, tenant, epoch, version: body.version, projects, digest: body.digest }
}

/** A snapshot's content as its digest covers it: order-free, so two publishers of one state agree. */
export function canonical(snapshot) {
  return {
    schema: snapshot.schema,
    tenant: snapshot.tenant,
    epoch: snapshot.epoch,
    version: snapshot.version,
    projects: [...snapshot.projects]
      .sort((left, right) => left.channel.localeCompare(right.channel))
      .map((project) => ({
        id: project.id,
        channel: project.channel,
        state: project.state,
        members: [...project.members]
          .sort((left, right) => left.userId.localeCompare(right.userId))
          .map((member) => ({ userId: member.userId, permissions: [...member.permissions].sort() })),
      })),
  }
}

export function digestOf(snapshot) {
  return createHash('sha256').update(JSON.stringify(canonical(snapshot))).digest('hex')
}

/** The Board user ID a person principal names: `oidc:<team-host>:<name>`, the name URL-encoded. Null for anything else. */
export function personUserId(id) {
  const found = typeof id === 'string' ? /^oidc:[^:]+:(.+)$/.exec(id) : null
  if (!found) return null
  try {
    return decodeURIComponent(found[1])
  } catch {
    return null
  }
}

/**
 * The copy, in the deployment's own data directory: `apply` stages a complete snapshot atomically,
 * `accessFor` answers a person's project patterns as they are at `now`, and `finalAccess` is the
 * hook `board()` takes. `clock` and `known` are injected so an isolated harness can move the clock
 * and name the configured people without the server.
 */
export function projectProjection({ dir, tenant, leaseMs, clock = () => Date.now(), known = () => true, publication }) {
  // The caller owns authentication. This binding is configuration, never taken from the payload.
  if (publication !== undefined) {
    if (!isObject(publication) || ![publication.issuer, publication.audience].every(s => typeof s === 'string' && s.trim() !== '') ||
        typeof publication.epoch !== 'string' || !EPOCH.test(publication.epoch))
      throw new TypeError('the project publication needs a fixed issuer, audience and epoch')
    publication = Object.freeze({ issuer: publication.issuer, audience: publication.audience, epoch: publication.epoch })
  }
  if (typeof dir !== 'string' || dir === '') throw new TypeError('the project copy needs the deployment\'s data directory')
  if (typeof tenant !== 'string' || !TENANT.test(tenant)) throw new TypeError('the project copy needs one tenant identifier')
  if (typeof known !== 'function') throw new TypeError('the project copy takes a `known` predicate for configured people')
  // No default lease: the receiver never invents the budget it grants against.
  if (!Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > MAX_LEASE_MS)
    throw new TypeError(`the project copy's lease is an integer of 1..${MAX_LEASE_MS} ms, measured by its operator`)

  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'projection.db'))
  db.exec(`
    CREATE TABLE IF NOT EXISTS caverna_snapshot (
      tenant TEXT PRIMARY KEY,
      epoch TEXT NOT NULL,
      version INTEGER NOT NULL,
      digest TEXT NOT NULL,
      applied_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS caverna_project_member (
      tenant TEXT NOT NULL,
      project_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      state TEXT NOT NULL,
      user_id TEXT NOT NULL,
      permissions TEXT NOT NULL,
      PRIMARY KEY (tenant, project_id, user_id)
    ) STRICT;
  `)
  const snapshotRow = db.prepare('SELECT tenant, epoch, version, digest, applied_at, expires_at FROM caverna_snapshot WHERE tenant = ?')
  // Pin the mode and source of this copy. Never silently adopt a legacy lease
  // as a producer-dated one, or reopen an authoritative copy in legacy mode.
  const publicationKey = publication === undefined ? '' : JSON.stringify([publication.issuer, publication.audience, publication.epoch])
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec('CREATE TABLE IF NOT EXISTS caverna_publication (tenant TEXT PRIMARY KEY, binding TEXT NOT NULL) STRICT')
    const bound = db.prepare('SELECT binding FROM caverna_publication WHERE tenant = ?').get(tenant)
    if (bound ? bound.binding !== publicationKey : publicationKey && snapshotRow.get(tenant))
      throw new TypeError('the project copy needs an authorized reinitialization for this publication')
    if (!bound) db.prepare('INSERT INTO caverna_publication VALUES (?, ?)').run(tenant, publicationKey)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    db.close()
    throw error
  }
  const upsertSnapshot = db.prepare(`
    INSERT INTO caverna_snapshot (tenant, epoch, version, digest, applied_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (tenant) DO UPDATE SET epoch = excluded.epoch, version = excluded.version, digest = excluded.digest,
      applied_at = excluded.applied_at, expires_at = excluded.expires_at
  `)
  const deleteMembers = db.prepare('DELETE FROM caverna_project_member WHERE tenant = ?')
  const insertMember = db.prepare('INSERT INTO caverna_project_member (tenant, project_id, channel, state, user_id, permissions) VALUES (?, ?, ?, ?, ?, ?)')
  // One statement, so a member's patterns and the expiry they are good for are read as one snapshot.
  const activeMembers = db.prepare(`
    SELECT member.channel AS channel, member.permissions AS permissions
    FROM caverna_project_member AS member
    JOIN caverna_snapshot AS snapshot ON snapshot.tenant = member.tenant
    WHERE member.tenant = ? AND member.user_id = ? AND member.state = 'active'
      AND snapshot.applied_at <= ? AND snapshot.expires_at > ?
    ORDER BY member.channel
  `)
  const counts = db.prepare(`
    SELECT (SELECT COUNT(*) FROM caverna_snapshot WHERE tenant = ?) AS snapshots,
      (SELECT COUNT(DISTINCT channel) FROM caverna_project_member WHERE tenant = ?) AS projects,
      (SELECT COUNT(*) FROM caverna_project_member WHERE tenant = ?) AS members
  `)

  /**
   * Applies one complete snapshot. A greater version replaces the copy and its members; a lesser
   * version, an unexpected epoch, a different content for the same version or a body that doesn't
   * pass `readSnapshot` changes nothing at all. A replay of the accepted snapshot (same tenant,
   * epoch, version and digest) is no proof of contact with Caverna: it acknowledges the copy as it
   * is and changes nothing, so it never renews the lease nor restores an expired project. Every
   * write is one transaction: the copy never holds half a snapshot.
   */
  function apply(body, proof) {
    const snapshot = readSnapshot(body, tenant)
    const digest = digestOf(snapshot)
    if (snapshot.digest !== undefined && snapshot.digest !== digest) throw new ProjectionError(409, 'conflict', 'the body\'s digest is not its content\'s')
    const now = clock()
    let expiresAt = now + leaseMs
    if (publication) {
      if (snapshot.epoch !== publication.epoch)
        throw new ProjectionError(409, 'epoch_mismatch', 'unexpected project publication epoch')
      // The authenticated adapter must bind these facts to the same delivery.
      if (!isObject(proof) || proof.issuer !== publication.issuer || proof.audience !== publication.audience ||
          proof.digest !== digest)
        throw refuse('publication_mismatch', 'the publication does not identify this snapshot')
      const { issuedAt, validUntil } = proof
      if (![now, issuedAt, validUntil].every(Number.isSafeInteger) || issuedAt < 0 || issuedAt > now ||
          validUntil <= issuedAt || validUntil - issuedAt > 300_000 || validUntil > 8_640_000_000_000_000)
        throw refuse('invalid_validity', 'invalid project publication validity')
      // Even a delayed, expired higher revision must fence off the older copy.
      expiresAt = Math.min(validUntil, issuedAt + leaseMs)
    } else if (proof !== undefined) {
      throw refuse('publication_mismatch', 'this copy has no bound publisher')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const stored = snapshotRow.get(tenant)
      if (stored) {
        if (stored.epoch !== snapshot.epoch)
          throw new ProjectionError(409, 'epoch_mismatch', 'the body is another epoch of this tenant: new epochs are an authorized reinitialization, not a version')
        if (snapshot.version < stored.version) throw new ProjectionError(409, 'stale_version', `the copy already has version ${stored.version}`)
        if (snapshot.version === stored.version) {
          if (digest !== stored.digest) throw new ProjectionError(409, 'conflict', `version ${stored.version} is already applied with another content`)
          // Already applied: nothing to write. Renewal needs fresh proof from Caverna, which no
          // replay carries, so an expired copy stays expired.
          const receipt = status()
          db.exec('COMMIT')
          return receipt
        }
      }
      deleteMembers.run(tenant)
      for (const project of snapshot.projects)
        for (const member of project.members)
          insertMember.run(tenant, project.id, project.channel, project.state, member.userId, JSON.stringify(member.permissions))
      upsertSnapshot.run(tenant, snapshot.epoch, snapshot.version, digest, now, expiresAt)
      const receipt = status()
      db.exec('COMMIT')
      return receipt
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * What `userId` may do in projects at `now`, as the patterns the one `Access` unions: only the
   * channels of projects that are active in a copy that has not expired. Null when that is nothing,
   * which leaves the `project/` family as closed as it is without a copy.
   */
  function accessFor(userId, now = clock()) {
    if (typeof userId !== 'string' || userId === '') return null
    const can = {}
    if (!Number.isSafeInteger(now)) return null
    for (const row of activeMembers.all(tenant, userId, now, now)) {
      const permissions = JSON.parse(row.permissions)
      if (permissions.length > 0) can[`${row.channel}/`] = permissions
    }
    return Object.keys(can).length > 0 ? can : null
  }

  /** The copy's version, digest, epoch and expiry, and its size: no member and no channel names. */
  function status() {
    const row = snapshotRow.get(tenant)
    if (!row) return null
    const found = counts.get(tenant, tenant, tenant)
    return {
      ...(publication && { issuer: publication.issuer, audience: publication.audience }),
      tenant: row.tenant,
      epoch: row.epoch,
      version: row.version,
      digest: row.digest,
      appliedAt: new Date(row.applied_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      projects: found.projects,
      members: found.members,
    }
  }

  /**
   * `board()`'s `finalAccess`: a verified person whose ID names a configured person gets what the
   * copy gives them, and nothing else changes. A person's installation is not the person, so it
   * infers nothing here; an unconfigured ID, an expired or missing copy, an archived project and an
   * unknown member all leave the access as the grants gave it. A copy that can't be read never
   * grants.
   */
  async function finalAccess(principal, access) {
    if (principal?.kind !== 'person') return access
    const userId = personUserId(principal.id)
    if (userId === null || !known(userId)) return access
    let can = null
    try {
      can = accessFor(userId)
    } catch {
      return access
    }
    return can === null ? access : union([access, compileAccess(can)])
  }

  return { apply, accessFor, status, finalAccess, close: () => db.close() }
}
