import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Task } from '../store/boardStore'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = 100 * DAY

const task = (id: string, status: Task['status'], startedAt: number | null): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status,
  createdAt: 0,
  startedAt,
  doneAt: status === 'done' ? NOW : null,
  parentId: null,
  priority: null,
})
const card = (id: string) => screen.getByText(`タスク${id}`).closest('li')!

describe('Work age display', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => vi.useRealTimers())

  it('shows the time since work began on Doing cards only', () => {
    useBoardStore.setState({
      tasks: [
        task('1', 'doing', NOW - 2 * DAY),
        task('2', 'todo', null),
        task('3', 'done', NOW - 9 * DAY),
        task('4', 'doing', null),
      ],
    })
    render(<App />)
    expect(card('1')).toHaveTextContent('着手から 2日')
    for (const id of ['2', '3', '4']) {
      expect(card(id)).not.toHaveTextContent('着手から')
      expect(card(id)).not.toHaveClass('stalled')
    }
  })

  it('marks a card with colour and text from 3 days on', () => {
    useBoardStore.setState({
      tasks: [task('1', 'doing', NOW - 3 * DAY), task('2', 'doing', NOW - 3 * DAY + HOUR)],
    })
    render(<App />)
    expect(card('1')).toHaveClass('stalled')
    expect(card('1')).toHaveTextContent('滞留 着手から 3日')
    expect(card('2')).not.toHaveClass('stalled')
    expect(card('2')).not.toHaveTextContent('滞留')
  })

  it('updates while the page stays open', () => {
    useBoardStore.setState({ tasks: [task('1', 'doing', NOW - 3 * DAY + HOUR)] })
    render(<App />)
    expect(card('1')).toHaveTextContent('着手から 2日')
    act(() => vi.advanceTimersByTime(HOUR))
    expect(card('1')).toHaveTextContent('滞留 着手から 3日')
  })

  it('catches up when the tab is shown again', () => {
    useBoardStore.setState({ tasks: [task('1', 'doing', NOW)] })
    render(<App />)
    vi.setSystemTime(NOW + 4 * DAY)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(card('1')).toHaveTextContent('滞留 着手から 4日')
  })

  it('starts over after going back to To Do', () => {
    useBoardStore.setState({ tasks: [task('1', 'doing', NOW - 5 * DAY)] })
    render(<App />)
    act(() => useBoardStore.getState().moveTask('1', 'todo'))
    expect(card('1')).not.toHaveTextContent('着手から')
    act(() => useBoardStore.getState().moveTask('1', 'doing'))
    expect(card('1')).toHaveTextContent('着手から 1時間未満')
    expect(card('1')).not.toHaveClass('stalled')
  })
})
