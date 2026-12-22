import { act, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Task } from '../store/boardStore'

const DAY = 86_400_000
const task = (id: string, status: Task['status'], doneAt: number | null, startedAt: number | null = null): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status,
  createdAt: 0,
  startedAt,
  doneAt,
  parentId: null,
  priority: null,
})

describe('Cycle time display', () => {
  it('shows it next to the lead time, only where the start is known', () => {
    useBoardStore.setState({
      tasks: [task('1', 'done', 9 * DAY, 7 * DAY), task('2', 'done', 5 * DAY), task('3', 'doing', null, DAY)],
    })
    render(<App />)
    expect(screen.getAllByText(/^サイクルタイム/)).toHaveLength(1)
    const card = screen.getByText('サイクルタイム 2日').closest('li')
    expect(card).toHaveTextContent('タスク1')
    expect(card).toHaveTextContent('リードタイム 9日')
  })

  it('averages known cycle times in the Done header, including archived tasks', () => {
    useBoardStore.setState({
      tasks: [task('1', 'done', 9 * DAY, 7 * DAY), task('2', 'done', 5 * DAY)],
      archived: [task('3', 'done', 5 * DAY, DAY)],
    })
    render(<App />)
    expect(screen.getByTestId('average-cycle-time')).toHaveTextContent('平均サイクルタイム 3日')
  })

  it('shows no average when no start is known', () => {
    useBoardStore.setState({ tasks: [task('1', 'done', DAY)] })
    render(<App />)
    expect(screen.queryByText(/サイクルタイム/)).not.toBeInTheDocument()
  })
})

describe('Lead time display', () => {
  it('shows lead time on Done cards and the average in the Done header', () => {
    useBoardStore.setState({ tasks: [task('1', 'done', 2 * DAY), task('2', 'done', 4 * DAY), task('3', 'doing', null)] })
    render(<App />)
    expect(screen.getByText('リードタイム 2日')).toBeInTheDocument()
    expect(screen.getByText('リードタイム 4日')).toBeInTheDocument()
    expect(screen.getByTestId('average-lead-time')).toHaveTextContent('平均リードタイム 3日')
    expect(screen.getAllByText(/^リードタイム/)).toHaveLength(2)
  })

  it('hides lead time when a task leaves Done', () => {
    useBoardStore.setState({ tasks: [task('1', 'done', DAY)] })
    render(<App />)
    act(() => useBoardStore.getState().moveTask('1', 'doing'))
    expect(screen.queryByText(/リードタイム/)).not.toBeInTheDocument()
  })
})
