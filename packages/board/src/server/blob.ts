import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { link, mkdir, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Attachment, ATTACHMENT_BYTES_MAX, DIRECT_UPLOAD_BYTES_MAX, type Attachment as AttachmentType } from '../contract/schemas.ts'
import { badRequest, HttpError, notFound } from './errors.ts'
import { mediaType } from '../contract/files.ts'
import { uploadName } from './file-names.ts'

/**
 * Where a local board's attachments' bytes live. The board writes each file
 * once, under a key it chose, and never overwrites it.
 */
export type BlobStore = {
  put(key: string, data: Uint8Array, contentType: string): Promise<void>
  /** Null when there's nothing under the key. */
  get(key: string): Promise<{ data: ReadableStream<Uint8Array> | Uint8Array; contentType: string } | null>
  /**
   * For direct uploads, files too big for a request: a URL a client `PUT`s `key`'s bytes to,
   * straight to the store, with `headers`. The store must bind it to `key`, refuse more than
   * `maxBytes`, refuse to overwrite what's there, and stop taking it at `expiresAt`. With `head`,
   * the board takes files up to `DIRECT_UPLOAD_BYTES_MAX`; without, uploads stay at 4 MB.
   */
  uploadUrl?(key: string, options: { contentType: string; maxBytes: number; expiresAt: Date }): Promise<{ url: string; headers: Record<string, string> }>
  /** The size of what's under the key, or null when there's nothing: how the board checks a direct upload landed. */
  head?(key: string): Promise<{ size: number } | null>
  /**
   * Takes a direct upload's bytes as they arrive, without holding them: a disk needs no signed URL
   * of its own, so `uploadUrl` points back at this board and the store writes the body here. It
   * refuses a time past `expiresAt`, while it's streaming too, a count other than `maxBytes`, a
   * digest other than `sha256` when one was asked for, a second writer, and a key that's already
   * there. The board checks whose ticket it is before it calls this.
   */
  receive?(
    key: string,
    body: ReadableStream<Uint8Array>,
    options: { contentType: string; maxBytes: number; expiresAt: string; sha256?: string },
  ): Promise<{ size: number }>
  /**
   * Reclaims what a crash left behind, before the board serves its first request: partial bodies,
   * writers' locks, and expired tickets' unconfirmed bytes. It never removes a confirmed file or
   * an attachment's history.
   */
  sweep?(crash?: boolean): Promise<number>
  /** Serializes ticket operations with expiry collection for stores that need it. */
  withTicket?<T>(id: string, action: () => Promise<T>): Promise<T>
}

/** Files in memory, for tests: forgets everything when the process ends. */
export function memoryBlob(): BlobStore {
  const files = new Map<string, { data: Uint8Array; contentType: string }>()
  return {
    put: async (key, data, contentType) => void files.set(key, { data: data.slice(), contentType }),
    get: async (key) => files.get(key) ?? null,
  }
}

/**
 * Files on disk, under `dir`: a local board's, next to its database. With `publicUrl`, it also takes
 * direct uploads up to 100 MB: the URL it hands out points back at the board's own ingress, which
 * streams a request's body here. The ticket's opaque ID is the capability, and the board checks
 * that the caller is the one who started it before it writes anything.
 */
