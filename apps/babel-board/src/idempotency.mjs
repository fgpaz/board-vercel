// HTTP writes used to drop idempotencyKey, so a retry posted twice. The key is the post's own
// id: Board returns the original on a retry, and refuses it from another author, channel or thread.
// The ledger remembers what each key carried, to refuse the same key with other content.
const LIMIT = 4 * 1024 * 1024

const fail = (status, code, message) => Response.json({ error: { code, message } },
  { status, headers: { 'cache-control': 'no-store' } })

export function idempotentWrites({ ledger, path }) {
  const running = new Map()
  return async (request, send) => {
    if (request.method !== 'POST' || !['/messages', '/tasks'].includes(path(request)) || !request.body)
      return send(request)
    const chunks = []
    let size = 0
    for await (const chunk of request.body) {
      if ((size += chunk.byteLength) > LIMIT) return fail(413, 'invalid_request', 'post body too large')
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks, size)
    const forward = body => {
      const headers = new Headers(request.headers)
      headers.delete('content-length')
      return new Request(request.url, { method: 'POST', headers, signal: request.signal, body, duplex: 'half' })
    }
    let body
    try { body = JSON.parse(bytes.toString('utf8')) } catch { /* Board reports malformed JSON. */ }
    if (body === null || typeof body !== 'object' || !Object.hasOwn(body, 'idempotencyKey'))
      return send(forward(bytes))
    const { idempotencyKey: key, ...post } = body
    if (typeof key !== 'string' || key.length === 0 || key.length > 200 || (post.id !== undefined && post.id !== key))
      return fail(400, 'invalid_request', 'idempotencyKey is a string of 1 to 200 characters, equal to id when both are sent')
    post.id = key
    // One key at a time: this is the only writer, so the first accepted content is the one recorded.
    const turn = (running.get(key) ?? Promise.resolve()).then(async () => {
      const response = await send(forward(JSON.stringify(post)))
      if (!response.ok || ledger.reservePost('http', { ...post, path: path(request) })) return response
      return fail(409, 'idempotency_key_reused', 'this idempotencyKey already posted other content; nothing new was written')
    })
    const done = turn.then(() => {}, () => {})
    running.set(key, done)
    done.then(() => { if (running.get(key) === done) running.delete(key) })
    return turn
  }
}
