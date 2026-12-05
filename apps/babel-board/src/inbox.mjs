// Each person's inbox: one thread in their own `bots/<person>/` channel, one entry per thing that
// needs them. Board adds immediate entries as the message arrives (a mention, a `to` label, a
// sensitive config change), and a digest of the shared and project threads they took part in.
//
// The contract is `inbox-config-contract.md` (#4225, 03/12/2026), sections 2 and 4: the effective
// `board.inbox` is the tenant value in `config` with the fields a personal value in
// `config/<person>/` is allowed to replace. Board reads its own channels for it.
//
// Entries are idempotent per (person, source message): the reply's id is derived from both, so a
// restart or a replayed event adds nothing. The inbox root's id is derived from the person too.

/** The tenant example from the contract, used until `config` carries a `board.inbox` value. */
export const DEFAULT_INBOX = Object.freeze({
  schema: 1,
  mentions: 'now',
  digest_every: '30m',
  digest_channels: ['shared', 'project'],
  personal: ['digest_every', 'digest_channels'],
})

export const INBOX_KEY = 'board.inbox'
export const MIN_DIGEST_MS = 5 * 60 * 1000
const DEFAULT_DIGEST_MS = 30 * 60 * 1000
/** How often the digest pass looks at the clock; each person's own `digest_every` decides when it sends. */
const TICK_MS = 30 * 1000

/** `shared` covers `shared/` and `c/`, the pre-v3 name of the same family (before design v3). */
const CHANNEL_CLASSES = { shared: ['shared/', 'c/'], project: ['project/'] }

const log = (text) => process.stderr.write(`[board] inbox: ${text}\n`)

