// Synthetic facts for the D2 bank (#6280). The clock, the registry and the D1 principal
// are declared here and only here; no service path imports this file, and nothing here is
// installed at runtime. The tuple and key come from the vector, not from an invented one.
import { createHash } from 'node:crypto'
import { FIXTURE } from './fixture-constants.mjs'

export { FIXTURE }

export const limitsFor = (vector) => ({
  iatWindowSeconds: FIXTURE.iatWindowSeconds,
  clockSkewSeconds: FIXTURE.clockSkewSeconds,
  maxBodyBytes: FIXTURE.maxBodyBytes,
  routes: [`GET ${vector.get.payload.target}`, `POST ${vector.post.payload.target}`],
})

export function buildFacts(vector, variant = 'ok') {
  const base = FIXTURE.iat
  const now = base + FIXTURE.iatOffsetSeconds
  const registry = {
    tenant: vector.get.payload.tenant,
    node: vector.get.payload.node,
    kid: createHash('sha256').update(Buffer.from(vector.publicKeyHex, 'hex')).digest('hex'),
    publicKey: Buffer.from(vector.publicKeyHex, 'hex'),
    active: true,
    observedAt: base - 60,
    validUntil: base + 86400,
    principal: FIXTURE.principal,
  }
  const facts = {
    access: { admitted: true },
    destination: { origin: vector.get.payload.origin, aud: vector.get.payload.aud },
    registry,
    now,
    scope: FIXTURE.scope,
  }
  switch (variant) {
    case 'ok': break
    case 'door-not-admitted': facts.access = { admitted: false }; break
    case 'destination-not-configured': facts.destination = { origin: '', aud: vector.get.payload.aud }; break
    case 'inactive-key': registry.active = false; break
    case 'stale-registry': registry.validUntil = now - 1; break
    case 'future-registry': registry.observedAt = now + 60; break
    case 'wrong-aud': facts.destination = { origin: vector.get.payload.origin, aud: 'otra-audiencia' }; break
    case 'wrong-origin': facts.destination = { origin: 'https://otro-destino.invalid', aud: vector.get.payload.aud }; break
    case 'absent-principal': registry.principal = ''; break
    case 'wrong-tenant': registry.tenant = 'd2-otro-tenant'; break
    case 'wrong-kid': registry.kid = 'f'.repeat(64); break
    case 'missing-key': registry.publicKey = Buffer.alloc(0); break
    case 'outside-window': facts.now = base + FIXTURE.iatWindowSeconds + FIXTURE.clockSkewSeconds + 70; break
    default: throw new Error(`unknown facts variant ${variant}`)
  }
  return facts
}
