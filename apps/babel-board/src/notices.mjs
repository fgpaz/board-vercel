// A sensitive tenant key is one an administrator must see change at once: `config` holds one thread
// per key, and a thread whose root carries `sensitive=true` is one of them. When a message lands in
// such a thread, Board tells every administrator in their own `bots/<admin>` channel, urgent, with
// the key, the value before, the value after, and the message. It posts once per message: the post's
// ID is derived from the message (and the administrator's channel), so a retry adds nothing.

/** `@gabriel`, or the bracketed form for a handle a plain mention can't spell. */
const mention = (handle) => (/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?(?:\/[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)?$/i.test(handle) ? `@${handle}` : `@[${handle}]`)

/** The JSON value a config message carries: its first fenced `json` block, else its own text. */
function valueOf(text) {
  const printed = String(text ?? '')
  const blocks = [...printed.matchAll(/```json[ \t]*\r?\n([\s\S]*?)```/g)].map((match) => match[1].trim())
  if (blocks.length > 0) return { language: 'json', body: blocks[0] }
  if (printed.trim() === '') return null
  return { language: '', body: printed.trim().slice(0, 2000) }
}

const shown = (value) => (value ? `\`\`\`${value.language}\n${value.body}\n\`\`\`` : '(none)')

/** The urgent notice of a sensitive key's change, in each administrator's own channel. */
export function sensitiveNotices({ people }) {
  const admins = [...people.values()].filter((person) => person.admin).map((person) => person.name)
  const log = (text) => process.stderr.write(`[board] notices: ${text}\n`)

  async function notify(app, posted) {
    // The thread's root, and the message just before this one: the key's value as it was.
    const view = await app.thread(String(posted.re ?? posted.id))
    const root = view.message
    if (!root || root.labels?.sensitive !== 'true') return
    const key = root.labels?.key ? `config/${root.labels.key}` : (root.thread ?? `config #${root.id}`)
    const thread = [root, ...view.replies]
    const at = thread.findIndex((message) => String(message.id) === String(posted.id))
    const before = at > 0 ? thread[at - 1] : null
    const text = [
      `Sensitive key ${key} changed in ${root.channel} (thread ${root.id}), message ${posted.id}.`,
      ``,
      `previous:`,
      shown(valueOf(before?.text)),
      ``,
      `new:`,
      shown(valueOf(posted.text)),
    ].join('\n')
    for (const admin of admins) {
      await app.post(`bots/${admin}`, {
        text: `${mention(admin)} ${text}`,
        labels: { kind: 'urgent' },
        id: `sensitive-notice-${posted.id}-${admin}`,
      }).catch((error) => log(`couldn't notify ${admin} of ${posted.id}: ${error?.code ?? error?.name ?? 'error'}`))
    }
  }

  const watch = {
    'config-sensitive': {
      tail: 'config',
      run: async ({ event, board: app }) => {
        if (event.type !== 'message.posted' || !event.message || event.message.channel !== 'config') return
        await notify(app, event.message)
      },
    },
  }
  return { watch }
}
