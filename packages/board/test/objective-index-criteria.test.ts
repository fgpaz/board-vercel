import { expect, it } from 'vitest'
import { createBoardClient } from '../src/client/client.ts'
import { testBoard, BOARD_URL, personToken } from './harness.ts'

it('discovers exact indexed criteria and navigates an uncovered one through native pages', async () => {
  const server = testBoard()
  const api = createBoardClient({ url: BOARD_URL, token: () => personToken('u_ada'), fetch: (input, init) => server.fetch(new Request(input, init)) })
  const channel = 'project/criteria'
  const root = await api.post(channel, 'project')
  const previous = await api.reply(root.id, 'history')
  const note = await api.reply(root.id, { text: [
    'CO999 is only prose.',
    '- **CO1 · Open.** Case: CO999 is prose.',
    '- **CO2 · Uncovered.** No task.',
    '- **CO10 · Other.**',
    '- **CO3 · Duplicate.**',
    '- **CO3 · Duplicate again.**',
    '- **XX4 · Wrong prefix.**',
    '> - **CO4 · Quoted.**',
    '```markdown',
    '- **CO5 · Fenced.**',
    '```',
    '    - **CO6 · Indented code.**',
  ].join('\n'), labels: { kind: 'note', scope: 'CO', scope_front: root.id } })
  await api.label(root.id, { set: { scope_index: `CO:${previous.id}:${note.id}:${note.revision}` } })
  await api.tasks.create(channel, { text: 'unrelated', labels: { goal: 'CO10', scope_root: root.id } })
  await api.tasks.create(channel, { text: 'missing root', labels: { goal: 'CO1' } })
  const { task } = await api.tasks.create(channel, { text: 'one', labels: { goal: 'CO1,CO10', scope_root: root.id } })
  await api.tasks.create(channel, { text: 'orphan', labels: { goal: 'CO999', scope_root: root.id } })

  const listing = await api.objectives.list(channel, { limit: 100 })
  expect(listing.objectives.some((item) => item.id === root.id)).toBe(true)
  const index = await api.objectives.indexCriteria(channel, root.id)
  expect(index?.criteria.map((item) => item.key)).toEqual(['CO1', 'CO2', 'CO10'])
  for (const key of ['CO3', 'CO4', 'CO5', 'CO6', 'CO999', 'XX4']) {
    expect(await api.objectives.index(channel, root.id, key)).toBeNull()
    expect(await api.objectives.indexTasks(channel, root.id, key)).toBeNull()
  }
  expect(await api.objectives.index('project/elsewhere', root.id, 'CO1')).toBeNull()
  expect((await api.objectives.indexTasks(channel, root.id, 'CO1', { state: 'all' }))?.tasks.map((item) => item.message.id)).toEqual([task.id])
  const uncovered = index!.criteria.find((item) => item.key === 'CO2')!
  let after: string | undefined
  const tasks: string[] = []
  let exhausted = false
  for (let i = 0; i < 20; i++) {
    const page = await api.objectives.indexTasks(channel, root.id, uncovered.key, { state: 'all', limit: 1, after }, uncovered.anchor)
    expect(page).not.toBeNull()
    tasks.push(...page!.tasks.map((item) => item.message.id))
    if (!page!.more) { exhausted = true; break }
    expect(page!.cursor).not.toBe(after)
    after = page!.cursor
  }
  expect(exhausted).toBe(true)
  expect(tasks).toEqual([])
  await api.label(root.id, { set: { scope_index: `CO:${previous.id}:${note.id}:999999` } })
  expect(await api.objectives.indexTasks(channel, root.id, uncovered.key, { state: 'all', after }, uncovered.anchor)).toBeNull()
}, 20000)
