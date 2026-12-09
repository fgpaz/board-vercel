// The versioned descriptor of the notices v1 boundary (#14538, open front #14661). It is one
// source of truth for paths, shapes, limits and error codes: the adapter reads it and the bank
// measures the real HTTP against it. It is a view of the contract, never a permission barrier:
// Board checks the verified transport identity and its two-operation capability on the server.
//
// The agreed form lives in /mnt/datos/threads/14538-board-identidad-dia-uno/canal-avisos-v1.md:
// a pull issues a receipt/lease and a confirm settles what the consumer already accepted. There
// is no GET and no other mailbox; Board keeps its queue, its leasing and its order.

/** The transport descriptor's version. A breaking change to any shape or bound is a new version. */
export const NOTICES_V1_VERSION = '1'

/** The one mount every published path stays relative to; the boundary also answers at the origin. */
export const NOTICES_V1_MOUNT = '/api/board'

/** The two operations, relative to the mount. There is no third one, and none is a GET. */
export const NOTICES_V1_PULL = '/notices/v1/pull'
export const NOTICES_V1_CONFIRM = '/notices/v1/confirm'

/** The paths as published, mounted. */
export const NOTICES_V1_PULL_PATH = `${NOTICES_V1_MOUNT}${NOTICES_V1_PULL}`
export const NOTICES_V1_CONFIRM_PATH = `${NOTICES_V1_MOUNT}${NOTICES_V1_CONFIRM}`

/**
 * The bounds the boundary validates before it delivers anything. Sizes are UTF-8 bytes.
 * `page_bytes` is defensive only while the per-item and per-page bounds below hold: ten
 * maximal items serialize to ~96 KiB, under the 128 KiB page (arithmetic in the contract).
 */
export const NOTICES_V1_LIMITS = Object.freeze({
  wait_ms: Object.freeze({ min: 0, max: 25000 }),
  limit: Object.freeze({ min: 1, max: 10 }),
  content_bytes: 8192,
  delivery_id_bytes: 128,
  destination_bytes: 256,
  receipt_bytes: 1024,
  page_bytes: 131072,
  request_bytes: 4096,
  deliver_within_ms: Object.freeze({ min: 0 }),
})

/** The refusals this boundary answers itself; each is declared for the operations that use it. */
export const NOTICES_V1_ERRORS = Object.freeze({
  invalid_request: Object.freeze({ status: 400, message: 'the body is not the operation’s exact shape and bounds' }),
  unauthorized: Object.freeze({ status: 401, message: 'the injected authenticator verified no identity' }),
  not_authorized: Object.freeze({ status: 403, message: 'the verified identity has no capability for these notices' }),
  method_not_allowed: Object.freeze({ status: 405, message: 'both operations are POST' }),
  body_too_large: Object.freeze({ status: 413, message: `the body is at most ${NOTICES_V1_LIMITS.request_bytes} bytes` }),
  board_malformed: Object.freeze({ status: 502, message: 'the board port answered outside the contract; nothing was delivered' }),
  board_unavailable: Object.freeze({ status: 503, message: 'the board port could not answer' }),
  internal_error: Object.freeze({ status: 500, message: 'the boundary failed' }),
})

/**
 * The security scheme is a transport credential, not an actor selector: the verified identity
 * comes from the injected authenticator, and no header ever names who the caller is.
 */
export const NOTICES_V1_SECURITY = Object.freeze({
  name: 'boardTransportIdentity',
  scheme: Object.freeze({
    type: 'apiKey',
    in: 'header',
    name: 'authorization',
    description: 'The transport credential Board’s injected authenticator verifies. It names no actor: the verified principal comes from the authenticator, never from this or any other header.',
  }),
})

const integer = (min, max) => ({ type: 'integer', minimum: min, ...(max === undefined ? {} : { maximum: max }) })
const opaque = (maxBytes) => ({ type: 'string', minLength: 1, maxLength: maxBytes, description: `opaque; at most ${maxBytes} UTF-8 bytes` })

const pullRequest = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['wait_ms', 'limit'],
  properties: {
    wait_ms: { ...integer(NOTICES_V1_LIMITS.wait_ms.min, NOTICES_V1_LIMITS.wait_ms.max), description: 'bounded wait; 0 answers at once' },
    limit: { ...integer(NOTICES_V1_LIMITS.limit.min, NOTICES_V1_LIMITS.limit.max), description: 'most items this page may carry' },
  },
})

const pullItem = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['delivery_id', 'destination', 'content', 'receipt', 'deliver_within_ms'],
  properties: {
    delivery_id: { ...opaque(NOTICES_V1_LIMITS.delivery_id_bytes), description: 'opaque and stable for the same delivery' },
    destination: { ...opaque(NOTICES_V1_LIMITS.destination_bytes), description: 'the consumer’s own session reference, never a network address' },
    content: { type: 'string', maxLength: NOTICES_V1_LIMITS.content_bytes, description: 'opaque text; at most 8192 UTF-8 bytes' },
    receipt: { ...opaque(NOTICES_V1_LIMITS.receipt_bytes), description: 'a brief capability bound to the principal and this attempt; never logged' },
    deliver_within_ms: { ...integer(NOTICES_V1_LIMITS.deliver_within_ms.min), description: 'budget left for this attempt, counted by Board from when it received the pull' },
  },
})

