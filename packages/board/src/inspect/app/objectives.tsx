import { useEffect, useRef, useState } from 'react'
import type { MessageView } from '../../api/routes.ts'
import * as board from './board.ts'
import { Link, pointAt } from './nav.tsx'

/** Cursors advance over raw pages, not the filtered rows shown here. */
export function Objectives() {
  const params = new URLSearchParams(location.search)
  const requested = params.get('goal')
  const [channel, setChannel] = useState(params.get('channel') ?? '')
  const [notes, setNotes] = useState<MessageView[]>([])
  const [selected, setSelected] = useState<MessageView | null>(null)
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
        const note = await board.objectiveGet(channel, requested)
        const page = await board.objectiveTasks(note)
        if (generation.current !== run) return
        setNotes([note]); setSelected(note); setTasks(page.tasks.map((t) => t.message))
        setTaskCursor(page.more ? page.cursor : null); setError('')
      } catch {
        if (generation.current === run) setError('The exact objective reference is unresolved or unavailable.')
      }
    })()
    return () => { generation.current++ }
  }, [])
  async function load(after?: string) {
    const run = ++generation.current
    if (!after) { setNotes([]); setSelected(null); setTasks([]); setCursor(null); setTaskCursor(null) }
    try {
      const page = await board.objectivePage(channel, after)
      if (generation.current !== run) return
      setNotes((old) => after ? [...old, ...page.objectives] : page.objectives)
      setCursor(page.more ? page.cursor : null); setError('')
    } catch (e) { if (generation.current === run) setError(String(e)) }
  }
  async function open(note: MessageView, after?: string) {
    const run = ++generation.current
    if (!after) { setSelected(null); setTasks([]); setTaskCursor(null) }
    try {
      const page = await board.objectiveTasks(note, after)
      if (generation.current !== run) return
      setSelected(note)
      setTasks((old) => after ? [...old, ...page.tasks.map((t) => t.message)] : page.tasks.map((t) => t.message))
      setTaskCursor(page.more ? page.cursor : null); setError('')
    } catch (e) { if (generation.current === run) setError(String(e)) }
  }
  return <main style={{ padding: 24, overflow: 'auto' }}>
    <h1>Objectives</h1>
    <form onSubmit={(e) => { e.preventDefault(); void load() }}>
      <label>Channel <input value={channel} onChange={(e) => { generation.current++; setChannel(e.target.value); setNotes([]); setSelected(null); setTasks([]); setCursor(null); setTaskCursor(null); setError('') }} required /></label>{' '}
      <button type="submit">Load</button>
    </form>
    <p>Scope notes are read oldest first. Legacy index references are unresolved; no objective is inferred from prose.</p>
    {error && <p role="alert">{error}</p>}
    <ul>{notes.map((note) => <li key={note.id}><button onClick={() => void open(note)}>{note.text.split('\n')[0] || `#${note.id}`}</button> #{note.id} <button onClick={() => pointAt(note.re ?? note.id, note.channel, note.id)}>Open note</button></li>)}</ul>
    {cursor && <button onClick={() => void load(cursor)}>Next message page</button>}
    {selected && <section><h2>Tasks for #{selected.id}</h2><p>Direct exact goal references only. An empty page does not prove there are no later tasks.</p>
      <ul>{tasks.map((task) => <li key={task.id}><Link to={`/c/${encodeURIComponent(task.channel)}?thread=${encodeURIComponent(task.id)}`}>{task.text.split('\n')[0] || `#${task.id}`}</Link> — {task.task?.state}</li>)}</ul>
      {taskCursor && <button onClick={() => void open(selected, taskCursor)}>Next task page</button>}
    </section>}
  </main>
}
