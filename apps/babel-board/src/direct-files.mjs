// A regular, private Board attachment is the ACL anchor. Never authorize by local file name.
// Only Node's authenticated, mounted request boundary may supply `send` and `origin`.
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, createReadStream, createWriteStream } from 'node:fs'
import { opendir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { DatabaseSync } from 'node:sqlite'

const max = 100 * 1024 * 1024
const ttl = 15 * 60 * 1000
const hash = value => createHash('sha256').update(value).digest('base64')
const failure = (status, code) => Response.json({ error: { code, message: code } }, { status })
const missing = () => failure(404, 'attachment_not_found')
const safe = /^[a-zA-Z0-9_-]{22}$/

export function directFiles({ dir, origin, send, now = Date.now }) {
  const root = join(dir, 'babel-direct')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(root, 'files.sqlite'))
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, metadata TEXT NOT NULL, size INTEGER NOT NULL,
      digest TEXT NOT NULL, proof TEXT NOT NULL, expiry INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0
    ) STRICT`)
  const lookup = db.prepare('SELECT * FROM files WHERE id=?')
  const active = new Set()
  const me = async req => {
    const res = await send(new Request(new URL('/me', origin), { headers: req.headers, signal: req.signal }))
    if (!res.ok) return null
    const actor = (await res.json()).actor
    return typeof actor === 'string' && actor ? actor : null
  }
  async function begin(req) {
    const owner = await me(req)
    if (!owner) return missing()
    const reader = req.body?.getReader()
    if (!reader) return failure(400, 'invalid_upload')
    const chunks = []
    let length = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.length
      if (length > 8192) { await reader.cancel(); return failure(413, 'too_large') }
      chunks.push(value)
    }
    let input
    try { input = JSON.parse(Buffer.concat(chunks).toString()) } catch { return failure(400, 'invalid_upload') }
    const { size, sha256 } = input ?? {}
    const name = input?.name ?? 'attachment'
    if (!Number.isSafeInteger(size) || size < 1 || size > max || typeof name !== 'string' || name.length > 1024 ||
      !name || /[\x00-\x1f\/\\]/.test(name) || !name.isWellFormed() || (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(sha256))))
      return failure(size > max ? 413 : 400, 'invalid_upload')
    const headers = new Headers(req.headers)
    for (const key of ['content-length','content-encoding','transfer-encoding','range']) headers.delete(key)
    headers.set('content-type', 'application/octet-stream')
    headers.set('x-board-filename', encodeURIComponent(name))
    const marker = await send(new Request(new URL('/attachments', origin), {
      headers, method: 'POST', body: randomBytes(32), signal: req.signal,
    }))
    if (!marker.ok) return marker
    const { attachment } = await marker.json()
    if (!safe.test(attachment?.id)) throw Error('unexpected attachment id')
    const id = attachment.id
    const proof = randomBytes(32).toString('base64url')
    const expiry = now() + ttl
    db.prepare('INSERT INTO files(id,owner,metadata,size,digest,proof,expiry) VALUES(?,?,?,?,?,?,?)')
      .run(id, owner, JSON.stringify({ ...attachment, size }), size, sha256 ?? '', hash(proof), expiry)
    return Response.json({ id, url: new URL(`/api/board/attachments/uploads/${id}/bytes`, origin).href,
      headers: { 'x-upload-proof': proof, 'content-type': 'application/octet-stream' }, expiresAt: new Date(expiry).toISOString() },
      { headers: { 'cache-control': 'no-store' } })
  }
  async function put(req, row) {
    const { id } = row
    if (row.complete || row.expiry <= now() || hash(req.headers.get('x-upload-proof') ?? '') !== row.proof) return missing()
    if (active.has(id)) return failure(409, 'upload_busy')
    if (!req.body) return failure(400, 'empty_file')
    active.add(id)
    const tmp = join(root, `${id}.${randomBytes(12).toString('hex')}.part`)
    try {
      let count = 0
      const digest = createHash('sha256')
      const meter = new Transform({ transform(bytes, _, done) {
        count += bytes.length
        if (count > row.size) return done(Error('too_large'))
        digest.update(bytes)
        done(null, bytes)
      } })
      await pipeline(Readable.fromWeb(req.body), meter, createWriteStream(tmp, { flags: 'wx', mode: 0o600, flush: true }), { signal: req.signal })
      const actual = digest.digest('base64')
      if (count !== row.size || (row.digest && actual !== row.digest) || row.expiry <= now()) return failure(400, 'invalid_bytes')
      await rename(tmp, join(root, id))
      db.prepare("UPDATE files SET complete=1, proof='', digest=? WHERE id=?").run(actual, id)
      return new Response(null, { status: 204 })
    } catch (err) {
      if (err.message === 'too_large') return failure(413, 'too_large')
      throw err
    } finally { active.delete(id); await rm(tmp, { force: true }) }
  }
  async function download(req, row) {
    if (!row.complete) return missing()
    const headers = new Headers(req.headers)
    headers.delete('range')
    const check = await send(new Request(new URL(`/attachments/${row.id}`, origin), { headers, signal: req.signal }))
    if (check.status !== 200) return check
    await check.body?.cancel()
    const file = join(root, row.id)
    if ((await stat(file).catch(() => null))?.size !== row.size) return missing()
    const range = req.headers.get('range')
    const response = new Headers({ 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream',
      'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      'content-disposition': check.headers.get('content-disposition') ?? 'attachment' })
    let start = 0, end = row.size - 1
    if (range !== null) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range)
      if (m?.[1]) start = Number(m[1])
      else if (m?.[2]) start = Math.max(0, row.size - Number(m[2]))
      if (m?.[1] && m[2]) end = Math.min(end, Number(m[2]))
      if ((!m?.[1] && !m?.[2]) || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${row.size}` } })
      response.set('content-range', `bytes ${start}-${end}/${row.size}`)
    }
    response.set('content-length', String(end - start + 1))
    return new Response(Readable.toWeb(createReadStream(file, { start, end })), { status: range === null ? 200 : 206, headers: response })
  }
  // The native attachment is a small marker. Only rewrite the size of an already
  // authorized attachment in a Board message, not arbitrary IDs or label values.
  async function describe(res) {
    if (!res.ok || !res.body || !/^application\/json(?:;|$)/i.test(res.headers.get('content-type') ?? '')) return res
    const headers = new Headers(res.headers)
    if (headers.has('content-encoding')) return res
    const data = await res.json()
    const cache = new Map()
    const body = JSON.stringify(data, (key, value) => {
      if (key !== 'attachments' || !Array.isArray(value)) return value
      return value.map(file => {
        if (!file || typeof file.id !== 'string' || !safe.test(file.id) || typeof file.size !== 'number') return file
        if (!cache.has(file.id)) cache.set(file.id, lookup.get(file.id)?.size)
        const size = cache.get(file.id)
        return size ? { ...file, size } : file
      })
    })
    for (const key of ['content-length', 'etag', 'content-md5', 'digest']) headers.delete(key)
    return new Response(body, { status: res.status, headers })
  }
  async function fetch(req) {
    const path = new URL(req.url).pathname.replace(/^\/api\/board\//, '/')
    if (req.method === 'POST' && path === '/attachments/uploads') return begin(req)
    const match = /^\/attachments\/(uploads\/)?([A-Za-z0-9_-]{22})(\/bytes)?$/.exec(path)
    if (!match) return describe(await send(req))
    const row = lookup.get(match[2])
    if (!row) return send(req)
    if (row.complete === -1) return missing()
    if (match[1] && match[3] && req.method === 'PUT') return put(req, row)
    if (match[1] && !match[3] && req.method === 'POST') {
      if (!row.complete || await me(req) !== row.owner) return missing()
      return Response.json({ attachment: JSON.parse(row.metadata) })
    }
    if (req.method === 'GET' && !match[1] && !match[3]) return download(req, row)
    return missing()
  }
  async function remove(id) {
    if (!safe.test(id) || !lookup.get(id)) return
    await rm(join(root, id), { force: true })
    db.prepare("UPDATE files SET complete=-1, proof='' WHERE id=?").run(id)
  }
  async function sweep() {
    // Keep tombstones: an abandoned direct ticket must never fall through
    // to the native marker. Completed files are owned by the receipt policy.
    const cutoff = now()
    const expired = db.prepare('SELECT id FROM files WHERE complete=0 AND expiry<=?').all(cutoff)
    let partial = 0, abandoned = 0
    for (const {id} of expired) {
      if (active.has(id)) continue
      await remove(id)
      abandoned++
    }
    for await (const entry of await opendir(root)) {
      const match = /^([a-zA-Z0-9_-]{22})\.[a-f0-9]{24}\.part$/.exec(entry.name)
      if (!match || !entry.isFile() || active.has(match[1])) continue
      const path = join(root, entry.name)
      const info = await stat(path).catch(() => null)
      if (info && info.mtimeMs + ttl <= cutoff && !active.has(match[1])) {
        await rm(path,{force:true})
        partial++
      }
    }
    return {partial, abandoned}
  }
  return { fetch, remove, sweep, close: () => db.close(), metadata: id => {
    const row = lookup.get(id)
    return row?.complete === 1 ? JSON.parse(row.metadata) : null
  } }
}
