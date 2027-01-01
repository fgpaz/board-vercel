import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Files in shared channels (`c/...`) are a hand-off, not an archive: once someone other than their
// author has them, they go. Received means the recipient's principal downloads one through the API
// (`GET /attachments/:id`, what an agent does), or reacts `check` to its message (✅ and ✔️ both are
// `check` on the board; ✓ isn't a board emoji). A file nobody received in BOARD_ATTACHMENT_MAX_AGE_DAYS
// (7 by default) goes too, and a `kind=request` reply asks its author to send it again. A direct
// upload, the 4-100 MB path, keeps BOARD_DIRECT_ATTACHMENT_MAX_AGE_DAYS (30 by default): its bytes
// are the ones the new rule names, so files that were already there keep the rule they had.
// The board keeps no "delete this file" operation, so this removes the bytes from local()'s store and
// labels the message `received=<name>` (or `expired=<name>`; several names separated by commas). The
// message still lists the file; fetching it answers 410 with `recibido: <name>` or `vencido: <name>`.

const SHARED = 'c/'
const CHECKS = new Set(['check', 'white_check_mark', 'heavy_check_mark'])
const SWEEP_EVERY_MS = 60 * 60 * 1000
const ATTACHMENT_ID = /^[A-Za-z0-9_-]{22}$/
const DOWNLOAD = /^\/attachments\/([A-Za-z0-9_-]{22})$/
const GONE = { received: 'recibido', expired: 'vencido' }
const names = (value) => (value ? value.split(',').filter(Boolean) : [])

const days = (text, fallback, name) => {
  if (text === undefined || text.trim() === '') return fallback
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0) throw new TypeError(`${name} must be a positive number of days`)
  return value
}

const maxAgeDays = (text) => days(text, 7, 'BOARD_ATTACHMENT_MAX_AGE_DAYS')
const directMaxAgeDays = (text) => days(text, 30, 'BOARD_DIRECT_ATTACHMENT_MAX_AGE_DAYS')

