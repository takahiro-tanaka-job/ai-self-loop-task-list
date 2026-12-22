import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Task } from '../store/boardStore'

const DAY = 86_400_000
const done = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status: 'done',
  createdAt: new Date(2026, 0, 5).getTime(),
  startedAt: new Date(2026, 0, 6).getTime(),
  doneAt: new Date(2026, 0, 5).getTime() + 2 * DAY,
  parentId: null,
  priority: null,
  ...extra,
})
const toggle = () => screen.getByRole('button', { name: /^アーカイブ済み \d+件$/ })
const rows = () => within(screen.getByRole('list', { name: 'アーカイブ済みのタスク' })).getAllByRole('listitem')
const restoreButton = (id: string) => screen.getByRole('button', { name: `「タスク${id}」をDoneへ戻す` })

describe('ArchivedTasks', () => {
  it('opens and closes a list with the latest archived task first', async () => {
    const user = userEvent.setup()
    useBoardStore.setState({
      tasks: [done('親', { status: 'todo', startedAt: null, doneAt: null })],
      archived: [done('1', { parentId: '親' }), done('2', { doneAt: null })],
    })
    render(<App />)
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('list', { name: 'アーカイブ済みのタスク' })).not.toBeInTheDocument()

    await user.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    const [latest, oldest] = rows()
    expect(latest).toHaveTextContent('タスク2')
    expect(latest).not.toHaveTextContent('完了')
    expect(latest).not.toHaveTextContent('リードタイム')
    expect(oldest).toHaveTextContent('親：タスク親')
    expect(oldest).toHaveTextContent('完了 2026/1/7')
    expect(oldest).toHaveTextContent('リードタイム 2日')

    await user.click(toggle())
    expect(screen.queryByRole('list', { name: 'アーカイブ済みのタスク' })).not.toBeInTheDocument()
  })

  it('restores one task and keeps the averages', async () => {
    const user = userEvent.setup()
    useBoardStore.setState({
      tasks: [done('3')],
      archived: [done('1', { doneAt: new Date(2026, 0, 11).getTime() }), done('2')],
    })
    render(<App />)
    const averages = () =>
      ['average-lead-time', 'average-cycle-time'].map((id) => screen.getByTestId(id).textContent)
    const before = averages()
    await user.click(toggle())
    await user.click(restoreButton('1'))

    expect(screen.getAllByTestId('task-card').map((el) => el.dataset.taskId)).toEqual(['1', '3'])
    expect(toggle()).toHaveTextContent('アーカイブ済み 1件')
    expect(averages()).toEqual(before)
    expect(screen.getByRole('status', { name: '移動結果' })).toHaveTextContent(
      '「タスク1」を Done の 1/2 番目に移動しました',
    )
  })

  it('keeps the focus on the next task, then the previous one, then the archive button', async () => {
    const user = userEvent.setup()
    useBoardStore.setState({ archived: [done('1'), done('2'), done('3')] })
    render(<App />)
    toggle().focus()
    await user.keyboard('{Enter}')
    restoreButton('2').focus()
    await user.keyboard('{Enter}')
    expect(restoreButton('1')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(restoreButton('3')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.queryByTestId('archived-count')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Doneのタスクをすべてアーカイブ' })).toHaveFocus()
  })

  it('narrows the list by the search but not the count', async () => {
    const user = userEvent.setup()
    useBoardStore.setState({ archived: [done('1'), done('2', { description: 'メモ' })] })
    render(<App />)
    await user.click(toggle())
    await user.type(screen.getByLabelText('タスクを検索'), 'メモ')
    expect(rows()).toHaveLength(1)
    expect(toggle()).toHaveTextContent('アーカイブ済み 2件')
    await user.click(restoreButton('2'))
    expect(screen.getByTestId('task-card')).toHaveTextContent('タスク2')
    expect(toggle()).toHaveFocus()
    expect(screen.getByText('検索に一致するアーカイブ済みのタスクはありません')).toBeInTheDocument()
  })
})
