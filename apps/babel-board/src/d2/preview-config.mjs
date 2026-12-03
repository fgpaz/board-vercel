// Preview D2 configuration (#6553). One explicit, operator-mounted file: no production value,
// path, key or clock has a default here, and the ordinary `server.mjs` never imports this module.
//
// The file carries references only: the team domain, the preview origin, the trial gate and its
// audience, the single Tesla installation principal, the D2 registry tuple, the exact GET/POST
// targets, the ledger identity and the paths under the preview data volume. A missing, duplicated
// or contradictory fact throws: the preview does not start half-open.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { parseBoardPeople } from '../access.mjs'

const HEX64 = /^[0-9a-f]{64}$/
const ROUTE = /^(GET|POST) (\/[^\s#]*)$/
const INSTALLATION = /^([a-z0-9][a-z0-9_-]{0,63})@([a-z0-9][a-z0-9_-]{0,63})$/
const HEADER_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/

/** The one vector's public key, tenant, node, audience and clock are bank-only: never a deployment fact. */
const FIXTURE_PUBLIC_KEY = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'
const FIXTURE_VALUES = new Set(['d2-fixture-tenant', 'd2-fixture-node', 'd2-fixture-aud', 'banco-d2-703'])
const FIXTURE_CLOCK = 1700000000

/** Headers that always name an actor, a credential or a profile; no transport list may drop them. */
const NEVER_DROP = /^(authorization|cookie|cf-access-jwt-assertion|proxy-authorization)$|^x-board-/
/** Headers the verifier needs as they arrived; dropping them would change what is verified. */
const KEEP = new Set(['host', 'accept', 'content-type', 'content-length', 'connection', 'accept-encoding', 'user-agent', 'x-board-node-proof'])

const fail = (why) => { throw new TypeError(`preview config: ${why}`) }
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.length > 0 && value === value.trim()
const integer = (value) => Number.isSafeInteger(value)

function httpsOrigin(value, what) {
  let url
  try {
    url = new URL(value)
  } catch {
    return fail(`${what} is not a URL`)
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.port)
    fail(`${what} must be a bare https origin`)
  return url
}

function teamOrigin(value) {
  const url = httpsOrigin(value, 'teamDomain')
  if (!url.hostname.endsWith('.cloudflareaccess.com')) fail('teamDomain must be a <team>.cloudflareaccess.com origin')
  return url
}

/** The exact target is compared before any decoding, so it must round-trip through URL unchanged. */
function exactTarget(target) {
  const match = ROUTE.exec(target)
  if (!match) fail(`route ${JSON.stringify(target)} is not "GET /…" or "POST /…"`)
  const path = target.slice(match[1].length + 1)
  if (path.startsWith('//') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) fail(`route ${target} is not a path`)
  const url = new URL(path, 'https://preview.invalid')
  if (`${url.pathname}${url.search}` !== path) fail(`route ${target} would be normalized`)
  return target
}

export function loadPreviewConfig({ configPath, dataDir } = {}) {
  if (!nonEmpty(configPath) || !configPath.startsWith('/')) fail('BOARD_PREVIEW_CONFIG must be an absolute path')
  if (!nonEmpty(dataDir) || !dataDir.startsWith('/') || dataDir === '/' || dataDir === '/data')
    fail('BOARD_PREVIEW_DATA_DIR must be an explicit preview volume path, never the production /data')

  let text
  try {
    text = readFileSync(configPath, 'utf8')
  } catch (error) {
    return fail(`cannot read ${configPath}: ${error?.code ?? error?.name}`)
  }
  if (text.length > 64 * 1024) fail('the config file is larger than 64 KB')
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return fail('the config file is not JSON')
  }
  if (!isPlainObject(raw)) fail('the config file must be a JSON object')

  const origin = httpsOrigin(raw.origin, 'origin')
  const team = teamOrigin(raw.teamDomain)
  if (!nonEmpty(raw.legacyAudience)) fail('legacyAudience is required')
  if (raw.legacyAudience === raw.gate?.audience && raw.gate?.mode !== 'shared-audience')
    fail('a separate trial audience cannot equal legacyAudience')

  if (!isPlainObject(raw.gate)) fail('gate is required')
  if (!nonEmpty(raw.gate.audience)) fail('gate.audience is required')
  if (!nonEmpty(raw.gate.commonName) || raw.gate.commonName.includes(',') || /\s/.test(raw.gate.commonName))
    fail('gate.commonName must be one signed common_name')
  if (raw.gate.mode !== 'separate-audience' && raw.gate.mode !== 'shared-audience')
    fail('gate.mode must be separate-audience or shared-audience')
  if (raw.gate.mode === 'separate-audience' && raw.gate.audience === raw.legacyAudience)
    fail('separate-audience needs its own audience')
  if (raw.gate.mode === 'shared-audience' && raw.gate.audience !== raw.legacyAudience)
    fail('shared-audience is the explicit same-audience scenario and must name legacyAudience')

  const people = parseBoardPeople(raw.people)
  if (people.size !== 1) fail('exactly one Tesla person is admitted in the preview')
  const [person] = people.values()
  if (person.admin) fail('the trial installation is not an administrator')
  const installation = INSTALLATION.exec(raw.installation ?? '')
  if (!installation) fail('installation must be person@machine')
  const [, personName, machine] = installation
  if (!people.has(personName)) fail('installation names a person that is not configured')
  const handle = `${personName}@${machine}`
  const principalId = `oidc:${team.host.toLowerCase()}:installation:${personName}:${machine}`

  if (!nonEmpty(raw.scope)) fail('scope is required')
  if (!Array.isArray(raw.routes) || raw.routes.length < 1 || raw.routes.length > 2)
    fail('routes must name one or two exact targets')
  const routes = raw.routes.map(exactTarget)
  if (new Set(routes).size !== routes.length) fail('routes repeat a target')

  const limits = raw.limits
  if (!isPlainObject(limits)) fail('limits are required')
  if (!integer(limits.iatWindowSeconds) || limits.iatWindowSeconds <= 0) fail('limits.iatWindowSeconds is required')
  if (!integer(limits.clockSkewSeconds) || limits.clockSkewSeconds < 0) fail('limits.clockSkewSeconds is required')
  if (!integer(limits.maxBodyBytes) || limits.maxBodyBytes < 0 || limits.maxBodyBytes > 1024 * 1024)
    fail('limits.maxBodyBytes must be 0..1 MiB')

  // Edge transport headers may be dropped before verification; actor headers never can.
  const transitHeaders = raw.transitHeaders ?? []
  if (!Array.isArray(transitHeaders)) fail('transitHeaders must be a list')
  const transit = new Set()
  for (const name of transitHeaders) {
    if (!HEADER_NAME.test(name)) fail(`transit header ${JSON.stringify(name)} is not a lowercase header name`)
    if (NEVER_DROP.test(name)) fail(`transit header ${name} names an actor or a credential`)
    if (KEEP.has(name)) fail(`transit header ${name} is part of the verified request`)
    transit.add(name)
  }

  if (!isPlainObject(raw.ledger)) fail('ledger is required')
  if (!HEX64.test(raw.ledger.id ?? '')) fail('ledger.id must be 32 random bytes as lowercase hex')
  for (const name of ['path', 'continuityPath']) {
    const value = raw.ledger[name]
    if (!nonEmpty(value) || !value.startsWith('/') || value === '/' || !value.startsWith(`${dataDir}/`))
      fail(`ledger.${name} must be an absolute path under BOARD_PREVIEW_DATA_DIR`)
  }
  if (raw.ledger.path === raw.ledger.continuityPath) fail('ledger.path and ledger.continuityPath must differ')

  const registry = raw.registry
  if (!isPlainObject(registry)) fail('registry is required')
  if (!nonEmpty(registry.tenant) || !nonEmpty(registry.node)) fail('registry.tenant and registry.node are required')
  if (!HEX64.test(registry.publicKeyHex ?? '')) fail('registry.publicKeyHex must be 32 bytes as lowercase hex')
  if (registry.publicKeyHex === FIXTURE_PUBLIC_KEY) fail('the bank fixture key is not a deployment key')
  if (registry.principal !== principalId) fail('registry.principal is not the configured installation principal')
  if (!integer(registry.observedAt) || !integer(registry.validUntil)) fail('registry.observedAt and registry.validUntil are required')
  if (registry.observedAt === FIXTURE_CLOCK || registry.validUntil === FIXTURE_CLOCK) fail('the bank clock is not a deployment fact')
  const now = Math.floor(Date.now() / 1000)
  if (registry.observedAt > now) fail('registry.observedAt is in the future')
  if (registry.validUntil < now) fail('registry.validUntil has passed')

  if (FIXTURE_VALUES.has(registry.tenant) || FIXTURE_VALUES.has(registry.node) || FIXTURE_VALUES.has(raw.gate.audience))
    fail('a bank fixture value is not a deployment fact')
  if (origin.hostname.endsWith('.invalid') || team.hostname.endsWith('.invalid') || person.email.endsWith('.invalid'))
    fail('a .invalid name is bank-only')
  if (raw.scope === 'banco-d2-703') fail('the bank scope is not a deployment scope')
  if (raw.gate.audience === raw.legacyAudience && raw.gate.mode !== 'shared-audience') fail('gate audience is ambiguous')

  const publicKey = Buffer.from(registry.publicKeyHex, 'hex')
  return {
    configPath,
    dataDir,
    origin: origin.origin,
    teamDomain: team.origin,
    issuer: team.origin,
    legacyAudience: raw.legacyAudience,
    gate: { audience: raw.gate.audience, commonName: raw.gate.commonName, sharedAudience: raw.gate.mode === 'shared-audience' },
    destination: { origin: origin.origin, aud: raw.gate.audience },
    people,
    installation: { person: personName, machine, handle, principalId, email: person.email },
    principal: {
      id: principalId,
      kind: 'workflow',
      handle,
      expiresAt: new Date(registry.validUntil * 1000),
      facts: {
        issuer: 'oidc',
        iss: team.origin,
        claims: { sub: `installation:${personName}:${machine}`, email: person.email, person: personName },
      },
    },
    registry: {
      tenant: registry.tenant,
      node: registry.node,
      kid: createHash('sha256').update(publicKey).digest('hex'),
      publicKey,
      principal: principalId,
      observedAt: registry.observedAt,
      validUntil: registry.validUntil,
    },
    scope: raw.scope,
    routes,
    limits: {
      iatWindowSeconds: limits.iatWindowSeconds,
      clockSkewSeconds: limits.clockSkewSeconds,
      maxBodyBytes: limits.maxBodyBytes,
      routes,
    },
    transitHeaders: transit,
    ledger: { id: raw.ledger.id, path: raw.ledger.path, continuityPath: raw.ledger.continuityPath },
  }
}
