import { describe, expect, it } from 'vitest'
import { STORAGE_KEY, useBoardStore } from './boardStore'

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
})
