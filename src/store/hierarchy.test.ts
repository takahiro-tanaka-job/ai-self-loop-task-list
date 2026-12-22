import { describe, expect, it } from 'vitest'
import { parseBackup, serializeBoard } from './backup'
import { DEFAULT_WIP_LIMITS, STORAGE_KEY, useBoardStore, type Task } from './boardStore'
import { buildHierarchy, countProgress, hasValidParents, type TaskNode } from './hierarchy'

const state = () => useBoardStore.getState()
const task = (id: string, parentId: string | null = null, over: Partial<Task> = {}): Task => ({
  id,
  title: id,
  description: '',
  status: 'todo',
  createdAt: 1,
  startedAt: null,
  doneAt: null,
  parentId,
  priority: null,
  ...over,
})
const done = { status: 'done', doneAt: 2 } as const
type Shape = { [id: string]: Shape }
const shape = (nodes: TaskNode[]): Shape =>
  Object.fromEntries(nodes.map((n) => [n.task.id, shape(n.children)]))
const parentOf = (id: string) =>
  [...state().tasks, ...state().archived].find((t) => t.id === id)?.parentId

describe('buildHierarchy', () => {
  it('nests every level and lists ancestors from the top', () => {
    const tasks = [task('a'), task('b', 'a'), task('c', 'b'), task('d', 'c'), task('e', 'a')]
    const { subtreeOf, ancestorsOf } = buildHierarchy(tasks, [])
    expect(shape(subtreeOf('a'))).toEqual({ b: { c: { d: {} } }, e: {} })
    expect(ancestorsOf(tasks[3]).map((t) => t.id)).toEqual(['a', 'b', 'c'])
    expect(ancestorsOf(tasks[0])).toEqual([])
  })

  it('keeps creation order when cards move, and includes archived subtasks', () => {
    const tasks = [task('c', 'a', { createdAt: 3 }), task('a'), task('b', 'a', { createdAt: 2 })]
    const archived = [task('d', 'a', { ...done, createdAt: 4 })]
    const nodes = buildHierarchy(tasks, archived).subtreeOf('a')
    expect(nodes.map((n) => [n.task.id, n.archived])).toEqual([
      ['b', false],
      ['c', false],
      ['d', true],
    ])
    expect(countProgress(nodes)).toEqual({ done: 1, total: 3 })
  })
})

describe('subtasks in the store', () => {
  it('adds a subtask to To Do under a task in any column', () => {
    useBoardStore.setState({ tasks: [task('a', null, done)] })
    state().addTask(' 子 ', 'a')
    expect(state().tasks[1]).toMatchObject({ title: '子', status: 'todo', parentId: 'a' })
    expect(state().tasks[0].status).toBe('done')
  })

  it('moves subtasks up one level when their parent is deleted, and undo puts them back', () => {
    useBoardStore.setState({
      tasks: [task('a'), task('b', 'a'), task('c', 'b'), task('d', 'c')],
      archived: [task('e', 'b', done)],
    })
    const before = { tasks: state().tasks, archived: state().archived }
    state().deleteTask('b')
    expect([parentOf('c'), parentOf('d'), parentOf('e')]).toEqual(['a', 'c', 'a'])
    state().undoDelete()
    expect({ tasks: state().tasks, archived: state().archived }).toEqual(before)
  })

  it('moves subtasks to the top when a top-level task is deleted', () => {
    useBoardStore.setState({ tasks: [task('a'), task('b', 'a')] })
    state().deleteTask('a')
    expect(parentOf('b')).toBeNull()
  })

  it('keeps the hierarchy when moving and archiving', () => {
    useBoardStore.setState({ tasks: [task('a'), task('b', 'a')] })
    state().moveTask('a', 'done')
    expect(state().tasks.find((t) => t.id === 'b')).toMatchObject({ status: 'todo', parentId: 'a' })
    state().archiveDone()
    expect(parentOf('b')).toBe('a')
  })

  it('migrates v5 data with every task at the top', async () => {
    const { parentId: _a, ...onBoard } = task('a')
    const { parentId: _b, ...archived } = task('b', null, done)
    const v5 = { tasks: [onBoard], archived: [archived], wipLimits: DEFAULT_WIP_LIMITS }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: v5, version: 5 }))
    await useBoardStore.persist.rehydrate()
    expect(state().tasks).toEqual([task('a')])
    expect(state().archived).toEqual([task('b', null, done)])
    expect(parseBackup(JSON.stringify({ state: v5, version: 5 }))).toMatchObject({ ok: true })
  })
})

describe('hierarchy in backup files', () => {
  const board = (tasks: Task[]) => ({
    tasks,
    archived: [task('z', null, done)],
    wipLimits: DEFAULT_WIP_LIMITS,
    stalledAfterDays: 3,
  })

  it('reads back the hierarchy, including archived parents', () => {
    const saved = board([task('b', 'a'), task('a', 'z')])
    expect(parseBackup(serializeBoard(saved))).toEqual({ ok: true, board: saved })
  })

  it.each([
    ['a missing parent', [task('a', 'none')]],
    ['a task that is its own parent', [task('a', 'a')]],
    ['a loop', [task('a', 'b'), task('b', 'c'), task('c', 'a')]],
  ])('rejects %s', (_, tasks) => {
    expect(hasValidParents(tasks)).toBe(false)
    expect(parseBackup(serializeBoard(board(tasks)))).toMatchObject({ ok: false })
  })
})
