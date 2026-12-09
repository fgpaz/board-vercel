import { consumer } from 'experimental-a2/server'
import { boardContract } from '../contract/contract.ts'
import { BOARD_SESSION, type BoardEvent } from '../contract/events.ts'
import type { Message } from '../contract/folds.ts'
import { TABLES_CONSUMER } from '../store/sql.ts'
import type { MessageFilter, MessageTables, Page, ThreadsPage } from '../store/types.ts'
import type { Access } from './access.ts'
import type { BoardSession } from './a2.ts'
import { linkedIds, type Reader } from './feed.ts'
import { waitUntil } from './wait-until.ts'

/** Keeps the tables from the board's log, one event at a time, from the first. */
export function tablesConsumer(tables: MessageTables) {
  return consumer({ contract: boardContract, name: TABLES_CONSUMER, lane: 'tables', backfill: true }).run(async (ctx) => {
    // The tables keep one position, the board session's: another session's indexes would move it.
    if (ctx.session.id !== BOARD_SESSION) return
    await tables.apply(ctx.event as BoardEvent)
  })
}

export type TablesConsumer = ReturnType<typeof tablesConsumer>

/**
 * The board's reads from its tables. A read that names a log index (a message
 * ID is one) waits until the tables have applied it; list reads don't wait, and
 * say which index they reflect.
 */
export function createReads(tables: MessageTables, session: BoardSession, projection: TablesConsumer) {
  /**
   * The first list read on an instance starts the tables catching up, and doesn't wait: after a deploy
   * that adds them, or on a quiet board, nothing else may have yet.
   */
  let catching: Promise<unknown> | null = null
  /**
   * The reader of views whose links point to the board messages `linked`, looked up only for a
   * reader that can't read every channel. A linked message is older than the one linking it, so
   * the tables have it.
   */
  async function readerOf(access: Access, linked: readonly number[]): Promise<Reader> {
    if (access.readsAll) return { access, channelOf: () => undefined }
    const ids = [...new Set(linked)].filter((id) => id > 0)
    const found = ids.length === 0 ? new Map<number, Message>() : await tables.messagesAt(ids, await tables.position())
    return { access, channelOf: (id) => found.get(id)?.channel }
  }
  function catchUp(): void {
    if (catching) return
    catching = session.consume(projection).catch(() => {
      catching = null
    })
    waitUntil(catching)
  }

  /**
   * The tables caught up with the whole log once on this instance. Until then, a read by index waits
   * for all of it: tables rebuilt from the log can be far behind, and a message's later events (an
   * edit, a reaction, a reply) come after its own index. Once caught up, each write applies as it lands.
   */
  let whole: Promise<void> | null = null
  function caughtUp(): Promise<void> {
    whole ??= session.consume(projection).then(
      () => undefined,
      (error: unknown) => {
        whole = null
        throw error
      },
    )
    return whole
  }

  /** `promise`, unless `signal` aborts first: the caller stops waiting, and what it waits for keeps going. */
  function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise
    if (signal.aborted) return Promise.reject(signal.reason)
    return new Promise<T>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
  }

  /** Waits until the tables have applied `index`, or the whole log when it's omitted. */
  async function ensure(index?: number, signal?: AbortSignal): Promise<void> {
    if (index !== undefined) await untilAborted(caughtUp(), signal)
    if (index !== undefined && (await tables.position()) >= index) return
    await session.consume(projection, { ...(index !== undefined ? { through: index } : {}), ...(signal ? { signal } : {}) })
  }

  return {
    tables,
    ensure,
    position: () => tables.position(),
    async message(id: number, signal?: AbortSignal): Promise<Message | null> {
      await ensure(id, signal)
      return tables.message(id)
    },
    /** A thread's root and replies; `cursor` is the index the tables had applied before reading it. */
    async thread(root: number, signal?: AbortSignal): Promise<{ messages: Message[]; cursor: number }> {
      await ensure(root, signal)
      const cursor = await tables.position()
      return { messages: await tables.thread(root), cursor }
    },
    async messagesAt(ids: readonly number[], index: number, signal?: AbortSignal): Promise<Map<number, Message>> {
      await ensure(index, signal)
      return tables.messagesAt(ids, index)
    },
    /** By event ID, as of the whole log: an ID doesn't say how far to wait. */
    async byEventId(eventId: string, signal?: AbortSignal): Promise<Message | null> {
      await ensure(undefined, signal)
      return tables.byEventId(eventId)
    },
    /** The reader of views of `messages`: what a link shows depends on where the message it points to lives. */
    reader: (access: Access, messages: Iterable<Message>): Promise<Reader> => readerOf(access, [...messages].flatMap((message) => linkedIds(message.links))),
    readerOf,
    async messages(filter: MessageFilter, page: Page) {
      catchUp()
      // A reader of no channel: nothing to look for.
      if (filter.channels?.length === 0) return { messages: [], position: await tables.position() }
      return tables.messages(filter, page)
    },
    async threads(filter: MessageFilter, page: ThreadsPage) {
      catchUp()
      if (filter.channels?.length === 0) return { threads: [], position: await tables.position(), ...(page.after === undefined ? { older: null } : {}) }
      return tables.threads(filter, page)
    },
    async roots(filter: MessageFilter, page: Page) {
      catchUp()
      if (filter.channels?.length === 0) return { threads: [], position: await tables.position() }
      return tables.roots(filter, page)
    },
  }
}

export type BoardReads = ReturnType<typeof createReads>

/**
 * The one message a notices canary port may read here, named once when the board is composed: its
 * exact ID, its channel and its `labels.to` destination. Nothing in a request chooses any of them.
 */
export type CanarySelector = {
  /** Board's own message ID, the positive integer `Message.id` carries. */
  messageId: number
  channel: string
  destination: string
}

/**
 * That message as the canary port sees it: its identity, its canary labels and its text, and none
 * of the board's other projection (no author, thread, version, reactions or attachments).
 */
export type CanaryMessage = {
  id: number
  channel: string
  deleted: boolean
  labels: { to: string; kind: string; canary: string }
  text: string
}

/**
 * The canary's read, sealed to `selector`: it takes a signal and never an ID, a channel or a
 * filter, so it can't reach any other message and there is no route to it. It answers only the
 * exact canary message — right ID, channel, `to`, `kind note` and the explicit marker, not
 * deleted — and null for anything else, so the port revalidates one narrow shape.
 */
export type CanaryRead = (signal?: AbortSignal) => Promise<CanaryMessage | null>

export function canaryReader(reads: BoardReads, selector: CanarySelector): CanaryRead {
  const { messageId, channel: canaryChannel, destination } = selector
  return async (signal?: AbortSignal): Promise<CanaryMessage | null> => {
    const message = await reads.message(messageId, signal)
    if (message === null || message.id !== messageId || message.deleted) return null
    if (message.channel !== canaryChannel) return null
    if (message.labels.to !== destination) return null
    if (message.labels.kind !== 'note' || message.labels.canary !== 'notices-v1') return null
    return {
      id: message.id,
      channel: message.channel,
      deleted: false,
      labels: { to: destination, kind: 'note', canary: 'notices-v1' },
      text: message.text,
    }
  }
}