export function fsBlob(dir: string, options: { publicUrl?: string } = {}): BlobStore {
  const path = (key: string) => join(dir, ...key.split('/'))
  const base = options.publicUrl?.replace(/\/+$/, '') ?? null
  const active = new Map<string, Promise<void>>()
  async function withTicket<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = active.get(id)
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    active.set(id, current)
    if (previous) await previous
    try { return await action() } finally {
      if (active.get(id) === current) active.delete(id)
      release()
    }
  }

  const store: BlobStore = {
    async put(key, data, contentType) {
      await mkdir(dirname(path(key)), { recursive: true })
      await writeFile(path(key), data)
      await writeFile(`${path(key)}.type`, contentType)
    },
    async get(key) {
      try {
        const [data, contentType] = await Promise.all([readFile(path(key)), readFile(`${path(key)}.type`, 'utf8')])
        return { data: new Uint8Array(data), contentType }
      } catch {
        return null
      }
    },
  }
  if (!base) return store

  return {
    ...store,
    withTicket,
    async uploadUrl(key) {
      // The ticket's own random ID names the URL: a guessable one would have to guess 128 bits.
      const id = key.slice(key.lastIndexOf('/') + 1)
      return { url: `${base}/attachments/uploads/${encodeURIComponent(id)}/bytes`, headers: {} }
    },
    async head(key) {
      try {
        const found = await stat(path(key))
        return { size: found.size }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    async receive(key, body, { contentType, maxBytes, expiresAt, sha256 }) {
      const deadline = Date.parse(expiresAt)
      if (!Number.isFinite(deadline)) throw badRequest('this upload has no deadline to keep', 'bad_upload_ticket')
      if (deadline <= Date.now()) throw new HttpError(410, 'upload_expired', 'this upload URL expired: start the upload again')
      const target = path(key)
      await mkdir(dirname(target), { recursive: true })
      // One writer per ticket: a second PUT waits for the first to finish, or is told which is writing.
      const lock = `${target}.lock`
      try {
        await writeFile(lock, `${process.pid}\n`, { flag: 'wx', mode: 0o600 })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new HttpError(409, 'upload_in_progress', 'another request is already writing this file')
        throw error
      }
      const temporary = `${target}.${randomBytes(6).toString('hex')}.part`
      try {
        const handle = await open(temporary, 'wx', 0o600)
        let size = 0
        const digest = createHash('sha256')
        try {
          const reader = body.getReader()
          let timer: ReturnType<typeof setTimeout> | undefined
          const expired = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              void reader.cancel().catch((error) => console.error('direct upload cancellation failed', error))
              reject(new HttpError(410, 'upload_expired', 'this upload URL expired: start the upload again'))
            }, Math.max(0, deadline - Date.now()))
          })
          try {
          for (;;) {
            const { done, value } = await Promise.race([reader.read(), expired])
            if (done) break
            // The deadline holds while the bytes stream, not only when they start: a slow upload stops here.
            if (Date.now() >= deadline) {
              await reader.cancel().catch(() => {})
              throw new HttpError(410, 'upload_expired', 'this upload URL expired: start the upload again')
            }
            size += value.byteLength
            if (size > maxBytes) {
              await reader.cancel().catch(() => {})
              throw new HttpError(413, 'too_large', `this upload is ${maxBytes} bytes at most`)
            }
            digest.update(value)
            await handle.write(value)
          }
          } finally {
            clearTimeout(timer)
            reader.releaseLock()
          }
        } catch (error) {
          await handle.close().catch((closeError) => console.error('direct upload file close failed', closeError))
          throw error
        }
        await handle.close()
        if (size !== maxBytes) throw badRequest(`the upload sent ${size} bytes, but its start said ${maxBytes}`, 'size_mismatch')
        if (sha256 !== undefined) {
          const given = Buffer.from(sha256, 'base64')
          const got = digest.digest()
          if (given.length !== got.length || !timingSafeEqual(given, got))
            throw badRequest("the bytes aren't the SHA-256 its start said", 'checksum_mismatch')
        }
        // The type goes before the bytes are published: a reader never finds a file without its type.
        await writeFile(`${target}.type`, contentType, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error
        })
        try {
          // Publication must start before expiry; collection waits for this operation to settle.
          if (Date.now() >= deadline) throw new HttpError(410, 'upload_expired', 'this upload URL expired: start the upload again')
          // A link never replaces a file, and it publishes the whole body at once.
          await link(temporary, target)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new HttpError(409, 'upload_exists', 'this upload already has its bytes')
          throw error
        }
        return { size }
      } finally {
        try {
          await rm(temporary, { force: true })
        } finally {
          await rm(lock, { force: true })
        }
      }
    },
    async sweep(crash = false) {
      const attachments = join(dir, 'board', 'attachments')
      const tickets = join(dir, 'board', 'uploads')
      let removed = 0
      const names = async (directory: string) => readdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [] as string[]
        throw error
      })
      // Crash recovery only, before requests: match only names this implementation creates.
      for (const name of crash ? await names(attachments) : []) {
        if (!/^[A-Za-z0-9_][A-Za-z0-9_-]{21}(?:\.lock|\.[0-9a-f]{12}\.part)$/.test(name)) continue
        await rm(join(attachments, name), { force: true })
        removed += 1
      }
      for (const name of await names(tickets)) {
        if (!/^[A-Za-z0-9_][A-Za-z0-9_-]{21}\.json$/.test(name)) continue
        const file = join(tickets, name)
        const id = name.slice(0, -'.json'.length)
        await withTicket(id, async () => {
        let ticket: Ticket
        try {
          ticket = JSON.parse(await readFile(file, 'utf8')) as Ticket
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
          throw error
        }
        const expiry = Date.parse(ticket?.expiresAt)
        if (!Number.isFinite(expiry)) throw new Error(`invalid direct upload deadline in ${file}`)
        if (expiry > Date.now()) return
        const confirmed = await stat(join(attachments, `${id}.json`)).then(
          () => true,
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return false
            throw error
          },
        )
        // Unconfirmed bytes of an expired ticket go; a confirmed attachment keeps its bytes and its history.
        if (!confirmed) for (const suffix of ['', '.type', '.json', '.json.type']) await rm(join(attachments, `${id}${suffix}`), { force: true })
        await rm(`${file}.type`, { force: true })
        await rm(file, { force: true })
        removed += 1
        })
      }
      return removed
    },
  }
}