/** `@gabriel`, or the bracketed form for a handle a plain mention can't spell. */
const mention = (handle) => (/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?(?:\/[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)?$/i.test(handle) ? `@${handle}` : `@[${handle}]`)

// Mentions as upstream's contract reads them: `@ada`, `@julian/claude`, `@[a:b]`, never inside code.
const FENCED_CODE = /```[\s\S]*?```/g
const INLINE_CODE = /`[^`\n]*`/g
const NAME = '[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?'
const MENTION = new RegExp(`(?<![\\w@.-])@(${NAME}(?:/${NAME})?)(?!:\\S|[a-z0-9_/-]|\\.(?=[a-z0-9]))`, 'gi')
const EXACT = /(?<![\w@.-])@\[([^\]\s]+)\]/g

/** The handles a text mentions, lowercased and without code. */
export function mentionsOf(text) {
  const printed = String(text ?? '')
  let prose = printed.replace(FENCED_CODE, (match) => ' '.repeat(match.length)).replace(INLINE_CODE, (match) => ' '.repeat(match.length))
  const handles = [...prose.matchAll(EXACT)].map((match) => match[1].toLowerCase())
  prose = prose.replace(EXACT, (match) => ' '.repeat(match.length))
  handles.push(...[...prose.matchAll(MENTION)].map((match) => match[1].toLowerCase()))
  return [...new Set(handles)]
}

/** The `to` label's people: `gabriel`, `gabriel, jaz`, `@gabriel`. */
function recipientNames(labels) {
  return String(labels?.to ?? '').split(/[\s,]+/).map((name) => name.replace(/^@/, '').toLowerCase()).filter(Boolean)
}

/** A percent-encoded Access user ID as its decoded self, or as written when it isn't one. */
const decoded = (value) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * The configured person a mention names: the short name itself (`@jaz`), the person of an Access
 * actor id (`@[oidc:<team>:installation:jaz:<machine>]`, `@[oidc:<team>:jaz]`), a configured email
 * (`@[ada@example.com]`), or the part before `@`/`/` of a principal's handle
 * (`@[jaz@macbook-neo-de-karen]`, `@[jaz@tesla/t3-8f2]`). Board stores a settled mention as
 * `@[actor id]`, so the short form is what reaches the inbox as text.
 *
 * The short name is the one before `@`, as the goal asks, and only a configured person is ever the
 * answer: delivery needs their `bots/<person>/` channel. Several people is `ambiguous` and none is
 * `unknown`; the caller creates no entry for either and says why, never a guess.
 */
export function resolveMention(token, people) {
  const name = String(token ?? '').trim().toLowerCase()
  if (!name) return { person: null, reason: 'unknown', candidates: [] }
  const candidates = new Set()
  if (people.has(name)) candidates.add(name)
  // The person a verified Access identity carries: `installation:<person>:<machine>`, or the user ID.
  const access = /^oidc:[^:]+:(.+)$/.exec(name)
  if (access) {
    const sub = access[1]
    const person = sub.startsWith('installation:') ? sub.slice('installation:'.length).split(':')[0] : decoded(sub)
    if (person && people.has(person)) candidates.add(person)
  }
  // An email the board looks up on its own, as `@[ada@example.com]` is written.
  if (name.includes('@')) {
    const owner = [...people.values()].find((one) => String(one.email ?? '').toLowerCase() === name)
    if (owner) candidates.add(owner.name)
  }
  // A principal's handle: `person@machine`, `person@machine/session`, `person/profile`.
  const principal = name.split(/[@/]/)[0]
  if (principal && people.has(principal)) candidates.add(principal)
  const found = [...candidates].sort()
  if (found.length === 1) return { person: found[0], reason: null, candidates: found }
  return { person: null, reason: found.length > 1 ? 'ambiguous' : 'unknown', candidates: found }
}

/** The first fenced `json` block's value, else the whole text when it is JSON. */
export function valueOf(text) {
  const printed = String(text ?? '')
  const blocks = [...printed.matchAll(/```json[ \t]*\r?\n([\s\S]*?)```/g)].map((match) => match[1].trim())
  const body = blocks[0] ?? printed.trim()
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

/** `30m`, `12h`, `off`; null for a value the contract doesn't allow. */
export function durationOf(value) {
  if (value === 'off') return null
  const match = /^(\d+)([mh])$/.exec(String(value ?? '').trim())
  if (!match) return undefined
  const ms = Number(match[1]) * (match[2] === 'h' ? 60 * 60 * 1000 : 60 * 1000)
  return ms >= MIN_DIGEST_MS ? ms : undefined
}

/** The last message of a key's thread in `channel`, or null: the tenant or the personal value. */
async function readConfig(app, channel, key) {
  const page = await app.threads({ channel, label: ['kind=config', `key=${key}`], limit: 50 })
  const found = page.threads.find((thread) => thread.message.labels?.kind === 'config' && thread.message.labels?.key === key && !thread.message.deleted)
  if (!found) return null
  const view = await app.thread(found.message.id, { limit: 500 })
  const last = [...view.replies].reverse().find((message) => !message.deleted) ?? found.message
  return { root: found.message, value: valueOf(last.text) }
}

/**
 * The effective `board.inbox` for a person, by the contract's section 2: the tenant value with the
 * fields its `personal` list allows replaced, whole-field, by the personal one. A personal value
 * with another schema is ignored whole; a sensitive key is never overridden.
 */
export async function effectiveInbox(app, person) {
  const tenant = await readConfig(app, 'config', INBOX_KEY)
  const base = tenant?.value && typeof tenant.value === 'object' && tenant.value.schema !== undefined ? tenant.value : DEFAULT_INBOX
  const allowed = Array.isArray(base.personal) ? base.personal : []
  const ignored = []
  const value = { ...base }
  const sources = Object.fromEntries(Object.keys(base).map((field) => [field, 'tenant']))

  const personal = await readConfig(app, `config/${person}`, INBOX_KEY).catch(() => null)
  const candidate = personal?.value
  if (!candidate || typeof candidate !== 'object') return { value, sources, ignored }
  if (String(tenant?.root?.labels?.sensitive).toLowerCase() === 'true' || String(personal?.root?.labels?.sensitive).toLowerCase() === 'true') {
    ignored.push({ field: '*', reason: 'sensitive' })
    return { value, sources, ignored }
  }
  if (candidate.schema !== base.schema) {
    ignored.push({ field: '*', reason: 'schema' })
    return { value, sources, ignored }
  }
  for (const [field, fieldValue] of Object.entries(candidate)) {
    if (field === 'schema' || field === 'personal' || field === 'mentions') {
      if (field !== 'schema') ignored.push({ field, reason: 'not_personal' })
      continue
    }
    if (!allowed.includes(field)) {
      ignored.push({ field, reason: 'not_allowed' })
      continue
    }
    value[field] = fieldValue
    sources[field] = 'personal'
  }
  return { value, sources, ignored }
}

/**
 * The configured person an author or actor belongs to: their login, or one of their installations
 * (`person@machine`, and the profile a bot writes as, `person@machine/<session>`). Null for anyone
 * else, including a bot that carries no accredited personal identity.
 */
export function personOf(actor, names) {
  for (const candidate of [String(actor?.handle ?? '').toLowerCase(), String(actor?.via?.name ?? '').toLowerCase()]) {
    if (!candidate) continue
    if (names.includes(candidate)) return candidate
    const prefix = names.filter((person) => candidate.startsWith(`${person}@`) || candidate.startsWith(`${person}/`)).sort((left, right) => right.length - left.length)[0]
    if (prefix) return prefix
  }
  return null
}

/** The message's author is this person, as their own login or one of their installations. */
function authoredBy(message, person) {
  const author = message.author
  if (!author) return false
  const handle = String(author.handle ?? '').toLowerCase()
  const via = String(author.via?.name ?? '').toLowerCase()
  const own = (name) => name === person || name.startsWith(`${person}@`) || name.startsWith(`${person}/`)
  if (author.kind === 'person') return handle === person
  return own(handle) || own(via)
}

/** The person wrote it as themselves, a human: never worth their own inbox. */
const writtenByHuman = (message, person) => message.author?.kind === 'person' && String(message.author.handle).toLowerCase() === person

/** Whether a message is the inbox thread's root or one of its entries: those never make entries. */
async function inInboxThread(app, message) {
  if (message.labels?.kind === 'inbox') return true
  if (!message.re) return false
  const root = (await app.thread(String(message.re)).catch(() => null))?.message
  return root?.labels?.kind === 'inbox'
}

/** A one-line context: author, channel, thread title, and the beginning of the text. */
function contextOf(message, root, channel) {
  const author = message.author?.via ? `${message.author.name} via ${message.author.via.name}` : (message.author?.name ?? message.author?.handle ?? 'someone')
  const title = String(root?.text ?? '').split('\n')[0].trim().slice(0, 80)
  const body = String(message.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  return `${author} in ${channel}${title ? ` («${title}»)` : ''}: ${body}`
}

/** Where a message is in the inspector, as the page's own paths are (`/c/<channel>?thread=&message=`). */
function linkOf(message, boardUrl) {
  const base = String(boardUrl ?? '').replace(/\/+$/, '')
  const root = message.re ?? message.id
  return `${base}/inspect/c/${message.channel}?thread=${encodeURIComponent(root)}&message=${encodeURIComponent(message.id)}`
}

/** The inbox thread's id for a person; the root is created on the first entry, idempotently. */
export const inboxRootId = (person) => `inbox-${person}`
/** An entry's idempotency id: one per (person, source message), or per digest window. */
export const entryId = (person, source) => `inbox-${person}-${source}`

/** The person's inbox root, created once with labels `kind=inbox, person=<person>` and text `inbox`. */
export async function ensureInbox(app, person) {
  const page = await app.threads({ channel: `bots/${person}`, label: ['kind=inbox'], limit: 50 })
  const found = page.threads.find((thread) => thread.message.labels?.kind === 'inbox' && thread.message.labels?.person === person && !thread.message.deleted)
  if (found) return String(found.message.id)
  const posted = await app.post(`bots/${person}`, {
    text: 'inbox',
    labels: { kind: 'inbox', person },
    id: inboxRootId(person),
  })
  return String(posted.id)
}

/**
 * Adds one entry to a person's inbox: a reply to the inbox root. `source` is the source message's
 * id (or a digest window's key); the reply's id makes a repeated delivery add nothing.
 */
export async function deliverEntry(app, person, { via, kind, attention, source, channel, text, boardUrl }) {
  const root = await ensureInbox(app, person)
  const labels = { via, kind, ...(attention ? { attention } : {}), source, channel }
  const posted = await app.reply(root, {
    text,
    labels,
    id: entryId(person, source),
  })
  return posted.id
}

/** The change a sensitive config message makes, for each administrator's inbox. */
export function sensitiveEntry({ admin, key, channel, thread, before, after, message }) {
  return {
    via: 'sensitive',
    kind: 'urgent',
    source: message,
    channel,
    text: [
      `${mention(admin)} sensitive key ${key} changed in ${channel} (thread ${thread}), message ${message}.`,
      '',
      'previous:',
      shown(before),
      '',
      'new:',
      shown(after),
    ].join('\n'),
  }
}

/** A config value as a fenced JSON block, or `(none)`. */
function shown(value) {
  if (value === null || value === undefined) return '(none)'
  return `\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\``
}

