import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Task } from '../store/boardStore'
import { UNDO_TIMEOUT_MS } from './UndoToast'

const DAY = 86_400_000
const done = (id: string, days: number): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status: 'done',
  createdAt: 0,
  startedAt: null,
  doneAt: days * DAY,
  parentId: null,
  priority: null,
})
const archiveButton = () => screen.getByRole('button', { name: 'Doneのタスクをすべてアーカイブ' })

describe('ArchiveDone', () => {
  afterEach(() => vi.useRealTimers())

  it('hides Done cards, shows the total and keeps the average lead time', () => {
    useBoardStore.setState({ tasks: [done('1', 2), done('2', 4)] })
    render(<App />)
    expect(screen.queryByTestId('archived-count')).not.toBeInTheDocument()
    fireEvent.click(archiveButton())
    expect(screen.queryAllByTestId('task-card')).toHaveLength(0)
    expect(screen.getByTestId('archived-count')).toHaveTextContent('アーカイブ済み 2件')
    expect(screen.getByTestId('average-lead-time')).toHaveTextContent('平均リードタイム 3日')

    act(() => useBoardStore.setState({ tasks: [done('3', 9)] }))
    expect(screen.getByTestId('average-lead-time')).toHaveTextContent('平均リードタイム 5日')
  })

  it('announces the archive and lets it be undone for five seconds', () => {
    vi.useFakeTimers()
    useBoardStore.setState({ tasks: [done('1', 1), done('2', 1)] })
    render(<App />)
    fireEvent.click(archiveButton())
    expect(screen.getByRole('status', { name: '通知' })).toHaveTextContent('2件をアーカイブしました')
    fireEvent.click(screen.getByRole('button', { name: '元に戻す' }))
    expect(screen.getAllByTestId('task-card').map((el) => el.dataset.taskId)).toEqual(['1', '2'])
    expect(screen.queryByTestId('archived-count')).not.toBeInTheDocument()

    fireEvent.click(archiveButton())
    act(() => vi.advanceTimersByTime(UNDO_TIMEOUT_MS - 1))
    expect(screen.getByRole('button', { name: '元に戻す' })).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.queryByRole('button', { name: '元に戻す' })).not.toBeInTheDocument()
    expect(useBoardStore.getState().archived).toHaveLength(2)
  })

  it('is announced as disabled and does nothing when Done is empty', () => {
    render(<App />)
    expect(archiveButton()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(archiveButton())
    expect(screen.queryByText(/アーカイブしました/)).not.toBeInTheDocument()
  })
})
