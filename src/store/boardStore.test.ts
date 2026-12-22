import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_WIP_LIMITS, STORAGE_KEY, isOverWipLimit, useBoardStore, type Status } from './boardStore'

const state = () => useBoardStore.getState()

describe('boardStore', () => {
  it('adds a trimmed task to To Do', () => {
    state().addTask('  書類を書く  ')
    expect(state().tasks).toHaveLength(1)
    expect(state().tasks[0]).toMatchObject({ title: '書類を書く', status: 'todo' })
  })

  it('ignores blank titles', () => {
    state().addTask('   ')
    expect(state().tasks).toHaveLength(0)
  })

  it('moves and deletes a task', () => {
    state().addTask('A')
    const id = state().tasks[0].id
    state().moveTask(id, 'doing')
    expect(state().tasks[0].status).toBe('doing')
    state().deleteTask(id)
    expect(state().tasks).toHaveLength(0)
  })

  it('persists tasks to localStorage', () => {
    state().addTask('保存される')
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    expect(saved.state.tasks[0].title).toBe('保存される')
  })

  it('renames a task with a trimmed title', () => {
    state().addTask('古いタイトル')
    const id = state().tasks[0].id
    state().renameTask(id, '  新しいタイトル  ')
    expect(state().tasks[0].title).toBe('新しいタイトル')
  })

  it('ignores a blank rename', () => {
    state().addTask('そのまま')
    const id = state().tasks[0].id
    state().renameTask(id, '   ')
    expect(state().tasks[0].title).toBe('そのまま')
  })
})

describe('WIP limits', () => {
  it('sets and clears a WIP limit', () => {
    state().setWipLimit('doing', 3)
    expect(state().wipLimits.doing).toBe(3)
    state().setWipLimit('doing', null)
    expect(state().wipLimits.doing).toBeNull()
  })

  it('rejects zero, negative and fractional limits', () => {
    state().setWipLimit('doing', 2)
    for (const bad of [0, -1, 1.5, Number.NaN]) state().setWipLimit('doing', bad)
    expect(state().wipLimits.doing).toBe(2)
  })

  it('is over the limit only when the count exceeds it', () => {
    expect(isOverWipLimit(3, 3)).toBe(false)
    expect(isOverWipLimit(4, 3)).toBe(true)
    expect(isOverWipLimit(100, null)).toBe(false)
  })

  it('migrates v1 data without losing tasks', async () => {
    const task = { id: 'a', title: '旧データ', status: 'doing', createdAt: 1 }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { tasks: [task] }, version: 1 }))
    await useBoardStore.persist.rehydrate()
    expect(state().tasks).toEqual([{ ...task, description: '', startedAt: null, doneAt: null, parentId: null, priority: null }])
    expect(state().wipLimits).toEqual(DEFAULT_WIP_LIMITS)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).version).toBe(8)
  })
})

describe('descriptions', () => {
  it('starts empty and saves a trimmed description', () => {
    state().addTask('説明つき')
    const id = state().tasks[0].id
    expect(state().tasks[0].description).toBe('')
    state().setDescription(id, '  完了条件：テストが通る  ')
    expect(state().tasks[0].description).toBe('完了条件：テストが通る')
  })

  it('migrates v2 data by adding empty descriptions', async () => {
    const task = { id: 'b', title: 'v2のタスク', status: 'todo', createdAt: 1 }
    const wipLimits = { todo: null, doing: 2 }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { tasks: [task], wipLimits }, version: 2 }))
    await useBoardStore.persist.rehydrate()
    expect(state().tasks).toEqual([{ ...task, description: '', startedAt: null, doneAt: null, parentId: null, priority: null }])
    expect(state().wipLimits).toEqual(wipLimits)
  })
})

describe('undo delete', () => {
  const titles = () => state().tasks.map((t) => t.title)

  it('restores a deleted task at its original position', () => {
    for (const t of ['A', 'B', 'C']) state().addTask(t)
    state().deleteTask(state().tasks[1].id)
    expect(titles()).toEqual(['A', 'C'])
    expect(state().lastDeleted?.task.title).toBe('B')
    state().undoDelete()
    expect(titles()).toEqual(['A', 'B', 'C'])
    expect(state().lastDeleted).toBeNull()
  })

  it('only undoes the most recent delete', () => {
    for (const t of ['A', 'B']) state().addTask(t)
    state().deleteTask(state().tasks[0].id)
    state().deleteTask(state().tasks[0].id)
    state().undoDelete()
    expect(titles()).toEqual(['B'])
  })

  it('does not save the undo state to localStorage', () => {
    state().addTask('A')
    state().deleteTask(state().tasks[0].id)
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(saved.state).not.toHaveProperty('lastDeleted')
    expect(saved.version).toBe(8)
  })
})