/**
 * The labels of an immediate entry (`via=mention|to`). A message written by a person — their own
 * login, or a bot that carries their accredited personal identity — arrives without urgency: the
 * entry is a `note`. If that person marks the message `kind=urgent`, Board records only their
 * suggestion, `attention=candidate`; the recipient's router or their own config decides, and Board
 * never writes a final priority. A message from a bot that is nobody's person keeps `kind=urgent`,
 * so agent-to-agent urgency is unchanged (design v2, section 2; front #10106).
 */
export function entryLabels({ message, sender, via }) {
  if (!sender) return { via, kind: 'urgent' }
  const suggestion = String(message?.labels?.kind ?? '').toLowerCase() === 'urgent'
  return { via, kind: 'note', ...(suggestion ? { attention: 'candidate' } : {}) }
}

/** The immediate entries: a mention of the person, or a `to` label naming them, as the message arrives. */
export function boardInbox({ people, boardUrl }) {
  const configured = [...people.values()].map((person) => person.name)
  // Source IDs each person already got immediately, so a digest doesn't list them again.
  const delivered = new Map(configured.map((person) => [person, new Set()]))

  /**
   * Who a message names, each once and with why, and the mentions that name nobody: an ambiguous
   * one, or an id or handle prose can't read, so the inbox says the reason instead of an entry.
   */
  function namesOf(message) {
    const named = new Map()
    const refused = []
    const take = (token, via) => {
      const { person, reason, candidates } = resolveMention(token, people)
      if (person) {
        if (!named.has(person)) named.set(person, via)
        return
      }
      if (reason === 'ambiguous' || via === 'to' || /[@:/]/.test(token)) {
        refused.push(`${via === 'to' ? 'to' : '@'}${token}: ${reason}${candidates.length ? ` (${candidates.join(', ')})` : ''}`)
      }
    }
    for (const token of mentionsOf(message.text)) take(token, 'mention')
    for (const token of recipientNames(message.labels)) take(token, 'to')
    return { named, refused }
  }

  async function immediate(app, message) {
    if (!message || message.deleted) return
    // Never the inbox threads themselves.
    if (await inInboxThread(app, message)) return
    // Who sent it, when the sender is a person this board knows: their message suggests, never decides.
    const sender = personOf(message.author, configured)
    const { named, refused } = namesOf(message)
    if (refused.length > 0) log(`${message.id}: no entry for ${refused.join('; ')}`)
    for (const [person, via] of named) {
      // Never the person's own human messages.
      if (writtenByHuman(message, person)) continue
      const root = message.re ? (await app.thread(String(message.re)).catch(() => null))?.message : message
      const text = `${mention(person)} ${contextOf(message, root, message.channel)}\n\n${linkOf(message, boardUrl)}`
      await deliverEntry(app, person, { ...entryLabels({ message, sender, via }), source: message.id, channel: message.channel, text })
        .then(() => delivered.get(person)?.add(String(message.id)))
        .catch((error) => log(`couldn't deliver ${message.id} to ${person}: ${error?.code ?? error?.name ?? 'error'}`))
    }
  }

  const watch = {
    'inbox-now': {
      tail: '',
      run: async ({ event, board: app }) => {
        if (event.type !== 'message.posted') return
        await immediate(app, event.message)
      },
    },
  }
  return { watch, immediate, delivered }
}

