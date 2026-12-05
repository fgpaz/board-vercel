// D2 bank server (#6280). A real Node HTTP server whose only admission path is the D2
// module under test. The ledger is a throwaway SQLite file; the facts (door, destination,
// registry, clock) are synthetic and announced. Nothing here touches the product server,
// the network, a real key or a real Access token.
//
// `ledgerMode` is explicit because the bank is the only place allowed to initialize a
// ledger: `create` is the exclusive first boot, `open` is the normal restart that must not
// recreate anything. If the ledger is missing, foreign or incomplete, the bank refuses to
// start and D2 denies by absence.
import { createServer } from 'node:http'
import { readVector } from '../test/d2/fixture.mjs'
import { buildFacts, limitsFor } from '../test/d2/facts.mjs'
import { acceptRequest } from '../src/d2/accept.mjs'
import { LedgerUnavailable, createLedger, openLedger } from '../src/d2/ledger.mjs'
import { collectRequest } from '../src/d2/verify.mjs'

const config = JSON.parse(process.argv[2])
const vector = readVector(config.contractPath)

let ledger
try {
  ledger = config.ledgerMode === 'create'
    ? createLedger({ path: config.ledgerPath, ledgerId: config.ledgerId })
    : openLedger({ path: config.ledgerPath, ledgerId: config.ledgerId })
} catch (error) {
  const code = error instanceof LedgerUnavailable ? error.code : 'ledger_unavailable'
  process.stdout.write(`${JSON.stringify({ ready: false, error: code })}\n`)
  process.exit(1)
}

const limits = limitsFor(vector)
const facts = buildFacts(vector, config.factsVariant ?? 'ok')

const stats = { applied: [], denied: {}, requests: 0 }

const server = createServer(async (incoming, outgoing) => {
  const send = (status, payload) => {
    outgoing.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    outgoing.end(`${JSON.stringify(payload)}\n`)
  }
  if (incoming.method === 'GET' && incoming.url === '/__stats') {
    return send(200, { stats, ledgerPath: config.ledgerPath })
  }
  stats.requests += 1
  const collected = await collectRequest(incoming, { maxBodyBytes: limits.maxBodyBytes })
  if (!collected.ok) {
    stats.denied[collected.code] = (stats.denied[collected.code] ?? 0) + 1
    return send(413, { ok: false, code: collected.code })
  }
  const result = acceptRequest({ request: collected.request, facts, limits, ledger })
  if (!result.ok) {
    stats.denied[result.code] = (stats.denied[result.code] ?? 0) + 1
    return send(401, { ok: false, code: result.code })
  }
  const verified = result.verified
  // The effect happens only after an accepted, consumed proof, and uploads no body to the ledger.
  stats.applied.push({ target: verified.target, method: verified.method, bodySha256: verified.bodySha256, bodyLength: verified.body.length })
  return send(200, {
    ok: true,
    principal: verified.principal,
    tenant: verified.tenant,
    node: verified.node,
    nonce: verified.nonce,
    method: verified.method,
    target: verified.target,
    bodySha256: verified.bodySha256,
    bodyLength: verified.body.length,
  })
})

server.listen({ host: '127.0.0.1', port: config.port ?? 0 }, () => {
  process.stdout.write(`${JSON.stringify({ ready: true, port: server.address().port })}\n`)
})

const stop = () => {
  server.close()
  ledger.close()
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
