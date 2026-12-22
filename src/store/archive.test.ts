import { describe, expect, it } from 'vitest'
import { DEFAULT_WIP_LIMITS, STORAGE_KEY, useBoardStore, type Task } from './boardStore'

const state = () => useBoardStore.getState()
const task = (id: string, status: Task['status']): Task => ({
  id,
  title: id,
  description: '',
  status,
  createdAt: 1,
  startedAt: null,
  doneAt: status === 'done' ? 2 : null,
  parentId: null,
  priority: null,
})
const ids = (tasks: Task[]) => tasks.map((t) => t.id)

describe('archiveDone', () => {
  it('takes only Done tasks off the board and keeps their data', () => {
    const done = task('b', 'done')
    useBoardStore.setState({ tasks: [task('a', 'todo'), done, task('c', 'doing')] })
    state().archiveDone()
    expect(ids(state().tasks)).toEqual(['a', 'c'])
    expect(state().archived).toEqual([done])
  })

  it('adds to earlier archived tasks, and undo takes back only the last batch in order', () => {
    useBoardStore.setState({ tasks: [task('a', 'done')] })
    state().archiveDone()
    useBoardStore.setState({ tasks: [task('b', 'done'), task('x', 'todo'), task('c', 'done')] })
    state().archiveDone()
    expect(ids(state().archived)).toEqual(['a', 'b', 'c'])
    state().undoArchive()
    expect(ids(state().archived)).toEqual(['a'])
    expect(ids(state().tasks.filter((t) => t.status === 'done'))).toEqual(['b', 'c'])
    state().undoArchive()
    expect(state().tasks).toHaveLength(3)
  })

  it('does nothing when Done is empty', () => {
    useBoardStore.setState({ tasks: [task('a', 'todo')] })
    const before = state()
    state().archiveDone()
    expect(state()).toBe(before)
  })

  it('keeps only the latest action undoable', () => {
    useBoardStore.setState({ tasks: [task('a', 'todo'), task('b', 'done')] })
    state().deleteTask('a')
    state().archiveDone()
    expect(state().lastDeleted).toBeNull()
    useBoardStore.setState({ tasks: [task('c', 'todo')] })
    state().deleteTask('c')
    expect(state().lastArchived).toBeNull()
  })

  it('saves archived tasks but not the undo state', () => {
    useBoardStore.setState({ tasks: [task('a', 'done')] })
    state().archiveDone()
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(saved.version).toBe(9)
    expect(saved.state.archived).toEqual([task('a', 'done')])
    expect(saved.state).not.toHaveProperty('lastArchived')
  })

  it('migrates v4 data with nothing archived', async () => {
    const tasks = [task('a', 'done')]
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ state: { tasks, wipLimits: DEFAULT_WIP_LIMITS }, version: 4 }),
    )
    await useBoardStore.persist.rehydrate()
    expect(state().tasks).toEqual(tasks)
    expect(state().archived).toEqual([])
  })
})

describe('restoreArchived', () => {
  it('puts one task back at the top of Done with its data unchanged', () => {
    useBoardStore.setState({
      tasks: [task('x', 'todo'), task('c', 'done')],
      archived: [task('a', 'done'), task('b', 'done')],
    })
    state().restoreArchived('a')
    expect(state().tasks.filter((t) => t.status === 'done')).toEqual([
      task('a', 'done'),
      task('c', 'done'),
    ])
    expect(ids(state().archived)).toEqual(['b'])
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(ids(saved.state.tasks)).toEqual(['a', 'x', 'c'])
    expect(ids(saved.state.archived)).toEqual(['b'])
  })

  it('cannot be doubled by undoing the archive afterwards', () => {
    useBoardStore.setState({ tasks: [task('a', 'done'), task('b', 'done')] })
    state().archiveDone()
    state().restoreArchived('a')
    state().undoArchive()
    expect(ids(state().tasks)).toEqual(['a'])
    expect(ids(state().archived)).toEqual(['b'])
  })

  it('does nothing for a task that is not archived', () => {
    useBoardStore.setState({ tasks: [task('a', 'done')] })
    const before = state()
    state().restoreArchived('a')
    expect(state()).toBe(before)
  })
})
