// Reads the single D2 vector from its only source of truth (#6280). It does not rebuild
// the payload, re-sign anything or keep a copy: every literal below is the document's.
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseStrictJson } from '../../src/d2/verify.mjs'

export const CONTRACT_PATH = '/mnt/datos/threads/723-identidad-unificada/contrato-caverna-board-5252.md'
export const CONTRACT_SHA256 = '9836f7e31d384f7a1f3c80fcc803289f2340fcb485c3148ad559a93cffcaa842'
export const PROOF_HEADER_SENT = 'X-Board-Node-Proof'

const citable = (value) => (typeof value === 'string' && value.length > 0)
const b64url = (bytes) => Buffer.from(bytes, 'utf8').toString('base64url')

export function readVector(contractPath = CONTRACT_PATH) {
  const text = readFileSync(contractPath, 'utf8')
  const sha256 = createHash('sha256').update(text).digest('hex')
  const start = text.indexOf('### Único vector D2')
  const end = text.indexOf('**Qué debe probar el mismo vector.**')
  if (start < 0 || end <= start) throw new Error('the D2 vector section is not in the contract')
  const section = text.slice(start, end)
  const sectionSha256 = createHash('sha256').update(section).digest('hex')
  const blocks = [...section.matchAll(/```(?:json|text)\n([\s\S]*?)```/g)].map((match) => match[1].replace(/\n$/, ''))
  if (blocks.length !== 4) throw new Error(`the D2 section has ${blocks.length} literals, not 4`)
  const [headerLiteral, getLiteral, postBodyLiteral, postLiteral] = blocks
  const [getPayloadLiteral, getSignature] = getLiteral.split('\n')
  const [postPayloadLiteral, postSignature] = postLiteral.split('\n')
  if (!citable(getPayloadLiteral) || !citable(postPayloadLiteral) || !citable(getSignature) || !citable(postSignature))
    throw new Error('the D2 literals are not payload and signature pairs')
  const publicKeyHex = /hex `([0-9a-f]{64})`/.exec(section)?.[1]
  if (!publicKeyHex) throw new Error('the D2 section does not name the fixture public key')

  const assemble = (payloadLiteral, signature) => `${b64url(headerLiteral)}.${b64url(payloadLiteral)}.${signature}`
  const getPayload = parseStrictJson(getPayloadLiteral)
  const postPayload = parseStrictJson(postPayloadLiteral)
  const postBody = Buffer.from(postBodyLiteral, 'utf8')

  const vector = {
    contractPath,
    contractSha256: sha256,
    contractSha256Pinned: CONTRACT_SHA256,
    sectionSha256,
    headerLiteral,
    publicKeyHex,
    get: {
      proof: assemble(getPayloadLiteral, getSignature),
      payload: getPayload,
      payloadLiteral: getPayloadLiteral,
      signature: getSignature,
      body: Buffer.alloc(0),
    },
    post: {
      proof: assemble(postPayloadLiteral, postSignature),
      payload: postPayload,
      payloadLiteral: postPayloadLiteral,
      signature: postSignature,
      body: postBody,
    },
  }
  verifyVectorLiterals(vector)
  return vector
}

/**
 * The vector is the evidence, not the surrounding document: verify the literals themselves
 * against the declared fixture key, kid, digests and body length. A drifted document whose
 * vector no longer verifies is refused here, before any module sees it.
 */
export function verifyVectorLiterals(vector) {
  const publicKey = Buffer.from(vector.publicKeyHex, 'hex')
  const kid = createHash('sha256').update(publicKey).digest('hex')
  const header = parseStrictJson(vector.headerLiteral)
  if (header.alg !== 'EdDSA' || header.kid !== kid) throw new Error('the vector header does not match its fixture key')
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey.toString('base64url') }, format: 'jwk' })
  for (const [name, entry] of [['GET', vector.get], ['POST', vector.post]]) {
    const digest = createHash('sha256').update(entry.body).digest('hex')
    if (entry.payload.body_sha256 !== digest) throw new Error(`${name}: the payload digest is not the literal body digest`)
    const signed = Buffer.from(`${b64url(vector.headerLiteral)}.${b64url(entry.payloadLiteral)}`, 'ascii')
    if (!verifySignature(null, signed, key, Buffer.from(entry.signature, 'base64url')))
      throw new Error(`${name}: the literal signature does not verify with the fixture key`)
  }
  if (vector.get.body.length !== 0) throw new Error('GET carries zero bytes')
  if (vector.post.body.length !== 85) throw new Error(`POST carries ${vector.post.body.length} bytes, not 85`)
  return { kid, sectionSha256: vector.sectionSha256 }
}