const dataKey = (id: string) => `board/attachments/${id}`
/** A direct upload the board signed, until it's finished: what it's called, and who may finish it. */
const ticketKey = (id: string) => `board/uploads/${id}.json`
const metaKey = (id: string) => `board/attachments/${id}.json`

/** A board without a blob store keeps no files: every file route says so. */
const noBlob = () => new HttpError(501, 'no_files', 'this board keeps no files')

/** 128 random bits, base64url, drawn again when they'd start with `-`, which a command line reads as a flag. */
function attachmentId(): string {
  for (;;) {
    const id = randomBytes(16).toString('base64url')
    if (!id.startsWith('-')) return id
  }
}

/** Who sent an upload, as the board recorded it: its principal. */
export type Uploader = { uploadedBy: string | null }

/** Whether an upload is the caller's own, to read and attach before a message carries it: its principal sent it. */
export const ownUpload = (upload: Uploader, caller: { id: string }): boolean => upload.uploadedBy === caller.id

/**
 * Stores an upload under a fresh ID, with its metadata beside it. `uploadedBy`
 * is the principal that sent it, who can read it before any message carries it.
 * `max` is the most it can be: `ATTACHMENT_BYTES_MAX` unless the board's own sync imports it.
 */
export async function writeUpload(
  blob: BlobStore | null,
  input: { data: Uint8Array; name: string | null; type: string | null; uploadedBy?: string },
  max = ATTACHMENT_BYTES_MAX,
): Promise<AttachmentType> {
  if (!blob) throw noBlob()
  if (input.data.byteLength === 0) throw badRequest('the file is empty')
  if (input.data.byteLength > max) throw new HttpError(413, 'too_large', `attachments are at most ${max / 1024 / 1024} MB`)
  const attachment: AttachmentType = {
    id: attachmentId(),
    name: uploadName(input.name),
    type: mediaType(input.type),
    size: input.data.byteLength,
  }
  await blob.put(dataKey(attachment.id), input.data, attachment.type)
  const meta = input.uploadedBy === undefined ? attachment : { ...attachment, uploadedBy: input.uploadedBy }
  await blob.put(metaKey(attachment.id), new TextEncoder().encode(JSON.stringify(meta)), 'application/json')
  return attachment
}

async function bytes(data: ReadableStream<Uint8Array> | Uint8Array): Promise<Uint8Array> {
  return data instanceof Uint8Array ? data : new Uint8Array(await new Response(data).arrayBuffer())
}

export const attachmentNotFound = (id: string) => notFound(`no attachment: ${id}`, 'attachment_not_found')

/**
 * An upload's metadata, as the board recorded it, never what a request says,
 * and who uploaded it: null for files the board imported itself, or stored
 * before it recorded that.
 */
