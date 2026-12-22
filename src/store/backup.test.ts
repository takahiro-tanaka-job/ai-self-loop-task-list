import { describe, expect, it } from 'vitest'
import { backupFileName, parseBackup, serializeBoard } from './backup'
import { BOARD_VERSION, DEFAULT_WIP_LIMITS, type PersistedState, type Task } from './boardStore'

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status: 'todo',
  createdAt: 1,
  startedAt: null,
  doneAt: null,
  parentId: null,
  priority: null,
  ...over,
})
const board: PersistedState = {
  tasks: [task('1', { description: 'メモ', priority: 'high' }), task('2', { status: 'done', startedAt: 3, doneAt: 5 })],
  archived: [task('3', { status: 'done', doneAt: 9 })],
  wipLimits: { todo: null, doing: 2 },
  stalledAfterDays: 5,
}
const file = (state: unknown, version: unknown = BOARD_VERSION) => JSON.stringify({ version, state })

describe('serializeBoard', () => {
  it('writes the version and only the saved data, and reads back the same board', () => {
    const text = serializeBoard({ ...board, query: '検索' } as PersistedState)
    expect(JSON.parse(text)).toEqual({ version: BOARD_VERSION, state: board })
    expect(parseBackup(text)).toEqual({ ok: true, board })
  })

  it('names the file by local date', () => {
    expect(backupFileName(new Date(2026, 0, 5))).toBe('kanban-2026-01-05.json')
  })
})

describe('parseBackup', () => {
  it('migrates data from every older version', () => {
    const v1 = { id: 'a', title: '旧', status: 'done', createdAt: 1 }
    const v3 = { ...v1, description: '説明' }
    const v4 = { ...v3, doneAt: 7 }
    const wipLimits = { todo: 3, doing: null }
    expect(parseBackup(file({ tasks: [v1] }, 1))).toEqual({
      ok: true,
      board: {
        tasks: [{ ...v1, description: '', startedAt: null, doneAt: null, parentId: null, priority: null }],
        archived: [],
        wipLimits: DEFAULT_WIP_LIMITS,
        stalledAfterDays: 3,
      },
    })
    expect(parseBackup(file({ tasks: [v1], wipLimits }, 2))).toMatchObject({
      board: { tasks: [{ description: '', doneAt: null }], archived: [], wipLimits },
    })
    expect(parseBackup(file({ tasks: [v3], wipLimits }, 3))).toMatchObject({
      board: { tasks: [{ description: '説明', doneAt: null }], archived: [] },
    })
    expect(parseBackup(file({ tasks: [v4], wipLimits }, 4))).toMatchObject({
      board: { tasks: [v4], archived: [] },
    })
  })

  it('reads a version 8 file as 3 days until a card is stalled', () => {
    const { stalledAfterDays: _, ...v8 } = board
    expect(parseBackup(file(v8, 8))).toEqual({ ok: true, board: { ...board, stalledAfterDays: 3 } })
  })

  it('keeps "never stalled"', () => {
    const never = { ...board, stalledAfterDays: null }
    expect(parseBackup(serializeBoard(never))).toEqual({ ok: true, board: never })
  })

  it('rejects a file from a newer version', () => {
    expect(parseBackup(file(board, BOARD_VERSION + 1))).toMatchObject({
      ok: false,
      error: expect.stringContaining('新しい版'),
    })
  })

  it.each([
    ['text that is not JSON', 'こんにちは'],
    ['an empty file', ''],
    ['JSON of another kind', '[1, 2]'],
    ['no version', JSON.stringify({ state: board })],
    ['no state', JSON.stringify({ version: 5 })],
    ['broken old data', file({ tasks: [null] }, 1)],
    ['tasks that are not a list', file({ ...board, tasks: {} })],
    ['no archive', file({ tasks: [], wipLimits: DEFAULT_WIP_LIMITS, stalledAfterDays: 3 })],
    ['an unknown status', file({ ...board, tasks: [{ ...task('1'), status: 'later' }] })],
    ['an empty title', file({ ...board, tasks: [task('1', { title: ' ' })] })],
    ['a wrong date', file({ ...board, tasks: [{ ...task('1'), createdAt: '昨日' }] })],
    ['a wrong start date', file({ ...board, tasks: [{ ...task('1'), startedAt: '昨日' }] })],
    ['an unknown priority', file({ ...board, tasks: [{ ...task('1'), priority: 'urgent' }] })],
    ['a repeated id', file({ ...board, tasks: [task('3')] })],
    ['an archived task that is not Done', file({ ...board, archived: [task('9')] })],
    ['an invalid WIP limit', file({ ...board, wipLimits: { todo: 0, doing: null } })],
    ['an invalid number of stalled days', file({ ...board, stalledAfterDays: 0 })],
    ['no stalled days', file({ ...board, stalledAfterDays: undefined })],
  ])('rejects %s', (_, text) => {
    expect(parseBackup(text)).toMatchObject({ ok: false, error: expect.stringContaining('壊れて') })
  })
})
