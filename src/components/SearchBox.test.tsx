import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { STORAGE_KEY, useBoardStore, type Status, type Task } from '../store/boardStore'

const DAY = 86_400_000
const task = (id: string, title: string, status: Status, description = ''): Task => ({
  id,
  title,
  status,
  description,
  createdAt: 0,
  startedAt: null,
  doneAt: status === 'done' ? 2 * DAY : null,
  parentId: null,
})
const setup = (tasks: Task[]) => {
  useBoardStore.setState({ tasks })
  render(<App />)
  return userEvent.setup()
}
const input = () => screen.getByLabelText('タスクを検索')
const result = () => screen.getByRole('status', { name: '検索結果' })
const visibleIds = () => screen.queryAllByTestId('task-card').map((el) => el.dataset.taskId)
const orderedIds = () => useBoardStore.getState().tasks.map((t) => t.id)

describe('SearchBox', () => {
  it('shows only matching cards in every column and reports how many', async () => {
    const user = setup([
      task('1', 'API 設計', 'todo'),
      task('2', '画面', 'doing', 'api を呼ぶ'),
      task('3', 'テスト', 'done'),
    ])
    expect(result()).toBeEmptyDOMElement()
    await user.type(input(), 'api')
    expect(visibleIds()).toEqual(['1', '2'])
    expect(result()).toHaveTextContent('2件見つかりました')
    await user.type(input(), 'x')
    expect(visibleIds()).toEqual([])
    expect(result()).toHaveTextContent('一致するタスクはありません')
  })

  it('keeps counts, the WIP warning and the average lead time while searching', async () => {
    useBoardStore.setState({ wipLimits: { todo: null, doing: 1 } })
    const user = setup([task('1', 'A', 'doing'), task('2', 'B', 'doing'), task('3', 'C', 'done')])
    await user.type(input(), 'どれにも一致しない')
    expect(visibleIds()).toEqual([])
    expect(screen.getByTestId('count-doing')).toHaveTextContent('2 / 1')
    expect(screen.getByText('WIP上限（1）を超えています')).toBeInTheDocument()
    expect(screen.getByTestId('count-done')).toHaveTextContent('1')
    expect(screen.getByTestId('average-lead-time')).toHaveTextContent('平均リードタイム 2日')
  })

  it('clears with the button or Escape, keeps focus and never saves the query', async () => {
    const user = setup([task('1', 'A', 'todo'), task('2', 'B', 'todo')])
    await user.type(input(), 'A')
    expect(visibleIds()).toEqual(['1'])
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).state).not.toHaveProperty('query')
    await user.click(screen.getByRole('button', { name: '検索をクリア' }))
    expect(visibleIds()).toEqual(['1', '2'])
    expect(input()).toHaveFocus()

    await user.type(input(), 'B{Escape}')
    expect(visibleIds()).toEqual(['1', '2'])
    expect(input()).toHaveValue('')
    expect(input()).toHaveFocus()
  })

  it('moves a card past its visible neighbour, not a hidden one', async () => {
    const user = setup([
      task('1', '対象 一', 'todo'),
      task('2', '別', 'todo'),
      task('3', '対象 二', 'todo'),
      task('4', '別', 'todo'),
    ])
    await user.type(input(), '対象')
    expect(screen.getByRole('button', { name: '「対象 二」を下へ' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.click(screen.getByRole('button', { name: '「対象 二」を下へ' }))
    expect(orderedIds()).toEqual(['1', '2', '3', '4'])
    await user.click(screen.getByRole('button', { name: '「対象 一」を下へ' }))
    expect(orderedIds()).toEqual(['2', '3', '1', '4'])
    await user.click(screen.getByRole('button', { name: '「対象 一」を上へ' }))
    expect(orderedIds()).toEqual(['2', '1', '3', '4'])
  })

  it('clears the search only when it would hide a newly added task', async () => {
    const user = setup([task('1', '設計', 'todo')])
    const title = screen.getByLabelText('新しいタスクのタイトル')
    await user.type(input(), '設計')
    await user.type(title, '設計の見直し{Enter}')
    expect(input()).toHaveValue('設計')
    await user.type(title, 'テスト{Enter}')
    expect(input()).toHaveValue('')
    expect(screen.getByText('テスト')).toBeInTheDocument()
  })
})