/** One digest window for one person: the threads with new relevant messages since `since`. */
async function digestFor(app, person, { since, config, boardUrl, seen, people }) {
  const classes = Array.isArray(config.digest_channels) ? config.digest_channels : DEFAULT_INBOX.digest_channels
  const prefixes = [...new Set(classes.flatMap((name) => CHANNEL_CLASSES[name] ?? []))]
  if (prefixes.length === 0) return null
  const channels = []
  for (const prefix of prefixes) {
    const page = await app.channels({ prefix, limit: 500 }).catch(() => null)
    for (const channel of page?.channels ?? []) if (!channels.includes(channel.path)) channels.push(channel.path)
  }
  const threads = new Map()
  for (const channel of channels) {
    const page = await app.channel(channel).messages({ limit: 500 }).catch(() => null)
    for (const message of page?.messages ?? []) {
      if (message.deleted || new Date(message.createdAt).getTime() <= since) continue
      if (seen?.has(String(message.id))) continue
      if (!authoredBy(message, person) && !mentionsOf(message.text).some((token) => resolveMention(token, people).person === person)) continue
      const root = String(message.re ?? message.id)
      const found = threads.get(root) ?? { root, channel, messages: [], authors: new Set() }
      found.messages.push(message)
      const author = message.author?.handle ?? message.author?.name
      if (author) found.authors.add(author)
      threads.set(root, found)
    }
  }
  if (threads.size === 0) return null
  const lines = []
  for (const found of threads.values()) {
    const view = await app.thread(found.root).catch(() => null)
    const first = found.messages[0]
    const title = String(view?.message?.text ?? first.text).split('\n')[0].trim().slice(0, 80)
    lines.push(`- ${found.channel}${title ? ` («${title}»)` : ''}: ${found.messages.length} new — ${linkOf(first, boardUrl)}`)
  }
  const text = [
    `${mention(person)} digest: ${threads.size} thread${threads.size === 1 ? '' : 's'} with new activity since ${new Date(since).toISOString()}.`,
    '',
    ...lines,
  ].join('\n')
  return { count: threads.size, first: [...threads.values()][0].messages[0], text }
}

