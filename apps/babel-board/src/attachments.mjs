import { rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Files in shared channels (`c/...`) are a hand-off, not an archive: once someone other than their
// author has them, they go. Received means the recipient's principal downloads one through the API
// (`GET /attachments/:id`, what an agent does), or reacts `check` to its message (✅ and ✔️ both are
// `check` on the board; ✓ isn't a board emoji). A file nobody received in BOARD_ATTACHMENT_MAX_AGE_DAYS
// (7 by default) goes too, and a `kind=request` reply asks its author to send it again.
// The board keeps no "delete this file" operation, so this removes the bytes from local()'s store;
// the message still lists the file, and fetching it answers 404 `attachment_not_found`.

const SHARED = 'c/'
const CHECKS = new Set(['check', 'white_check_mark', 'heavy_check_mark'])
const SWEEP_EVERY_MS = 60 * 60 * 1000
const ATTACHMENT_ID = /^[A-Za-z0-9_-]{22}$/
const DOWNLOAD = /^\/attachments\/([A-Za-z0-9_-]{22})$/

const maxAgeDays = (text) => {
  if (text === undefined || text.trim() === '') return 7
  const days = Number(text)
  if (!Number.isFinite(days) || days <= 0) throw new TypeError('BOARD_ATTACHMENT_MAX_AGE_DAYS must be a positive number of days')
  return days
}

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
export function attachmentReceipts({ dataDir, maxAge = maxAgeDays(process.env.BOARD_ATTACHMENT_MAX_AGE_DAYS) * 24 * 60 * 60 * 1000 }) {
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

  /** Removes a file's bytes and metadata, only when every message carrying it is in a shared channel. */
  async function remove(id, why) {
    if (!ATTACHMENT_ID.test(id) || !(await stored(id))) return false
    if (carriers(id).some((message) => !message.channel.startsWith(SHARED))) return false
    for (const name of [id, `${id}.type`, `${id}.json`, `${id}.json.type`]) await rm(join(filesDir, name), { force: true })
    log(`removed ${id} (${why})`)
    return true
  }

  /** A download through the API, sent whole: received when the caller isn't the author of a shared message carrying it. */
  async function served(request, status, app) {
    if (request.method !== 'GET' || status !== 200) return
    const id = new URL(request.url).pathname.match(DOWNLOAD)?.[1]
    if (!id) return
    const shared = carriers(id).filter((message) => message.channel.startsWith(SHARED))
    if (shared.length === 0) return
    const me = await app.fetch(new Request(new URL('/me', request.url), { headers: request.headers }))
    if (!me.ok) return
    const { principal } = await me.json()
    if (shared.some((message) => message.by.principal !== principal)) await remove(id, 'downloaded')
  }

  const watch = {
    'attachments-received': {
      tail: SHARED,
      run: async ({ event }) => {
        if (event.type !== 'reaction.added' || !CHECKS.has(event.payload.emoji)) return
        const message = event.message
        if (!message || !message.channel.startsWith(SHARED) || !message.attachments.length) return
        if (event.payload.by.principal === message.by.principal) return
        for (const file of message.attachments) await remove(file.id, 'checked')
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
      rows = db.prepare(`select data from board_messages m where m.deleted = 0 and m.channel like 'c/%' and m.created_at < ?
        and exists (select 1 from board_terms t where t.message_id = m.id and t.term = '^')`).all(now - maxAge)
    } finally {
      db.close()
    }
    let removed = 0
    for (const { data } of rows) {
      const message = JSON.parse(data)
      const pending = []
      for (const file of message.attachments) if (await stored(file.id)) pending.push(file)
      if (!pending.length) continue
      const [view] = await app.actors({ id: [message.by.actor] }).catch(() => [])
      const author = view?.handle ?? message.by.actor
      const who = (await recipients(app, { ...message, author: view })).join(', ')
      const files = pending.map((file) => file.name).join(', ')
      await app.reply(String(message.id), {
        text: `${mention(author)} ${who} no recibió ${files}; volvé a mandarlo.`,
        labels: { kind: 'request' },
        id: `attachment-request-${message.id}`,
      })
      for (const file of pending) if (await remove(file.id, 'expired')) removed += 1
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

  return { watch, served, sweep, start }
}