export async function readUpload(blob: BlobStore | null, id: string): Promise<{ attachment: AttachmentType } & Uploader> {
  if (!blob) throw noBlob()
  const found = Attachment.shape.id.safeParse(id).success ? await blob.get(metaKey(id)) : null
  if (!found) throw attachmentNotFound(id)
  const meta = JSON.parse(new TextDecoder().decode(await bytes(found.data))) as { uploadedBy?: unknown }
  return { attachment: Attachment.parse(meta), uploadedBy: typeof meta.uploadedBy === 'string' ? meta.uploadedBy : null }
}

/** An attachment's bytes. */
export async function readAttachmentData(blob: BlobStore | null, id: string): Promise<Uint8Array> {
  if (!blob) throw noBlob()
  const found = await blob.get(dataKey(id))
  if (!found) throw attachmentNotFound(id)
  return bytes(found.data)
}

/** An attachment's bytes as the store keeps them, a stream or the bytes, for board() to serve. */
export async function attachmentBody(blob: BlobStore | null, id: string): Promise<ReadableStream<Uint8Array> | Uint8Array> {
  if (!blob) throw noBlob()
  const found = await blob.get(dataKey(id))
  if (!found) throw attachmentNotFound(id)
  return found.data
}

/** How long a direct upload's URL takes bytes: long enough for 100 MB on a slow link. */
const DIRECT_UPLOAD_TTL_MS = 30 * 60 * 1000

type Ticket = { id: string; name: string; type: string; size: number; sha256?: string; uploadedBy: string; expiresAt: string }

/** The record `startUpload` left for a direct upload, or null when there is none. */
async function readTicket(blob: BlobStore, id: string): Promise<Ticket | null> {
  const found = Attachment.shape.id.safeParse(id).success ? await blob.get(ticketKey(id)) : null
  return found ? (JSON.parse(new TextDecoder().decode(await bytes(found.data))) as Ticket) : null
}

const noDirectUploads = () =>
  new HttpError(501, 'no_direct_uploads', `this board's blob store can't take direct uploads, so files are at most ${ATTACHMENT_BYTES_MAX / 1024 / 1024} MB`)

/**
 * Starts a direct upload: a fresh ID, and a URL in the store to `PUT` its bytes to. The board
 * keeps what the request said the file is until `finishUpload` checks the store has it.
 */
export async function startUpload(
  blob: BlobStore | null,
  input: { name: string | null; type: string | null; size: number; sha256?: string; uploadedBy: string },
): Promise<{ id: string; url: string; headers: Record<string, string>; expiresAt: string }> {
  if (!blob) throw noBlob()
  if (!blob.uploadUrl || !blob.head) throw noDirectUploads()
  if (input.size > DIRECT_UPLOAD_BYTES_MAX) throw new HttpError(413, 'too_large', `direct uploads are at most ${DIRECT_UPLOAD_BYTES_MAX / 1024 / 1024} MB`)
  const expires = new Date(Date.now() + DIRECT_UPLOAD_TTL_MS)
  const ticket: Ticket = {
    id: attachmentId(),
    name: uploadName(input.name),
    type: mediaType(input.type),
    size: input.size,
    ...(input.sha256 !== undefined ? { sha256: input.sha256 } : {}),
    uploadedBy: input.uploadedBy,
    expiresAt: expires.toISOString(),
  }
  await blob.put(ticketKey(ticket.id), new TextEncoder().encode(JSON.stringify(ticket)), 'application/json')
  const { url, headers } = await blob.uploadUrl(dataKey(ticket.id), { contentType: ticket.type, maxBytes: ticket.size, expiresAt: expires })
  // The type the URL was signed for, which the PUT must send as it is.
  return { id: ticket.id, url, headers: { ...headers, 'content-type': ticket.type }, expiresAt: ticket.expiresAt }
}

/**
 * Finishes a direct upload: once the store has exactly the bytes its start said, the board records
 * the attachment, as `writeUpload` does. Only its uploader may finish it (`ownUpload`); a second
 * finish answers the same attachment. It never reads the record before writing it: a store with a
 * cache (Vercel Blob's CDN) would keep that miss, and the post that names the file would find nothing.
 */
