import { useState } from 'react'
import type { MessageView } from '../../api/routes.ts'
import * as board from './board.ts'
import { Link, pointAt } from './nav.tsx'

/** Each read is bounded; the cursor belongs to the unfiltered native page. */
export function Objectives() {
  const [channel, setChannel] = useState(() => new URLSearchParams(location.search).get('channel') ?? '')
  const requested = new URLSearchParams(location.search).get('goal')
  const [notes, setNotes] = useState<MessageView[]>([])
  const [selected, setSelected] = useState<MessageView | null>(null)
  const [tasks, setTasks] = useState<MessageView[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [taskCursor, setTaskCursor] = useState<string | null>(null)
  const [error, setError] = useState('')
  async function load(after?: string) {
    try {
      const page = await board.objectivePage(channel, after)
      setNotes((old) => after ? [...old, ...page.objectives] : page.objectives)
      setCursor(page.messages.length === 100 ? page.cursor : null)
      setSelected(null); setTasks([]); setError('')
    } catch (e) { setError(String(e)) }
  }
  async function open(note: MessageView, after?: string) {
    try {
      const page = await board.objectiveTasks(note, after)
      setSelected(note)
      setTasks((old) => after ? [...old, ...page.tasks.map((t) => t.message)] : page.tasks.map((t) => t.message))
      // Filtered pages may be empty; the native cursor must remain usable.
      setTaskCursor(page.scanned === 100 ? page.cursor : null)
      setError('')
    } catch (e) { setError(String(e)) }
  }
  return <main style={{ padding: 24, overflow: 'auto' }}>
    <h1>Objectives</h1>
    <form onSubmit={(e) => { e.preventDefault(); void load() }}>
      <label>Channel <input value={channel} onChange={(e) => setChannel(e.target.value)} required /></label>{' '}
      <button type="submit">Load</button>
    </form>
    <p>Native scope notes from the latest message page. Older messages are not included. Legacy indexes are unresolved.</p>
    {requested && <p>Requested goal #{requested}: load the channel to look for it. References are not verified until the note is found.</p>}
    {error && <p role="alert">{error}</p>}
    <ul>{notes.map((note) => <li key={note.id}><button onClick={() => void open(note)}>{note.text.split('\n')[0] || `#${note.id}`}</button> #{note.id} <button onClick={() => pointAt(note.re ?? note.id, note.channel, note.id)}>Open note</button></li>)}</ul>
    {cursor && <button onClick={() => void load(cursor)}>Read later messages</button>}
    {selected && <section><h2>Tasks for #{selected.id}</h2><p>Direct exact goal references only. Legacy associations are unresolved; an empty page does not prove no tasks exist.</p>
      <ul>{tasks.map((task) => <li key={task.id}><Link to={`/c/${encodeURIComponent(task.channel)}?thread=${encodeURIComponent(task.id)}`}>{task.text.split('\n')[0] || `#${task.id}`}</Link> — {task.task?.state}</li>)}</ul>
      {taskCursor && <button onClick={() => void open(selected, taskCursor)}>Next task page</button>}
    </section>}
  </main>
}
