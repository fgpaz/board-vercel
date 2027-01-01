// The notices v1 canary, mounted (#14538, front #14661). It joins the pieces already built and
// measured — the two-operation boundary, the durable canary port over Board's own store, the
// Caverna bearer verifier and the custody readers — and changes none of them.
//
// What this file owns: the exact configuration (off by default, complete or the process refuses
// to start), the two literal POST paths, the one `Authorization` occurrence, the exact
// `sub`/`device` match before the project photo is consulted, and the timing of the single read.
//
// What it does not own: the message the canary delivers (sealed into the adapter at server
// construction, so no request chooses it), who may serve it (a fixed verified principal), and
// delivery state (Board's own store). There is no grant, no Access fallback, no role check, no
// channel scan and no read by ID for a caller: the narrow reader takes only a signal.
import { Readable } from 'node:stream'
import { createCavernaBearerVerifier } from '../caverna-token.mjs'
import { createNoticesV1, NoticesV1Unavailable } from './adapter.mjs'
import { createCanaryNoticePort } from './canary-port.mjs'
import { createDeliveryStore, noticesV1StorePath } from './delivery-store.mjs'
import {
  NOTICES_V1_CONFIRM_PATH,
  NOTICES_V1_PULL_PATH,
  noticesV1Descriptor,
  noticesV1OpenApi,
} from './descriptor.mjs'

/** The two literal paths this mount answers, mounted: nothing else is added to the server. */
export const CANARY_NOTICE_PATHS = Object.freeze([NOTICES_V1_PULL_PATH, NOTICES_V1_CONFIRM_PATH])

/** The bound on the port's one read of Board's message: past it, the boundary answers 503. */
const READ_TIMEOUT_MS = 5_000

/** Headers this hop already owns: a streamed body's length and the connection's own. */
const HOP_BY_HOP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'expect', 'keep-alive'])

const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '' && value.trim() === value && !value.includes('\0')

function required(env, name) {
  const value = env[name]
  if (!nonEmpty(value)) throw new TypeError(`${name} is required and must be a trimmed non-empty string when BOARD_NOTICES_V1 is on`)
  return value
}

/**
 * The canary's configuration from the environment: `null` when it is off (the default), or the
 * complete fixed composition. An unknown mode, a missing or malformed piece refuses to start:
 * there is no half-configured mount and no fallback.
 *
 * `selector` is the immutable Board selector handed to the fixed reader; the rest is this transport's
 * identity. No value here is ever read from a request.
 */
export function canaryNoticesV1Config(env = process.env) {
  const mode = (env.BOARD_NOTICES_V1 ?? 'off').trim().toLowerCase()
  if (mode === 'off') return null
  if (mode !== 'on') throw new TypeError('BOARD_NOTICES_V1 is off or on')
  const rawId = required(env, 'BOARD_NOTICES_V1_MESSAGE_ID')
  if (!/^[1-9]\d*$/.test(rawId)) throw new TypeError('BOARD_NOTICES_V1_MESSAGE_ID must be a positive decimal integer')
  const messageId = Number(rawId)
  if (!Number.isSafeInteger(messageId)) throw new TypeError('BOARD_NOTICES_V1_MESSAGE_ID must be a positive decimal integer')
  return Object.freeze({
    selector: Object.freeze({
      messageId,
      channel: required(env, 'BOARD_NOTICES_V1_CHANNEL'),
      destination: required(env, 'BOARD_NOTICES_V1_DESTINATION'),
    }),
    principal: required(env, 'BOARD_NOTICES_V1_PRINCIPAL'),
    caverna: Object.freeze({
      issuer: required(env, 'BOARD_NOTICES_V1_CAVERNA_ISSUER'),
      jwksUri: required(env, 'BOARD_NOTICES_V1_CAVERNA_JWKS_URI'),
      audience: required(env, 'BOARD_NOTICES_V1_CAVERNA_AUDIENCE'),
      tenant: required(env, 'BOARD_NOTICES_V1_CAVERNA_TENANT'),
      clientId: required(env, 'BOARD_NOTICES_V1_CAVERNA_CLIENT_ID'),
      sub: required(env, 'BOARD_NOTICES_V1_CAVERNA_SUB'),
      device: required(env, 'BOARD_NOTICES_V1_CAVERNA_DEVICE'),
    }),
  })
}

