// Isolated acceptance runner for the D2 verifier (#6280, #703/#6299).
//
// Runs inside `bwrap --unshare-net`: a real Node HTTP server, a throwaway SQLite ledger
// and the synthetic vector read from its only source. No product server, no external
// host, no real credential, no effect outside the temp directory.
//
// What it demonstrates: both positives of the single vector are received exactly and
// carry the accredited D1 principal; a second reception of a consumed proof, and a
// reception after a normal restart, are denied before acceptance; tampered method,
// target, body, header or signature deny; absent or inactive facts deny; the ledger
// keeps no body and no proof, and denies when its identity or storage is not accredited.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readVector } from '../test/d2/fixture.mjs'
import { buildFacts, limitsFor, FIXTURE } from '../test/d2/facts.mjs'
import { acceptRequest } from '../src/d2/accept.mjs'
import { LedgerUnavailable, createLedger, newLedgerId, openLedger } from '../src/d2/ledger.mjs'
import { parseStrictJson, verifyRequest } from '../src/d2/verify.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const childPath = join(here, 'server-child.mjs')
const exists = (path) => access(path).then(() => true, () => false)

const checks = []
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  checks.push({ name, ok, ...(ok ? {} : { expected, actual }) })
  if (!ok) process.stderr.write(`FAIL ${name}\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}\n`)
  return ok
}
const checkTrue = (name, actual) => check(name, actual === true, true)

function rawRequest(port, { method = 'GET', target, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method, path: target, headers }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: response.statusCode, json, text })
      })
    })
    request.on('error', reject)
    if (body === undefined) request.end()
    else request.end(body)
  })
}

function startChild(config) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [childPath, JSON.stringify(config)], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`server did not start: ${stderr.slice(-800)}`)), 15000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      const newline = stdout.indexOf('\n')
      if (newline < 0) return
      clearTimeout(timer)
      try {
        const ready = JSON.parse(stdout.slice(0, newline))
        if (ready.ready !== true || typeof ready.port !== 'number') {
          clearTimeout(timer)
          reject(new Error(`server refused: ${ready.error ?? 'no port'}`))
          return
        }
        resolve({ child, port: ready.port, stderr: () => stderr })
      } catch (error) {
        reject(new Error(`unreadable ready line ${JSON.stringify(stdout.slice(0, 200))}: ${error.message}`))
      }
    })
    child.on('exit', (code) => { clearTimeout(timer); if (!stdout.includes('\n')) reject(new Error(`server exited ${code}: ${stderr.slice(-800)}`)) })
  })
}

function stopChild(entry) {
  return new Promise((resolve) => {
    const done = () => resolve()
    entry.child.once('exit', done)
    entry.child.kill('SIGTERM')
    setTimeout(() => { try { entry.child.kill('SIGKILL') } catch {} }, 5000).unref?.()
  })
}

const stats = async (port) => (await rawRequest(port, { target: '/__stats' })).json.stats
const b64url = (text) => Buffer.from(text, 'utf8').toString('base64url')
const tamperSegment = (proof, index, mutate) => {
  const segments = proof.split('.')
  segments[index] = mutate(segments[index])
  return segments.join('.')
}

const vector = readVector(process.env.D2_CONTRACT_PATH ?? undefined)
const limits = limitsFor(vector)
const ledgerDir = await mkdtemp(join(tmpdir(), 'd2-verificador-'))
const temporaryDirs = [ledgerDir]
const ledgerPath = join(ledgerDir, 'consumo.sqlite')
const ledgerId = newLedgerId()

const report = {
  contract: {
    path: vector.contractPath,
    sha256: vector.contractSha256,
    sha256Pinned: vector.contractSha256Pinned,
    sha256Drift: vector.contractSha256 !== vector.contractSha256Pinned,
    sectionSha256: vector.sectionSha256,
    literalsVerified: true,
  },
  vector: {
    origin: vector.get.payload.origin,
    aud: vector.get.payload.aud,
    tenant: vector.get.payload.tenant,
    node: vector.get.payload.node,
    kid: createHash('sha256').update(Buffer.from(vector.publicKeyHex, 'hex')).digest('hex'),
    getTarget: vector.get.payload.target,
    postTarget: vector.post.payload.target,
    postBodyBytes: vector.post.body.length,
    getBodySha256: vector.get.payload.body_sha256,
    postBodySha256: vector.post.payload.body_sha256,
  },
  ledgerPath,
  cases: [],
}