const pullSuccess = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      maxItems: NOTICES_V1_LIMITS.limit.max,
      description: 'in delivery order; empty is success; a page over the byte cap carries fewer items, never a truncated one',
      items: pullItem,
    },
  },
})

const confirmRequest = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['delivery_id', 'receipt'],
  properties: {
    delivery_id: opaque(NOTICES_V1_LIMITS.delivery_id_bytes),
    receipt: opaque(NOTICES_V1_LIMITS.receipt_bytes),
  },
})

const confirmSuccess = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['delivery_id', 'status'],
  properties: {
    delivery_id: opaque(NOTICES_V1_LIMITS.delivery_id_bytes),
    status: {
      enum: ['confirmed', 'not_current'],
      description: 'confirmed is durable (repeating an already-confirmed receipt for the same ID and principal is confirmed); not_current proves no acceptance for that receipt; a transport error proves neither',
    },
  },
})

const OPERATIONS = Object.freeze([
  Object.freeze({
    operationId: 'pullNoticesV1',
    method: 'POST',
    path: NOTICES_V1_PULL_PATH,
    summary: 'Hand the verified principal the notices Board already assigned to it and to an authorized destination',
    request: pullRequest,
    success: Object.freeze({ status: 200, schema: pullSuccess }),
    errors: Object.freeze(['unauthorized', 'not_authorized', 'invalid_request', 'method_not_allowed', 'body_too_large', 'board_malformed', 'board_unavailable', 'internal_error']),
  }),
  Object.freeze({
    operationId: 'confirmNoticesV1',
    method: 'POST',
    path: NOTICES_V1_CONFIRM_PATH,
    summary: 'Settle one delivery with the receipt its attempt received; unknown results never count as success',
    request: confirmRequest,
    success: Object.freeze({ status: 200, schema: confirmSuccess }),
    errors: Object.freeze(['unauthorized', 'not_authorized', 'invalid_request', 'method_not_allowed', 'body_too_large', 'board_malformed', 'board_unavailable', 'internal_error']),
  }),
])

/**
 * The versioned descriptor: exactly two operations, their shapes and bounds, the security scheme
 * the transport presents, and which side owns what. The queue/admission port is pending and named
 * as such: the descriptor and the limits here are the boundary's, not Board's queue policy.
 */
export function noticesV1Descriptor() {
  return {
    version: NOTICES_V1_VERSION,
    mount: NOTICES_V1_MOUNT,
    operations: OPERATIONS.map((operation) => ({ ...operation, errors: [...operation.errors] })),
    security: [{ [NOTICES_V1_SECURITY.name]: [] }],
    securitySchemes: { [NOTICES_V1_SECURITY.name]: { ...NOTICES_V1_SECURITY.scheme } },
    limits: {
      wait_ms: { ...NOTICES_V1_LIMITS.wait_ms },
      limit: { ...NOTICES_V1_LIMITS.limit },
      content_bytes: NOTICES_V1_LIMITS.content_bytes,
      delivery_id_bytes: NOTICES_V1_LIMITS.delivery_id_bytes,
      destination_bytes: NOTICES_V1_LIMITS.destination_bytes,
      receipt_bytes: NOTICES_V1_LIMITS.receipt_bytes,
      page_bytes: NOTICES_V1_LIMITS.page_bytes,
      request_bytes: NOTICES_V1_LIMITS.request_bytes,
    },
    errors: Object.fromEntries(Object.entries(NOTICES_V1_ERRORS).map(([code, error]) => [code, { ...error }])),
    boundary: {
      owns: ['request shape and limits', 'the authenticated principal’s identity', 'the serialized page cap', 'no storage of content or receipts'],
      refuses: 'anything that is not the two operations, and any body that carries a selector of another actor or destination',
    },
    port: {
      status: 'pending',
      suppliedBy: 'Board',
      methods: ['pull', 'confirm'],
      owns: ['queue and admission', 'lease and receipt lifecycle', 'order and retries', 'which destinations the principal may serve', 'duplicate and expiry policy'],
      note: 'The bank mounts this boundary over a synthetic adapter; nothing here claims Board’s queue is implemented.',
    },
  }
}

/** The same operations as OpenAPI 3.1 path items, so discovery and the descriptor never disagree. */
export function noticesV1OpenApi() {
  const document = {}
  for (const operation of OPERATIONS) {
    const responses = {
      [operation.success.status]: {
        description: 'the operation’s declared success',
        content: { 'application/json': { schema: operation.success.schema } },
      },
    }
    for (const code of operation.errors) {
      const error = NOTICES_V1_ERRORS[code]
      responses[error.status] = {
        description: error.message,
        content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: ['error'], properties: { error: { type: 'object', additionalProperties: false, required: ['code', 'message'], properties: { code: { enum: [code] }, message: { type: 'string', description: 'Static description of this refusal.', const: error.message } } } } } } },
      }
    }
    document[operation.path] = {
      post: {
        operationId: operation.operationId,
        summary: operation.summary,
        security: [{ [NOTICES_V1_SECURITY.name]: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: operation.request } } },
        responses,
      },
    }
  }
  return document
}
