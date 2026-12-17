import { useEffect, useRef, useState } from 'react'
import type { MessageView } from '../../api/routes.ts'
import * as board from './board.ts'
import { Link, pointAt } from './nav.tsx'

/** Cursors advance over raw pages, not the filtered rows shown here. */
export function Objectives() {
  const params = new URLSearchParams(location.search)
  const requested = params.get('goal')
  const root = params.get('scope_root')
  const symbolic = !!requested && /^[A-Z]+[0-9]+$/.test(requested)
  const [channel, setChannel] = useState(params.get('channel') ?? '')
  const [notes, setNotes] = useState<MessageView[]>([])
  const [selected, setSelected] = useState<MessageView | null>(null)
  const [indexed, setIndexed] = useState<{ root: string; key: string } | null>(null)
  const [tasks, setTasks] = useState<MessageView[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [taskCursor, setTaskCursor] = useState<string | null>(null)
  const [error, setError] = useState('')
  const generation = useRef(0)
  useEffect(() => {
    if (!requested || !channel) return
    const run = ++generation.current
    void (async () => {
      try {
        if (symbolic) {
          if (!root) throw new Error('missing root')
          const index = await board.objectiveIndex(channel, root, requested)
          if (!index) throw new Error('unavailable')
          const page = await board.objectiveIndexTasks(channel, root, requested)
          if (!page) throw new Error('unavailable')
          const current = await board.objectiveIndex(channel, root, requested)
          if (!current || current.note.id !== index.note.id || current.note.revision !== index.note.revision || current.root.revision !== index.root.revision) throw new Error('changed')
          if (generation.current !== run) return
          setNotes([index.note]); setSelected(index.note); setIndexed({ root, key: requested })
          setTasks(page.tasks.map((t) => t.message)); setTaskCursor(page.more ? page.cursor : null); setError('')
        } else {
          const note = await board.objectiveGet(channel, requested)
          const page = await board.objectiveTasks(note)
          if (generation.current !== run) return
          setNotes([note]); setSelected(note); setIndexed(null); setTasks(page.tasks.map((t) => t.message))
          setTaskCursor(page.more ? page.cursor : null); setError('')
        }
      } catch {
        if (generation.current === run) setError(symbolic && !root ? 'This symbolic reference is incomplete without an explicit index root.' : 'The exact objective reference is unresolved or unavailable.')
      }
    })()
    return () => { generation.current++ }
  }, [])
  async function load(after?: string) {
    const run = ++generation.current
    if (!after) { setNotes([]); setSelected(null); setIndexed(null); setTasks([]); setCursor(null); setTaskCursor(null) }
    try {
      const page = await board.objectivePage(channel, after)
      if (generation.current !== run) return
      setNotes((old) => after ? [...old, ...page.objectives] : page.objectives)
      setCursor(page.more ? page.cursor : null); setError('')
    } catch { if (generation.current === run) setError('Objectives are unavailable.') }
  }
  async function open(note: MessageView, after?: string, index: { root: string; key: string } | null = null) {
    const run = ++generation.current
    if (!after) { setSelected(null); setIndexed(null); setTasks([]); setTaskCursor(null) }
    try {
      const page = index ? await board.objectiveIndexTasks(channel, index.root, index.key, after) : await board.objectiveTasks(note, after)
      if (!page) throw new Error('unavailable')
      if (generation.current !== run) return
      setSelected(note); setIndexed(index)
      setTasks((old) => after ? [...old, ...page.tasks.map((t) => t.message)] : page.tasks.map((t) => t.message))
      setTaskCursor(page.more ? page.cursor : null); setError('')
    } catch { if (generation.current === run) { setSelected(null); setTasks([]); setTaskCursor(null); setError('The exact objective reference is unresolved or unavailable.') } }
  }
  return <main style={{ padding: 24, overflow: 'auto' }}>
    <h1>Objectives</h1>
    <form onSubmit={(e) => { e.preventDefault(); void load() }}>
      <label>Channel <input value={channel} onChange={(e) => { generation.current++; setChannel(e.target.value); setNotes([]); setSelected(null); setIndexed(null); setTasks([]); setCursor(null); setTaskCursor(null); setError('') }} required /></label>{' '}
      <button type="submit">Load</button>
    </form>
    <p>Scope notes and index roots are read oldest first. Symbolic references without an explicit index root are incomplete; no objective is inferred from prose.</p>
    {error && <p role="alert">{error}</p>}
    <ul>{notes.map((note) => <li key={note.id}>{note.labels.kind === 'note' && note.labels.intake === 'scope' ? <button onClick={() => void open(note, undefined, selected?.id === note.id ? indexed : null)}>{note.text.split('\n')[0] || `#${note.id}`}</button> : <span>Index root: {note.text.split('\n')[0] || `#${note.id}`}</span>} #{note.id} <button onClick={() => pointAt(note.re ?? note.id, note.channel, note.id)}>Open note</button></li>)}</ul>
    {cursor && <button onClick={() => void load(cursor)}>Next message page</button>}
    {selected && <section><h2>Tasks for {indexed ? indexed.key : `#${selected.id}`}</h2><p>Exact references only. An empty page does not prove there are no later tasks.</p>
      <ul>{tasks.map((task) => <li key={task.id}><Link to={`/c/${encodeURIComponent(task.channel)}?thread=${encodeURIComponent(task.id)}`}>{task.text.split('\n')[0] || `#${task.id}`}</Link> — {task.task?.state}</li>)}</ul>
      {taskCursor && <button onClick={() => void open(selected, taskCursor, indexed)}>Next task page</button>}
    </section>}
  </main>
}
