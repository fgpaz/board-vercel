// A sensitive tenant key is one an administrator must see change at once: `config` holds one thread
// per key, and a thread whose root carries `sensitive=true` is one of them. When a message lands in
// such a thread, Board adds an urgent entry to every administrator's inbox (`via=sensitive`, the
// contract's section 4), with the key, the value before, the value after, and the message. The
// entry's ID is derived from the message and the administrator, so a retry adds nothing.

import { deliverEntry, sensitiveEntry, valueOf } from './inbox.mjs'

/** The urgent notice of a sensitive key's change, in each administrator's inbox. */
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
    const before = at > 0 ? valueOf(thread[at - 1]?.text) : null
    const after = valueOf(posted.text)
    for (const admin of admins) {
      await deliverEntry(app, admin, sensitiveEntry({
        admin,
        key,
        channel: root.channel,
        thread: root.id,
        before,
        after,
        message: posted.id,
      })).catch((error) => log(`couldn't notify ${admin} of ${posted.id}: ${error?.code ?? error?.name ?? 'error'}`))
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
