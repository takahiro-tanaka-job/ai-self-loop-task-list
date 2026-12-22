import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'
import { menuButton } from '../test-utils'
import { UNDO_TIMEOUT_MS } from './UndoToast'

describe('UndoToast', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useBoardStore.getState().addTask('消すタスク')
    render(<App />)
    fireEvent.click(menuButton('消すタスク'))
    fireEvent.click(screen.getByRole('menuitem', { name: '「消すタスク」を削除' }))
  })
  afterEach(() => vi.useRealTimers())

  it('announces the deletion with an undo button', () => {
    expect(screen.getByRole('status', { name: '通知' })).toHaveTextContent('「消すタスク」を削除しました')
    expect(screen.getByRole('button', { name: '元に戻す' })).toBeInTheDocument()
  })

  it('brings the task back on undo', () => {
    fireEvent.click(screen.getByRole('button', { name: '元に戻す' }))
    expect(screen.getByTestId('column-todo')).toHaveTextContent('消すタスク')
    expect(screen.queryByRole('button', { name: '元に戻す' })).not.toBeInTheDocument()
  })

  it('disappears after the timeout', () => {
    act(() => vi.advanceTimersByTime(UNDO_TIMEOUT_MS - 1))
    expect(screen.getByRole('button', { name: '元に戻す' })).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.queryByRole('button', { name: '元に戻す' })).not.toBeInTheDocument()
    expect(useBoardStore.getState().lastDeleted).toBeNull()
  })
})
