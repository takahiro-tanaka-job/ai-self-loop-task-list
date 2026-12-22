import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Status, type Task } from '../store/boardStore'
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

describe('focus after undo', () => {
  const task = (id: string, status: Status = 'todo'): Task => ({
    id,
    title: `タスク${id}`,
    description: '',
    status,
    createdAt: 0,
    startedAt: null,
    doneAt: status === 'done' ? 1 : null,
    parentId: null,
    priority: null,
  })
  const undo = async () => {
    const button = screen.getByRole('button', { name: '元に戻す' })
    button.focus()
    await userEvent.keyboard('{Enter}')
    expect(button).not.toBeInTheDocument()
  }
  const searchBox = () => screen.getByLabelText('タスクを検索')
  const { deleteTask, archiveDone, setQuery } = useBoardStore.getState()

  afterEach(() => {
    window.location.hash = ''
  })

  it('moves to the menu button of the card that came back', async () => {
    useBoardStore.setState({ tasks: [task('1'), task('2'), task('3')] })
    render(<App />)
    act(() => deleteTask('2'))
    await undo()
    expect(menuButton('タスク2')).toHaveFocus()
  })

  it('moves to the archive button after an archive is undone', async () => {
    useBoardStore.setState({ tasks: [task('1', 'done'), task('2', 'done')] })
    render(<App />)
    act(() => archiveDone())
    await undo()
    expect(screen.getByRole('button', { name: 'Doneのタスクをすべてアーカイブ' })).toHaveFocus()
  })

  it('moves to the row of the task in the list view', async () => {
    window.location.hash = '#list'
    useBoardStore.setState({ tasks: [task('1'), task('2'), task('3', 'done')] })
    render(<App />)
    act(() => deleteTask('2'))
    await undo()
    expect(screen.getByRole('treeitem', { name: /タスク2/ })).toHaveFocus()

    act(() => archiveDone())
    await undo()
    expect(screen.getByRole('treeitem', { name: /タスク3/ })).toHaveFocus()
  })

  it('moves to the search box when the search hides the task', async () => {
    useBoardStore.setState({ tasks: [task('1'), task('2')] })
    render(<App />)
    act(() => {
      deleteTask('2')
      setQuery('タスク1')
    })
    await undo()
    expect(screen.queryByText('タスク2')).not.toBeInTheDocument()
    expect(searchBox()).toHaveFocus()
  })
})