/**
 * Builds the mount over the pieces it doesn't own.
 *
 * `custody` is the read-only face of the membership photo (`resolveCavernaSubject` and nothing
 * that writes); `readCanary(signal)` is Board's narrow canary read, composed at startup and
 * taking only a signal. Neither is a general capability: no request names a message, a channel,
 * a destination or a principal.
 *
 * `handle(incoming)` answers a Node request for the two literal paths and never returns null. At
 * most one `Authorization` header reaches the verifier: a repeated one is dropped, so a request
 * can't stack identities.
 */
export function createCanaryNoticesV1({ config, dataDir, origin, custody, readCanary, fetch: fetchImpl, now = () => Date.now() }) {
  if (!config) throw new TypeError('config is required: the mount exists only when the canary is on')
  if (typeof custody?.resolveCavernaSubject !== 'function')
    throw new TypeError('custody is required: the canary authenticates against the current project photo (BOARD_MEMBERSHIP_PHOTO=on)')
  if (typeof readCanary !== 'function') throw new TypeError('readCanary is required: Board’s narrow canary read')
  if (typeof origin !== 'string' || !origin) throw new TypeError('origin is required')

  const { selector, principal, caverna } = config
  const verifier = createCavernaBearerVerifier({
    issuer: caverna.issuer,
    jwksUri: caverna.jwksUri,
    audience: caverna.audience,
    tenant: caverna.tenant,
    clientId: caverna.clientId,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  })
  const port = createCanaryNoticePort({
    messageId: selector.messageId,
    channel: selector.channel,
    destination: selector.destination,
    principal,
    store: createDeliveryStore(noticesV1StorePath(dataDir)),
    readMessage: async (id) => {
      // The only read: that ID, timed, through the capability sealed in Board.
      if (!Number.isSafeInteger(id) || id !== selector.messageId) return null
      return readCanary(AbortSignal.timeout(READ_TIMEOUT_MS))
    },
    now,
  })

  // The verified identity must be exactly the configured Caverna sub on exactly the configured
  // device, and the project photo in custody must still bind that account: the lookup re-reads the
  // current photo, so a missing, expired or foreign one answers 503, never a principal.
  async function authenticate({ headers }) {
    const { identity } = await verifier.check(headers)
    if (!identity) return null
    if (identity.sub !== caverna.sub || identity.device !== caverna.device) return null
    let binding
    try {
      binding = custody.resolveCavernaSubject({ tenant: caverna.tenant, subject: identity.sub })
    } catch {
      throw new NoticesV1Unavailable('the project membership photo is not current')
    }
    if (binding === null || binding.subject !== identity.sub) return null
    return { principal }
  }

  const boundary = createNoticesV1({ authenticate, board: port })

  /** The Node request as a web one: every header once, and `Authorization` only when it came once. */
  function webRequest(incoming) {
    const headers = new Headers()
    let authorizations = 0
    let authorization = null
    for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
      const name = incoming.rawHeaders[i]
      const value = incoming.rawHeaders[i + 1]
      if (name.toLowerCase() === 'authorization') {
        authorizations += 1
        authorization = value
        continue
      }
      if (!HOP_BY_HOP.has(name.toLowerCase())) headers.append(name, value)
    }
    if (authorizations === 1) headers.set('authorization', authorization)
    const method = incoming.method ?? 'GET'
    const init = { method, headers }
    if (method !== 'GET' && method !== 'HEAD') {
      init.body = Readable.toWeb(incoming)
      init.duplex = 'half'
    }
    return new Request(new URL(incoming.url ?? NOTICES_V1_PULL_PATH, origin), init)
  }

  return Object.freeze({
    paths: CANARY_NOTICE_PATHS,
    async handle(incoming) {
      return boundary.handle(webRequest(incoming))
    },
    /** Discovery of exactly these two operations, and of nothing else this mount owns. */
    openapi() {
      return {
        paths: noticesV1OpenApi(),
        securitySchemes: noticesV1Descriptor().securitySchemes,
      }
    },
  })
}
