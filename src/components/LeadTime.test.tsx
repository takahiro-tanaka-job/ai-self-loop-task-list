import { act, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Task } from '../store/boardStore'

const DAY = 86_400_000
const task = (id: string, status: Task['status'], doneAt: number | null): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status,
  createdAt: 0,
  doneAt,
  parentId: null,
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
