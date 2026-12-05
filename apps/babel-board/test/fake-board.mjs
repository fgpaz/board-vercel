// A board in memory for the inbox tests: the reads the inbox makes (threads, a thread, channels,
// a channel's messages) and the writes it makes (a root post, a reply), with Board's idempotency
// on a message's `id`.

const DEFAULT_AUTHOR = { kind: 'workflow', handle: 'board@tesla', name: 'board' }

export function fakeBoard({ author = DEFAULT_AUTHOR } = {}) {
  const messages = new Map()
  const byChannel = new Map()
  // Board's `id` on a write is an idempotency key, not the message's ID: a repeat returns the first.
  const idem = new Map()
  let next = 1
  const now = () => new Date(Date.now()).toISOString()

  const add = (message) => {
    messages.set(String(message.id), message)
    const list = byChannel.get(message.channel) ?? []
    list.push(String(message.id))
    byChannel.set(message.channel, list)
    return message
  }

  const actorsById = new Map()
  const board = {
    author,
    messages,
    posts: [],
    /** Who reacted, for the reactions a message carries: `{id, kind, handle}`. */
    actor: (actor) => (actorsById.set(String(actor.id), actor), actor),
    async actors({ id = [] } = {}) {
      return id.map((one) => actorsById.get(String(one))).filter(Boolean)
    },
    async post(channel, options) {
      const existing = options.id !== undefined ? idem.get(options.id) : undefined
      if (existing) return existing
      const id = `m${next++}`
      const message = add({ id, channel, re: null, replyTo: null, thread: String(id), text: options.text, labels: options.labels ?? {}, author: options.author ?? author, createdAt: options.createdAt ?? now(), deleted: false, reactions: options.reactions ?? {}, by: options.by ?? { principal: 'p-board' } })
      if (options.id !== undefined) idem.set(options.id, message)
      board.posts.push({ channel, ...options, id })
      return message
    },
    async reply(rootId, options) {
      const root = messages.get(String(rootId))
      if (!root) throw new Error(`no thread ${rootId}`)
      const existing = options.id !== undefined ? idem.get(options.id) : undefined
      if (existing) return existing
      const id = `m${next++}`
      const message = add({ id, channel: root.channel, re: String(root.id), replyTo: String(root.id), thread: String(root.id), text: options.text, labels: options.labels ?? {}, author: options.author ?? author, createdAt: options.createdAt ?? now(), deleted: false, reactions: options.reactions ?? {}, by: options.by ?? { principal: 'p-board' } })
      if (options.id !== undefined) idem.set(options.id, message)
      board.posts.push({ channel: root.channel, re: root.id, ...options, id })
      return message
    },
    async thread(id) {
      const root = messages.get(String(id))
      if (!root) throw new Error(`no thread ${id}`)
      const replies = [...messages.values()].filter((message) => String(message.re) === String(root.id))
      return { message: root, replies }
    },
    async threads({ channel, label } = {}) {
      const roots = [...messages.values()].filter((message) => message.re === null && (!channel || message.channel === channel))
      const filters = (label ?? []).map((item) => {
        const at = item.indexOf('=')
        return at === -1 ? [item, null] : [item.slice(0, at), item.slice(at + 1).split('|')]
      })
      const matched = roots.filter((root) => filters.every(([key, values]) => (values === null ? root.labels?.[key] !== undefined : values.includes(root.labels?.[key]))))
      return {
        threads: matched.map((root) => {
          const replies = [...messages.values()].filter((message) => String(message.re) === String(root.id))
          return { message: root, replies: replies.length, last: replies.at(-1) ?? null }
        }),
        cursor: '',
        next: null,
      }
    },
    async channels({ prefix = '' } = {}) {
      const paths = [...byChannel.keys()].filter((path) => path.startsWith(prefix)).sort()
      return { channels: paths.map((path) => ({ path, messages: byChannel.get(path).length })), cursor: '', next: null }
    },
    channel(name) {
      return {
        async messages({ limit = 50 } = {}) {
          const list = (byChannel.get(name) ?? []).map((id) => messages.get(id))
          return { messages: list.slice(-limit), cursor: '' }
        },
      }
    },
  }
  return board
}
