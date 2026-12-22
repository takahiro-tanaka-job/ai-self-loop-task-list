import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WIP_LIMITS, STORAGE_KEY, useBoardStore, type Status } from './boardStore'

const state = () => useBoardStore.getState()
const task = () => state().tasks[0]
const moveAt = (time: number, status: Status) => {
  vi.setSystemTime(time)
  state().moveTask(task().id, status)
}

describe('recording when work began', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1000 })
    state().addTask('A')
  })
  afterEach(() => vi.useRealTimers())

  it('records the move to Doing and keeps it in Done', () => {
    expect(task().startedAt).toBeNull()
    moveAt(2000, 'doing')
    expect(task().startedAt).toBe(2000)
    moveAt(5000, 'done')
    expect(task()).toMatchObject({ startedAt: 2000, doneAt: 5000 })
  })

  it('keeps the first start when a finished task goes back to Doing', () => {
    moveAt(2000, 'doing')
    moveAt(5000, 'done')
    moveAt(6000, 'doing')
    moveAt(9000, 'done')
    expect(task()).toMatchObject({ startedAt: 2000, doneAt: 9000 })
  })

  it('starts over after going back to To Do', () => {
    moveAt(2000, 'doing')
    moveAt(3000, 'todo')
    expect(task().startedAt).toBeNull()
    moveAt(7000, 'doing')
    expect(task().startedAt).toBe(7000)
  })

  it('stays unknown when the task skips Doing', () => {
    moveAt(2000, 'done')
    expect(task()).toMatchObject({ startedAt: null, doneAt: 2000 })
  })

  it('does not change when reordered within Doing', () => {
    state().addTask('B')
    moveAt(2000, 'doing')
    state().moveTask(state().tasks.find((t) => t.title === 'B')!.id, 'doing')
    vi.setSystemTime(8000)
    state().shiftTask(state().tasks.find((t) => t.title === 'B')!.id, 'up')
    expect(state().tasks.map((t) => [t.title, t.startedAt])).toEqual([
      ['B', 2000],
      ['A', 2000],
    ])
  })
})

it('migrates v6 data with an unknown start, on the board and in the archive', async () => {
  const v6Task = (id: string, status: Status) => ({
    id,
    title: id,
    description: '',
    status,
    createdAt: 1,
    doneAt: status === 'done' ? 2 : null,
    parentId: null,
  })
  const tasks = [v6Task('a', 'doing')]
  const archived = [v6Task('b', 'done')]
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ state: { tasks, archived, wipLimits: DEFAULT_WIP_LIMITS }, version: 6 }),
  )
  await useBoardStore.persist.rehydrate()
  expect(state().tasks).toEqual([{ ...tasks[0], startedAt: null, priority: null }])
  expect(state().archived).toEqual([{ ...archived[0], startedAt: null, priority: null }])
})