/** `@ada`, or `@[ada@acme.com]` for a handle a plain mention can't spell. */
const mention = (handle) => (/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?(?:\/[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)?$/i.test(handle) ? `@${handle}` : `@[${handle}]`)

/** The people a message names, as written: `@ada`, `@[ada@acme.com]`. Code spans don't count. */
function mentioned(text) {
  const prose = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ')
  const found = []
  for (const match of prose.matchAll(/(?<![\w@.-])@\[([^\]\s]+)\]|(?<![\w@.-])@([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?(?:\/[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)?)/gi))
    found.push(match[1] ?? match[2])
  return [...new Set(found)]
}

/**
 * The receipts of shared files. `watch` goes to board({ watch }); `start(app)` runs the hourly sweep;
 * `served(request, status, app)` is called once a response has been sent whole.
 */
export function attachmentReceipts({
  dataDir,
  directFiles = null,
  maxAge = maxAgeDays(process.env.BOARD_ATTACHMENT_MAX_AGE_DAYS) * 24 * 60 * 60 * 1000,
  directMaxAge = directMaxAgeDays(process.env.BOARD_DIRECT_ATTACHMENT_MAX_AGE_DAYS) * 24 * 60 * 60 * 1000,
}) {
  const dbFile = join(dataDir, 'local.db')
  const filesDir = join(dataDir, 'local', 'board', 'attachments')
  const log = (text) => process.stderr.write(`[board] attachments: ${text}\n`)

  /** The live messages carrying a file, as the board's read tables keep them. */
  function carriers(id) {
    const db = new DatabaseSync(dbFile, { readOnly: true })
    try {
      return db.prepare(`select data from board_messages m where m.deleted = 0
        and exists (select 1 from board_terms t where t.message_id = m.id and t.term = '^' and t.value = ?)`)
        .all(id).map((row) => JSON.parse(row.data))
    } finally {
      db.close()
    }
  }

  const stored = async (id) => {
    try {
      await stat(join(filesDir, `${id}.json`))
      return true
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  }

  /** Whether the file came through a direct upload: only those keep the newer, longer rule. */
  const direct = async (id) => {
    if (directFiles?.metadata(id)) return true
    try {
      return JSON.parse(await readFile(join(filesDir, `${id}.json`), 'utf8'))?.direct === true
    } catch {
      return false
    }
  }

  /** Adds a file's name to a message's `received` or `expired` label, keeping the names already there. */
  async function mark(app, messageId, key, name) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const view = await app.thread(messageId)
      const message = [view.message, ...view.replies].find((found) => String(found.id) === messageId)
      const current = message?.labels?.[key]
      const listed = names(current)
      if (listed.includes(name)) return
      const value = [...listed, name].join(',').slice(0, 256)
      try {
        await app.label(messageId, { set: { [key]: value }, if: { [key]: current ?? null } })
        return
      } catch (error) {
        if (error?.code !== 'label_conflict') throw error
      }
    }
    log(`couldn't label ${messageId}`)
  }

  /** Removes a file's bytes and metadata, only when every message carrying it is in a shared channel; then labels those messages. */
  async function remove(app, id, why) {
    if (!ATTACHMENT_ID.test(id) || !(await stored(id))) return false
    const messages = carriers(id)
    if (messages.some((message) => !message.channel.startsWith(SHARED))) return false
    for (const name of [id, `${id}.type`, `${id}.json`, `${id}.json.type`]) await rm(join(filesDir, name), { force: true })
    await directFiles?.remove(id)
    log(`removed ${id} (${why})`)
    const key = why === 'expired' ? 'expired' : 'received'
    for (const message of messages) {
      const file = message.attachments.find((found) => found.id === id)
      if (file) await mark(app, String(message.id), key, file.name).catch((error) => log(`label failed: ${error?.code ?? error?.name ?? 'error'}`))
    }
    return true
  }

  /**
   * A 404 for a file this removed, to someone who can read a message carrying it, becomes 410 with why:
   * `recibido: <name>` or `vencido: <name>`. Anything else is the response as it was.
   */
  async function gone(request, response, app) {
    if (request.method !== 'GET' || response.status !== 404) return response
    const id = new URL(request.url).pathname.replace(/^\/api\/board\//, '/').match(DOWNLOAD)?.[1]
    if (!id || (await stored(id))) return response
    for (const message of carriers(id)) {
      if (!message.channel.startsWith(SHARED)) continue
      const file = message.attachments.find((found) => found.id === id)
      const key = Object.keys(GONE).find((label) => names(message.labels?.[label]).includes(file?.name))
      if (!key) continue
      const seen = await app.fetch(new Request(new URL(`/messages/${encodeURIComponent(message.id)}`, request.url), { headers: request.headers }))
      if (!seen.ok) continue
      const text = `${GONE[key]}: ${file.name}`
      return new Response(JSON.stringify({ error: { code: `attachment_${key}`, message: text } }), {
        status: 410,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    return response
  }

  /** A download through the API, sent whole: received when the caller isn't the author of a shared message carrying it. */
  async function served(request, status, app) {
    if (request.method !== 'GET' || status !== 200) return
    const id = new URL(request.url).pathname.replace(/^\/api\/board\//, '/').match(DOWNLOAD)?.[1]
    if (!id) return
    const shared = carriers(id).filter((message) => message.channel.startsWith(SHARED))
    if (shared.length === 0) return
    const me = await app.fetch(new Request(new URL('/me', request.url), { headers: request.headers }))
    if (!me.ok) return
    const { principal } = await me.json()
    if (shared.some((message) => message.by.principal !== principal)) await remove(app, id, 'downloaded')
  }

  const watch = {
    'attachments-received': {
      tail: SHARED,
      run: async ({ event, board: app }) => {
        if (event.type !== 'reaction.added' || !CHECKS.has(event.payload.emoji)) return
        const message = event.message
        if (!message || !message.channel.startsWith(SHARED) || !message.attachments.length) return
        if (event.payload.by.principal === message.by.principal) return
        for (const file of message.attachments) await remove(app, file.id, 'checked')
      },
    },
  }

  /** Who a message was for: the people it names, else the others its channel is granted to. */
  async function recipients(app, message) {
    const named = mentioned(message.text).map(mention)
    if (named.length) return named
    const channel = message.channel.endsWith('/') ? message.channel : `${message.channel}/`
    const author = message.author?.handle?.toLowerCase()
    const emails = new Set()
    for (const grant of await app.grants().catch(() => []))
      if (Object.keys(grant.can ?? {}).some((pattern) => pattern !== '*' && channel.startsWith(pattern)))
        for (const principal of grant.principals) {
          const email = principal.email ?? principal.claims?.email
          for (const value of Array.isArray(email) ? email : email ? [email] : [])
            if (value.toLowerCase() !== author) emails.add(value)
        }
    return emails.size ? [...emails].map(mention) : [`los otros miembros de ${message.channel}`]
  }

  /** Expired shared files: ask their author again, then remove them. The request's id makes it once per message. */
  async function sweep(app, now = Date.now()) {
    let db
    try {
      db = new DatabaseSync(dbFile, { readOnly: true })
    } catch {
      return 0
    }
    let rows
    try {
      // The shorter window: a message is read as soon as its oldest rule could expire it, and the
      // per-file check below keeps each file on the rule it had.
      const horizon = Math.min(maxAge, directMaxAge)
      rows = db.prepare(`select data, created_at from board_messages m where m.deleted = 0 and m.channel like 'c/%' and m.created_at < ?
        and exists (select 1 from board_terms t where t.message_id = m.id and t.term = '^')`).all(now - horizon)
    } finally {
      db.close()
    }
    let removed = 0
    for (const { data, created_at: createdAt } of rows) {
      const message = JSON.parse(data)
      const pending = []
      for (const file of message.attachments) {
        if (!(await stored(file.id))) continue
        const kept = (await direct(file.id)) ? directMaxAge : maxAge
        if (now - Number(createdAt) < kept) continue
        pending.push(file)
      }
      if (!pending.length) continue
      const page = await app.actors({ id: [message.by.actor] }).catch(() => [])
      const [view] = Array.isArray(page) ? page : page.actors
      const author = view?.handle ?? message.by.actor
      const who = (await recipients(app, { ...message, author: view })).join(', ')
      const files = pending.map((file) => file.name).join(', ')
      await app.reply(String(message.id), {
        text: `${mention(author)} ${who} no recibió ${files}; volvé a mandarlo.`,
        labels: { kind: 'request' },
        id: `attachment-request-${message.id}`,
      })
      for (const file of pending) if (await remove(app, file.id, 'expired')) removed += 1
    }
    return removed
  }

  function start(app) {
    const timer = setInterval(() => {
      sweep(app).catch((error) => log(`sweep failed: ${error?.code ?? error?.name ?? 'error'}`))
    }, SWEEP_EVERY_MS)
    timer.unref()
    return timer
  }

  return { watch, served, gone, sweep, start }
}