/**
 * The digest pass: every person's `digest_every` from their effective `board.inbox`. It runs on a
 * timer inside this server, the way the daily backup does: this deployment is one long-running
 * container (`compose.yaml`, one replica), not serverless functions.
 */
export function startDigest(app, { people, boardUrl, delivered = new Map(), tickMs = TICK_MS, now = () => Date.now(), log: say = log }) {
  const configured = [...people.values()].map((person) => person.name)
  const lastAt = new Map(configured.map((person) => [person, now()]))
  let running = false

  async function tick() {
    if (running) return
    running = true
    try {
      for (const person of configured) {
        const { value } = await effectiveInbox(app, person).catch(() => ({ value: DEFAULT_INBOX }))
        const window = durationOf(value.digest_every)
        if (window === null) continue
        const since = lastAt.get(person) ?? now()
        if (now() - since < (window ?? DEFAULT_DIGEST_MS)) continue
        const digest = await digestFor(app, person, { since, config: value, boardUrl, seen: delivered.get(person), people })
        lastAt.set(person, now())
        if (!digest) continue
        await deliverEntry(app, person, {
          via: 'digest',
          kind: 'note',
          source: `digest-${since}`,
          channel: digest.first.channel,
          text: digest.text,
        }).catch((error) => say(`couldn't send the digest to ${person}: ${error?.code ?? error?.name ?? 'error'}`))
      }
    } finally {
      running = false
    }
  }

  const timer = setInterval(() => void tick(), tickMs)
  timer.unref?.()
  return { tick, stop: () => clearInterval(timer) }
}
