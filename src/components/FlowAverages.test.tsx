import { act, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Task } from '../store/boardStore'
import { scopeHref } from './view'

const DAY = 86_400_000
const NOW = 100 * DAY

// Took `lead` days in total, of which `cycle` in progress, and was done `ago` days before NOW
const done = (id: string, ago: number, lead: number, cycle: number | null, parentId: string | null = null): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status: 'done',
  createdAt: NOW - (ago + lead) * DAY,
  startedAt: cycle === null ? null : NOW - (ago + cycle) * DAY,
  doneAt: NOW - ago * DAY,
  parentId,
  priority: null,
})

const cells = (name: string) =>
  within(screen.getByRole('row', { name: new RegExp(`^${name}`) }))
    .getAllByRole('cell')
    .map((cell) => cell.textContent)

describe('FlowAverages', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => vi.useRealTimers())

  it('shows recent and all-time averages side by side with their counts, including archived tasks', () => {
    useBoardStore.setState({
      tasks: [done('1', 1, 2, 1), done('2', 5, 4, null)],
      archived: [done('3', 60, 12, 7), done('4', 20, 6, 3)],
    })
    render(<App />)
    const table = screen.getByRole('table', { name: '完了したタスクの平均' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      '直近30日',
      '全期間',
    ])
    expect(cells('平均リードタイム')).toEqual(['4日（3件）', '6日（4件）'])
    expect(cells('平均サイクルタイム')).toEqual(['2日（2件）', '3日（3件）'])
  })

  it('shows no recent tasks as 0件, also once time has passed while the page is open', () => {
    useBoardStore.setState({ tasks: [done('1', 29, 2, 1)] })
    render(<App />)
    expect(cells('平均リードタイム')).toEqual(['2日（1件）', '2日（1件）'])
    vi.setSystemTime(NOW + 2 * DAY)
    act(() => vi.advanceTimersByTime(60_000))
    expect(cells('平均リードタイム')).toEqual(['0件', '2日（1件）'])
    expect(cells('平均サイクルタイム')).toEqual(['0件', '1日（1件）'])
  })

  it('covers only the subtasks when the board is narrowed down to them', () => {
    useBoardStore.setState({
      tasks: [done('1', 1, 2, 1), done('2', 1, 8, 5, '1')],
      archived: [done('3', 60, 4, 1, '1')],
    })
    window.location.hash = scopeHref('1')
    render(<App />)
    expect(cells('平均リードタイム')).toEqual(['8日（1件）', '6日（2件）'])
  })

  it('is not shown until something is finished', () => {
    render(<App />)
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})