export async function finishUpload(blob: BlobStore | null, id: string, caller: { id: string }): Promise<AttachmentType> {
  if (!blob) throw noBlob()
  const finish = async (): Promise<AttachmentType> => {
  if (!Attachment.shape.id.safeParse(id).success) throw notFound(`no upload: ${id}`, 'upload_not_found')
  const ticket = await readTicket(blob, id)
  if (!ticket) {
    const done = await blob.get(metaKey(id))
    if (done) {
      const meta = JSON.parse(new TextDecoder().decode(await bytes(done.data))) as { direct?: boolean; uploadedBy?: string }
      if (meta.direct && ownUpload({ uploadedBy: meta.uploadedBy ?? null }, caller)) return Attachment.parse(meta)
    }
    throw notFound(`no upload: ${id}`, 'upload_not_found')
  }
  if (!ownUpload(ticket, caller)) throw notFound(`no upload: ${id}`, 'upload_not_found')
  if (Date.parse(ticket.expiresAt) <= Date.now()) {
    const done = await blob.get(metaKey(id))
    if (done) return Attachment.parse(JSON.parse(new TextDecoder().decode(await bytes(done.data))))
    throw new HttpError(410, 'upload_expired', 'this upload expired: start it again')
  }
  if (!blob.head) throw noDirectUploads()
  const stored = await blob.head(dataKey(id))
  if (!stored) throw new HttpError(409, 'not_uploaded', `nothing's been uploaded for ${id} yet: PUT the file to its URL first`)
  if (stored.size !== ticket.size)
    throw badRequest(`the store has ${stored.size} bytes for ${id}, but its upload said ${ticket.size}`, 'size_mismatch')
  const attachment: AttachmentType = { id, name: ticket.name, type: ticket.type, size: stored.size }
  try {
    // `direct` is how the sweep keeps the direct rule for these bytes, and the older one for the rest.
    await blob.put(metaKey(id), new TextEncoder().encode(JSON.stringify({ ...attachment, uploadedBy: ticket.uploadedBy, direct: true })), 'application/json')
  } catch (error) {
    // Finished before: a store that never overwrites refuses the record, which is there to read.
    const done = await blob.get(metaKey(id)).catch(() => null)
    if (!done) throw error
    return Attachment.parse(JSON.parse(new TextDecoder().decode(await bytes(done.data))))
  }
  return attachment
  }
  return blob.withTicket ? blob.withTicket(id, finish) : finish()
}

/**
 * Takes a direct upload's bytes on the board's own ingress, for a store that signs a URL back to it:
 * the ticket says which file, its size, digest and deadline, and only the caller who started it may
 * write. The store checks them and writes the body straight to disk.
 */
export async function receiveDirectUpload(
  blob: BlobStore | null,
  caller: { id: string },
  input: { id: string; body: ReadableStream<Uint8Array> | null; contentLength: string | null },
): Promise<{ size: number }> {
  if (!blob) throw noBlob()
  const receive = async (): Promise<{ size: number }> => {
  const ticket = await readTicket(blob, input.id)
  // Not the caller's own is not here, exactly as finishing someone else's upload.
  if (!ticket || !ownUpload(ticket, caller)) throw notFound(`no upload: ${input.id}`, 'upload_not_found')
  if (Date.parse(ticket.expiresAt) <= Date.now()) throw new HttpError(410, 'upload_expired', `the upload for ${input.id} expired: start it again`)
  if (!blob.receive) throw noDirectUploads()
  if (input.contentLength !== null) {
    const declared = Number(input.contentLength)
    if (!Number.isInteger(declared) || declared !== ticket.size)
      throw badRequest(`this upload is ${ticket.size} bytes, and the request says ${input.contentLength}`, 'size_mismatch')
  }
  if (!input.body) throw badRequest("the PUT carries the file's bytes")
  return blob.receive(dataKey(input.id), input.body, {
    contentType: ticket.type,
    maxBytes: ticket.size,
    expiresAt: ticket.expiresAt,
    ...(ticket.sha256 !== undefined ? { sha256: ticket.sha256 } : {}),
  })
  }
  return blob.withTicket ? blob.withTicket(input.id, receive) : receive()
}