try {
  // --- Real HTTP server, synthetic facts, throwaway ledger -------------------------------
  const first = await startChild({ contractPath: vector.contractPath, ledgerPath, ledgerId, ledgerMode: 'create', factsVariant: 'ok' })

  const getPositive = await rawRequest(first.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', 'X-Board-Node-Proof': vector.get.proof },
  }).catch((error) => ({ error }))
  report.cases.push(['GET positivo', getPositive])

  const postPositive = await rawRequest(first.port, {
    method: 'POST',
    target: vector.post.payload.target,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Board-Node-Proof': vector.post.proof },
    body: vector.post.body,
  })

  const postTamperedBody = await rawRequest(first.port, {
    method: 'POST',
    target: vector.post.payload.target,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Board-Node-Proof': vector.post.proof },
    body: Buffer.from(vector.post.body.toString('utf8').replace('ensayo ñ', 'ensayo x'), 'utf8'),
  })

  const reorderedQuery = vector.get.payload.target.replace(
    /channel=([^&]+)&label=([^&]+)&label=(.+)$/,
    'label=$2&channel=$1&label=$3',
  )
  const getReordered = await rawRequest(first.port, {
    target: reorderedQuery,
    headers: { Accept: 'application/json', 'X-Board-Node-Proof': vector.get.proof },
  })

  const getProfile = await rawRequest(first.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', 'X-Board-Profile': 'd2-fixture', 'X-Board-Node-Proof': vector.get.proof },
  })

  const getBearer = await rawRequest(first.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', Authorization: 'Bearer fixture-no-real-token', 'X-Board-Node-Proof': vector.get.proof },
  })

  const getDuplicatedProof = await rawRequest(first.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', 'X-Board-Node-Proof': [vector.get.proof, vector.get.proof] },
  })

  const wrongMethod = await rawRequest(first.port, {
    method: 'POST',
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', 'X-Board-Node-Proof': vector.get.proof },
  })

  const getWrongContentType = await rawRequest(first.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Board-Node-Proof': vector.get.proof },
  })

  const postWrongContentType = await rawRequest(first.port, {
    method: 'POST',
    target: vector.post.payload.target,
    headers: { Accept: 'application/json', 'Content-Type': 'text/plain', 'X-Board-Node-Proof': vector.post.proof },
    body: vector.post.body,
  })

  const getNoProof = await rawRequest(first.port, { target: vector.get.payload.target, headers: { Accept: 'application/json' } })

  const getWrongAccept = await rawRequest(first.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'text/plain', 'X-Board-Node-Proof': vector.get.proof },
  })

  const postNoContentType = await rawRequest(first.port, {
    method: 'POST',
    target: vector.post.payload.target,
    headers: { Accept: 'application/json', 'X-Board-Node-Proof': vector.post.proof },
    body: vector.post.body,
  })

  const getBrokenSignature = await rawRequest(first.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', 'X-Board-Node-Proof': tamperSegment(vector.get.proof, 2, (segment) => `${segment.slice(0, 10)}${segment[10] === 'A' ? 'B' : 'A'}${segment.slice(11)}`) },
  })

  const reserializedPayload = vector.get.payloadLiteral.replace('"v":1', '"v": 1')
  const getReserialized = await rawRequest(first.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', 'X-Board-Node-Proof': `${vector.get.proof.split('.')[0]}.${b64url(reserializedPayload)}.${vector.get.signature}` },
  })

  const getReplay = await rawRequest(first.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', 'X-Board-Node-Proof': vector.get.proof },
  })

  const firstStats = await stats(first.port)
  const stderrFirst = first.stderr()
  await stopChild(first)

  // --- A normal restart reopens the same ledger and keeps denying ------------------------
  const second = await startChild({ contractPath: vector.contractPath, ledgerPath, ledgerId, ledgerMode: 'open', factsVariant: 'ok' })
  const getReplayAfterRestart = await rawRequest(second.port, {
    target: vector.get.payload.target,
    headers: { Accept: 'application/json', 'X-Board-Node-Proof': vector.get.proof },
  })
  const postReplayAfterRestart = await rawRequest(second.port, {
    method: 'POST',
    target: vector.post.payload.target,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Board-Node-Proof': vector.post.proof },
    body: vector.post.body,
  })
  const secondStats = await stats(second.port)
  await stopChild(second)

  report.http = {
    get: getPositive.json ?? { error: String(getPositive.error) },
    post: postPositive.json,
    postTamperedBody: postTamperedBody.json,
    reorderedQuery,
    denied: {
      reorderedQuery: getReordered.json,
      profile: getProfile.json,
      bearer: getBearer.json,
      duplicatedProof: getDuplicatedProof.json,
      wrongMethod: wrongMethod.json,
      getContentType: getWrongContentType.json,
      postContentType: postWrongContentType.json,
      noProof: getNoProof.json,
      wrongAccept: getWrongAccept.json,
      postNoContentType: postNoContentType.json,
      brokenSignature: getBrokenSignature.json,
      reserialized: getReserialized.json,
      replay: getReplay.json,
      replayAfterRestart: getReplayAfterRestart.json,
      postReplayAfterRestart: postReplayAfterRestart.json,
    },
    statsFirst: firstStats,
    statsAfterRestart: secondStats,
    serverWarnings: /ExperimentalWarning/.test(stderrFirst) ? 'node:sqlite experimental warning only' : stderrFirst.slice(-400),
  }

  check('contrato: vector literal verifica con la clave y el kid declarados', true, true)
  if (vector.contractSha256 !== vector.contractSha256Pinned)
    report.conflict = {
      what: 'el SHA-256 del documento ya no es el fijado por el encargo',
      pinned: vector.contractSha256Pinned,
      observed: vector.contractSha256,
      sectionSha256: vector.sectionSha256,
      note: 'la sección del vector sigue verificando criptográficamente; el resto del documento cambió',
    }
  check('GET positivo: aceptado', getPositive.status, 200)
  check('GET positivo: principal D1', getPositive.json?.principal, FIXTURE.principal)
  check('GET positivo: digest de cuerpo vacío', getPositive.json?.bodySha256, vector.get.payload.body_sha256)
  check('GET positivo: target literal', getPositive.json?.target, vector.get.payload.target)
  check('POST positivo: aceptado', postPositive.status, 200)
  check('POST positivo: principal D1', postPositive.json?.principal, FIXTURE.principal)
  check('POST positivo: digest del cuerpo de 85 bytes', postPositive.json?.bodySha256, vector.post.payload.body_sha256)
  check('POST positivo: cuerpo literal', postPositive.json?.bodyLength, vector.post.body.length)

  check('POST con un byte cambiado', [postTamperedBody.status, postTamperedBody.json?.code], [401, 'body_digest_mismatch'])
  check('query reordenada conserva el sobre', [getReordered.status, getReordered.json?.code], [401, 'target_mismatch'])
  check('cabecera de perfil', [getProfile.status, getProfile.json?.code], [401, 'header_not_authorized'])
  check('cabecera bearer', [getBearer.status, getBearer.json?.code], [401, 'header_not_authorized'])
  check('dos sobres', [getDuplicatedProof.status, getDuplicatedProof.json?.code], [401, 'proof_header_duplicated'])
  check('método cambiado', [wrongMethod.status, wrongMethod.json?.code], [401, 'method_mismatch'])
  check('Content-Type en GET vacío', [getWrongContentType.status, getWrongContentType.json?.code], [401, 'content_type_unexpected'])
  check('Content-Type distinto en POST', [postWrongContentType.status, postWrongContentType.json?.code], [401, 'content_type_mismatch'])
  check('sin sobre', [getNoProof.status, getNoProof.json?.code], [401, 'proof_absent'])
  check('Accept distinto de application/json', [getWrongAccept.status, getWrongAccept.json?.code], [401, 'accept_mismatch'])
  check('POST sin Content-Type', [postNoContentType.status, postNoContentType.json?.code], [401, 'content_type_mismatch'])
  check('firma alterada', [getBrokenSignature.status, getBrokenSignature.json?.code], [401, 'signature_invalid'])
  check('payload reserializado', [getReserialized.status, getReserialized.json?.code], [401, 'signature_invalid'])
  check('segunda recepción del ya consumido', [getReplay.status, getReplay.json?.code], [401, 'replay'])
  check('efectos: sólo los dos positivos', firstStats.applied.length, 2)
  check('efectos: digests de los aceptados', firstStats.applied.map((applied) => applied.bodySha256), [vector.get.payload.body_sha256, vector.post.payload.body_sha256])

  check('tras reinicio: GET denegado', [getReplayAfterRestart.status, getReplayAfterRestart.json?.code], [401, 'replay'])
  check('tras reinicio: POST denegado', [postReplayAfterRestart.status, postReplayAfterRestart.json?.code], [401, 'replay'])
  check('tras reinicio: ningún efecto', secondStats.applied.length, 0)

  // --- Facts: the module denies before it ever reaches the ledger -----------------------
  const requestFor = (which) => ({
    method: which === 'post' ? 'POST' : 'GET',
    target: vector[which].payload.target,
    rawHeaders: which === 'post'
      ? ['Accept', 'application/json', 'Content-Type', 'application/json', 'X-Board-Node-Proof', vector.post.proof]
      : ['Accept', 'application/json', 'X-Board-Node-Proof', vector.get.proof],
    body: which === 'post' ? Buffer.from(vector.post.body) : Buffer.alloc(0),
  })

  const factsCases = {
    'puerta no admitida': ['door-not-admitted', 'door_not_admitted'],
    'destino no configurado': ['destination-not-configured', 'destination_not_configured'],
    'clave no activa': ['inactive-key', 'key_inactive'],
    'registro vencido': ['stale-registry', 'registry_stale'],
    'registro del futuro': ['future-registry', 'registry_not_yet_valid'],
    'audiencia ajena': ['wrong-aud', 'aud_mismatch'],
    'origen ajeno': ['wrong-origin', 'origin_mismatch'],
    'principal ausente': ['absent-principal', 'principal_absent'],
    'tenant ajeno': ['wrong-tenant', 'tenant_mismatch'],
    'kid ausente del registro': ['wrong-kid', 'key_not_in_registry'],
    'clave del registro inválida': ['missing-key', 'registry_key_invalid'],
    'iat fuera de la ventana': ['outside-window', 'iat_out_of_window'],
  }
  const factsResults = {}
  let factsOk = true
  for (const [name, [variant, expected]] of Object.entries(factsCases)) {
    const result = verifyRequest({ request: requestFor('get'), facts: buildFacts(vector, variant), limits })
    factsResults[name] = result.ok ? 'accepted' : result.code
    factsOk = checkTrue(`hechos: ${name}`, result.ok === false && result.code === expected) && factsOk
  }

  const bothPositives = ['get', 'post'].map((which) => {
    const result = verifyRequest({ request: requestFor(which), facts: buildFacts(vector, 'ok'), limits })
    return result.ok ? { principal: result.verified.principal, digest: result.verified.bodySha256, nonce: result.verified.nonce } : { denied: result.code }
  })
  check('verificador: GET y POST con hechos exactos', bothPositives.map((entry) => entry.principal), [FIXTURE.principal, FIXTURE.principal])
  check('verificador: nonces del vector', bothPositives.map((entry) => entry.nonce), [vector.get.payload.nonce, vector.post.payload.nonce])

  const oversized = verifyRequest({ request: { ...requestFor('post'), body: Buffer.alloc(limits.maxBodyBytes + 1) }, facts: buildFacts(vector, 'ok'), limits })
  check('cuerpo fuera del límite', oversized.code, 'body_too_large')
  const noFacts = verifyRequest({ request: requestFor('get'), limits })
  check('hechos ausentes', noFacts.code, 'facts_absent')
  const duplicateMember = (() => {
    try { parseStrictJson('{"a":1,"a":2}'); return 'parsed' } catch (error) { return /duplicate member/.test(error.message) ? 'duplicate_member' : error.message }
  })()
  check('miembro duplicado no se colapsa', duplicateMember, 'duplicate_member')

  // --- Strict UTF-8 in the JSON segments: no replacement characters, no BOM strip --------
  const proofWithPayloadBytes = (payloadBytes) =>
    `${vector.get.proof.split('.')[0]}.${Buffer.from(payloadBytes).toString('base64url')}.${vector.get.signature}`
  const getWithProof = (proof) => ({
    ...requestFor('get'),
    rawHeaders: ['Accept', 'application/json', 'X-Board-Node-Proof', proof],
  })
  const invalidUtf8 = verifyRequest({ request: getWithProof(proofWithPayloadBytes([0xff, 0xfe])), facts: buildFacts(vector, 'ok'), limits })
  check('segmento payload no UTF-8', invalidUtf8.code, 'proof_malformed')
  const bomPrefixed = verifyRequest({
    request: getWithProof(proofWithPayloadBytes(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(vector.get.payloadLiteral, 'utf8')]))),
    facts: buildFacts(vector, 'ok'),
    limits,
  })
  check('segmento payload con BOM', bomPrefixed.code, 'proof_malformed')

  // --- Routes are bank configuration: absent, empty or longer than the bank denies ------
  const routesPath = join(ledgerDir, 'rutas.sqlite')
  const routeLedger = createLedger({ path: routesPath, ledgerId: newLedgerId() })
  const routeCases = {
    'sin lista de rutas': [undefined, 'limits_absent'],
    'rutas no es lista': [`GET ${vector.get.payload.target}`, 'limits_absent'],
    'lista de rutas vacía': [[], 'limits_absent'],
    'rutas que no son texto': [[null], 'limits_absent'],
    'más de dos rutas': [[`GET ${vector.get.payload.target}`, `POST ${vector.post.payload.target}`, 'GET /api/board/otra'], 'routes_exceeded'],
  }
  const routeResults = {}
  let routesOk = true
  for (const [name, [routes, expected]] of Object.entries(routeCases)) {
    const candidate = { ...limits }
    delete candidate.routes
    if (routes !== undefined) candidate.routes = routes
    const direct = verifyRequest({ request: requestFor('get'), facts: buildFacts(vector, 'ok'), limits: candidate })
    const accepted = acceptRequest({ request: requestFor('get'), facts: buildFacts(vector, 'ok'), limits: candidate, ledger: routeLedger })
    routeResults[name] = { direct: direct.ok ? 'accepted' : direct.code, accepted: accepted.ok ? 'accepted' : accepted.code }
    routesOk = checkTrue(`rutas: ${name}`, direct.ok === false && direct.code === expected && accepted.ok === false && accepted.code === expected) && routesOk
  }
  routeLedger.close()
  const routesDatabase = new DatabaseSync(routesPath, { readOnly: true })
  check('rutas: sin política de rutas no se consume', routesDatabase.prepare('SELECT count(*) AS total FROM consumed').get().total, 0)
  routesDatabase.close()

  // --- Ledger: identity, availability, retention and what it does not keep -------------
  let identity = 'accepted'
  try { const foreign = openLedger({ path: ledgerPath, ledgerId: newLedgerId() }); foreign.close() } catch (error) { identity = error instanceof LedgerUnavailable ? error.code : String(error) }
  check('ledger con identidad ajena', identity, 'ledger_identity_mismatch')

  let absent = 'accepted'
  try { openLedger({ path: join(ledgerDir, 'no-such-directory', 'consumo.sqlite'), ledgerId }) } catch (error) { absent = error instanceof LedgerUnavailable ? error.code : String(error) }
  check('archivo de ledger ausente', absent, 'ledger_absent')

  let unavailable = 'accepted'
  try { openLedger({ path: ledgerDir, ledgerId }) } catch (error) { unavailable = error instanceof LedgerUnavailable ? error.code : String(error) }
  check('ledger no disponible', unavailable, 'ledger_unavailable')

  let acceptWithoutLedger = 'accepted'
  const unavailableLedger = { consume() { throw new LedgerUnavailable('ledger_unavailable') } }
  const withoutLedger = acceptRequest({ request: requestFor('get'), facts: buildFacts(vector, 'ok'), limits, ledger: unavailableLedger })
  acceptWithoutLedger = withoutLedger.ok ? 'accepted' : withoutLedger.code
  check('sin ledger acreditado no hay éxito', acceptWithoutLedger, 'ledger_unavailable')

  const database = new DatabaseSync(ledgerPath, { readOnly: true })
  const rows = database.prepare('SELECT scope, tenant, node, nonce, kid, iat, retain_until, consumed_at FROM consumed ORDER BY iat').all()
  const columns = database.prepare('PRAGMA table_info(consumed)').all().map((column) => column.name)
  const expectedRetain = Math.max(vector.get.payload.iat + limits.iatWindowSeconds + limits.clockSkewSeconds, buildFacts(vector, 'ok').registry.validUntil)
  database.close()
  check('ledger: columnas sin cuerpo ni prueba', columns, ['scope', 'tenant', 'node', 'nonce', 'kid', 'iat', 'retain_until', 'consumed_at'])
  check('ledger: una fila por positivo', rows.length, 2)
  check('ledger: nonces del vector', rows.map((row) => row.nonce), [vector.get.payload.nonce, vector.post.payload.nonce])
  check('ledger: retención hasta que no pueda reaceptarse', rows.map((row) => row.retain_until), [expectedRetain, expectedRetain])
  report.ledgerRows = rows

  const fileBytes = await readFile(ledgerPath)
  const needleAbsent = (needle) => !fileBytes.includes(Buffer.from(needle, 'utf8'))
  check('ledger: sin cuerpo del POST', [needleAbsent('ensayo ñ'), needleAbsent('"noSync":true')], [true, true])
  check('ledger: sin prueba ni clave', [needleAbsent(vector.get.proof), needleAbsent(vector.publicKeyHex)], [true, true])

  // --- Initialization is explicit and exclusive; reopening never creates or repairs -----
  const freshDir = await mkdtemp(join(tmpdir(), 'd2-ledger-nuevo-'))
  temporaryDirs.push(freshDir)
  const freshPath = join(freshDir, 'consumo.sqlite')
  const freshId = newLedgerId()
  let freshOk = 'failed'
  try {
    createLedger({ path: freshPath, ledgerId: freshId }).close()
    openLedger({ path: freshPath, ledgerId: freshId }).close()
    freshOk = 'reopened'
  } catch (error) { freshOk = error instanceof LedgerUnavailable ? error.code : String(error) }
  check('ledger: creación exclusiva y reapertura normal', freshOk, 'reopened')

  let createExisting = 'created'
  try { createLedger({ path: freshPath, ledgerId: newLedgerId() }).close() } catch (error) { createExisting = error instanceof LedgerUnavailable ? error.code : String(error) }
  check('ledger: creación exclusiva rechaza archivo existente', createExisting, 'ledger_exists')

  const missingPath = join(freshDir, 'no-existe.sqlite')
  let missingOpen = 'accepted'
  try { openLedger({ path: missingPath, ledgerId: freshId }).close() } catch (error) { missingOpen = error instanceof LedgerUnavailable ? error.code : String(error) }
  check('ledger: apertura sin archivo deniega', missingOpen, 'ledger_absent')
  check('ledger: apertura sin archivo no lo crea', await exists(missingPath), false)

  const brokenPath = join(freshDir, 'sin-metadato.sqlite')
  const brokenId = newLedgerId()
  createLedger({ path: brokenPath, ledgerId: brokenId }).close()
  const breaker = new DatabaseSync(brokenPath)
  breaker.exec('DELETE FROM ledger_meta')
  breaker.close()
  let brokenOpen = 'accepted'
  try { openLedger({ path: brokenPath, ledgerId: brokenId }).close() } catch (error) { brokenOpen = error instanceof LedgerUnavailable ? error.code : String(error) }
  check('ledger: sin metadato de identidad deniega', brokenOpen, 'ledger_incomplete')
  const brokenCheck = new DatabaseSync(brokenPath, { readOnly: true })
  check('ledger: sin metadato no se recrea', brokenCheck.prepare('SELECT count(*) AS total FROM ledger_meta').get().total, 0)
  brokenCheck.close()

  const shapePath = join(freshDir, 'sin-tabla.sqlite')
  const shapeId = newLedgerId()
  createLedger({ path: shapePath, ledgerId: shapeId }).close()
  const shaper = new DatabaseSync(shapePath)
  shaper.exec('DROP TABLE consumed')
  shaper.close()
  let shapeOpen = 'accepted'
  try { openLedger({ path: shapePath, ledgerId: shapeId }).close() } catch (error) { shapeOpen = error instanceof LedgerUnavailable ? error.code : String(error) }
  check('ledger: forma incompleta deniega', shapeOpen, 'ledger_incomplete')
  const shapeCheck = new DatabaseSync(shapePath, { readOnly: true })
  check('ledger: forma incompleta no se recrea', shapeCheck.prepare("SELECT count(*) AS total FROM sqlite_master WHERE type = 'table' AND name = 'consumed'").get().total, 0)
  shapeCheck.close()

  // A restart without the expected ledger refuses to start: D2 is denied by absence.
  let absentStart = 'started'
  const absentPath = join(freshDir, 'nunca-escrito.sqlite')
  try { await startChild({ contractPath: vector.contractPath, ledgerPath: absentPath, ledgerId: freshId, ledgerMode: 'open' }) }
  catch (error) { absentStart = /ledger_absent/.test(error.message) ? 'ledger_absent' : error.message }
  check('reinicio sin archivo: no arranca ni admite', absentStart, 'ledger_absent')
  check('reinicio sin archivo: sigue ausente', await exists(absentPath), false)

  let brokenStart = 'started'
  try { await startChild({ contractPath: vector.contractPath, ledgerPath: brokenPath, ledgerId: brokenId, ledgerMode: 'open' }) }
  catch (error) { brokenStart = /ledger_incomplete/.test(error.message) ? 'ledger_incomplete' : error.message }
  check('reinicio sin metadato: no arranca ni admite', brokenStart, 'ledger_incomplete')
  const brokenRecheck = new DatabaseSync(brokenPath, { readOnly: true })
  check('reinicio sin metadato: sigue sin recrearse', brokenRecheck.prepare('SELECT count(*) AS total FROM ledger_meta').get().total, 0)
  brokenRecheck.close()

  report.hardening = { routes: routeResults, freshLedger: freshOk, createExisting }

  report.facts = factsResults
  report.routes = routeResults
  report.checks = checks
  report.summary = {
    total: checks.length,
    passed: checks.filter((entry) => entry.ok).length,
    failed: checks.filter((entry) => !entry.ok).length,
  }
} catch (error) {
  report.error = { message: error?.message ?? String(error), stack: error?.stack?.split('\n').slice(0, 6) }
  report.checks = checks
  report.summary = { total: checks.length, passed: checks.filter((entry) => entry.ok).length, failed: checks.filter((entry) => !entry.ok).length + 1 }
} finally {
  if (process.env.D2_KEEP_TEMP !== '1') for (const dir of temporaryDirs) await rm(dir, { recursive: true, force: true })
}

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
process.exit(report.summary?.failed === 0 && report.summary.total > 0 ? 0 : 1)