describe('lead time tracking', () => {
  it('records doneAt when a task enters Done and clears it when it leaves', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    state().addTask('A')
    const id = state().tasks[0].id
    vi.setSystemTime(5_000)
    state().moveTask(id, 'done')
    expect(state().tasks[0].doneAt).toBe(5_000)
    state().moveTask(id, 'doing')
    expect(state().tasks[0].doneAt).toBeNull()
    vi.useRealTimers()
  })

  it('keeps doneAt when moved to the same column', () => {
    state().addTask('A')
    const id = state().tasks[0].id
    state().moveTask(id, 'done')
    const doneAt = state().tasks[0].doneAt
    state().moveTask(id, 'done')
    expect(state().tasks[0].doneAt).toBe(doneAt)
  })

  it('migrates v3 data with unknown completion time', async () => {
    const task = { id: 'c', title: 'v3', description: '', status: 'done', createdAt: 1 }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ state: { tasks: [task], wipLimits: DEFAULT_WIP_LIMITS }, version: 3 }),
    )
    await useBoardStore.persist.rehydrate()
    expect(state().tasks).toEqual([{ ...task, startedAt: null, doneAt: null, parentId: null, priority: null }])
  })
})

describe('task order', () => {
  const add = (...titles: string[]) => titles.forEach((t) => state().addTask(t))
  const idOf = (title: string) => state().tasks.find((t) => t.title === title)!.id
  const column = (status: Status) =>
    state()
      .tasks.filter((t) => t.status === status)
      .map((t) => t.title)

  it('places a task before another one or at the end of its column', () => {
    add('A', 'B', 'C')
    state().placeTask(idOf('C'), 'todo', idOf('A'))
    expect(column('todo')).toEqual(['C', 'A', 'B'])
    state().placeTask(idOf('C'), 'todo', null)
    expect(column('todo')).toEqual(['A', 'B', 'C'])
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    expect(saved.state.tasks.map((t: { title: string }) => t.title)).toEqual(['A', 'B', 'C'])
  })

  it('places a task between cards of another column', () => {
    add('A', 'B', 'C')
    state().moveTask(idOf('A'), 'doing')
    state().moveTask(idOf('B'), 'doing')
    state().placeTask(idOf('C'), 'doing', idOf('B'))
    expect(column('doing')).toEqual(['A', 'C', 'B'])
    expect(column('todo')).toEqual([])
  })

  it('changes nothing when dropped on its current position or when the task is unknown', () => {
    add('A', 'B')
    const before = state().tasks
    state().placeTask(idOf('A'), 'todo', idOf('A'))
    state().placeTask(idOf('A'), 'todo', idOf('B'))
    state().placeTask(idOf('B'), 'todo', null)
    state().placeTask('unknown', 'doing', null)
    expect(state().tasks).toBe(before)
  })

  it('shifts one step within the column, skipping tasks of other columns', () => {
    add('A', 'other', 'B', 'C')
    state().placeTask(idOf('other'), 'doing', idOf('B'))
    state().shiftTask(idOf('A'), 'down')
    expect(column('todo')).toEqual(['B', 'A', 'C'])
    state().shiftTask(idOf('C'), 'up')
    expect(column('todo')).toEqual(['B', 'C', 'A'])
  })

  it('does not shift past the ends of the column', () => {
    add('A', 'B')
    const before = state().tasks
    state().shiftTask(idOf('A'), 'up')
    state().shiftTask(idOf('B'), 'down')
    expect(state().tasks).toBe(before)
  })

  it('moves to the end of another column', () => {
    add('A', 'B', 'C')
    state().moveTask(idOf('C'), 'doing')
    state().moveTask(idOf('A'), 'doing')
    expect(column('doing')).toEqual(['C', 'A'])
  })

  it('keeps the completion time when reordered in Done', () => {
    add('A', 'B')
    vi.useFakeTimers({ now: 1000 })
    state().moveTask(idOf('A'), 'done')
    state().moveTask(idOf('B'), 'done')
    vi.setSystemTime(9000)
    state().shiftTask(idOf('B'), 'up')
    vi.useRealTimers()
    expect(column('done')).toEqual(['B', 'A'])
    expect(state().tasks.map((t) => t.doneAt)).toEqual([1000, 1000])
  })
})
