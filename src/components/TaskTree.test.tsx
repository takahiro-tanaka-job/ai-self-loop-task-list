import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Task } from '../store/boardStore'

const task = (id: string, parentId: string | null, over: Partial<Task> = {}): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status: 'todo',
  createdAt: 1,
  startedAt: null,
  doneAt: null,
  parentId,
  priority: null,
  ...over,
})
const done = { status: 'done', doneAt: 2 } as const
// 1 ─ 2 ─ 3, 1 ─ 4, 5
const nested = [
  task('1', null, { status: 'doing' }),
  task('2', '1', done),
  task('3', '2'),
  task('4', '1'),
  task('5', null),
]
const setup = (tasks: Task[] = nested, archived: Task[] = []) => {
  window.location.hash = '#list'
  useBoardStore.setState({ tasks, archived })
  render(<App />)
  return userEvent.setup()
}
const ids = () => screen.queryAllByRole('treeitem').map((el) => el.dataset.taskId)
const row = (id: string) => screen.getAllByRole('treeitem').find((el) => el.dataset.taskId === id)!

describe('TaskTree', () => {
  it('shows every task nested, with its status', () => {
    setup()
    expect(ids()).toEqual(['1', '2', '3', '4', '5'])
    expect(['1', '2', '3', '4', '5'].map((id) => row(id).getAttribute('aria-level'))).toEqual([
      '1', '2', '3', '2', '1',
    ])
    expect(row('1')).toHaveTextContent('タスク1Doing子タスク 1/3 完了')
    expect(row('4')).toHaveAttribute('aria-posinset', '2')
    expect(row('4')).toHaveAttribute('aria-setsize', '2')
    expect(row('5')).not.toHaveAttribute('aria-expanded')
  })

  it('switches between the board and the list, and keeps collapsed tasks collapsed', async () => {
    const user = setup()
    const nav = within(screen.getByRole('navigation', { name: '画面の切り替え' }))
    await user.click(within(row('2')).getByText('▾'))
    expect(ids()).toEqual(['1', '2', '4', '5'])
    expect(row('2')).toHaveAttribute('aria-expanded', 'false')

    await user.click(nav.getByRole('link', { name: 'ボード' }))
    await waitFor(() => expect(screen.getByTestId('column-todo')).toBeInTheDocument())
    expect(screen.queryByRole('tree')).not.toBeInTheDocument()
    await user.click(nav.getByRole('link', { name: 'リスト' }))
    await waitFor(() => expect(ids()).toEqual(['1', '2', '4', '5']))
    expect(nav.getByRole('link', { name: 'リスト' })).toHaveAttribute('aria-current', 'page')
  })

  it('collapses and expands everything', async () => {
    const user = setup()
    await user.click(screen.getByRole('button', { name: 'すべて閉じる' }))
    expect(ids()).toEqual(['1', '5'])
    act(() => row('1').focus())
    await user.keyboard('{ArrowRight}')
    expect(ids()).toEqual(['1', '2', '4', '5'])
    await user.click(screen.getByRole('button', { name: 'すべて開く' }))
    expect(ids()).toEqual(['1', '2', '3', '4', '5'])
  })

  it('moves with the arrow keys, with one Tab stop for the whole tree', async () => {
    const user = setup()
    expect(screen.getAllByRole('treeitem').filter((el) => el.tabIndex === 0)).toEqual([row('1')])
    act(() => row('1').focus())
    await user.keyboard('{ArrowRight}')
    expect(row('2')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(row('3')).toHaveFocus()
    expect(screen.getAllByRole('treeitem').filter((el) => el.tabIndex === 0)).toEqual([row('3')])
    await user.keyboard('{ArrowLeft}')
    expect(row('2')).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(row('2')).toHaveAttribute('aria-expanded', 'false')
    expect(row('2')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(row('2')).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{End}{ArrowDown}')
    expect(row('5')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(row('4')).toHaveFocus()
    await user.keyboard('{Home}{ArrowUp}')
    expect(row('1')).toHaveFocus()
  })

  it('shows archived tasks only while their tree still has a task on the board', () => {
    setup([task('2', '1')], [task('1', null, done), task('8', null, done), task('9', '8', done)])
    expect(ids()).toEqual(['1', '2'])
    expect(row('1')).toHaveTextContent('Done（アーカイブ済み）')
    expect(screen.getByText('階層ごとアーカイブ済みの 2件は表示していません')).toBeInTheDocument()
  })

  it('searches inside collapsed tasks and keeps the parents of each match', async () => {
    const user = setup()
    await user.click(screen.getByRole('button', { name: 'すべて閉じる' }))
    await user.type(screen.getByLabelText('タスクを検索'), 'タスク3')
    expect(ids()).toEqual(['1', '2', '3'])
    expect(screen.queryByRole('button', { name: 'すべて閉じる' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(ids()).toEqual(['1', '5'])
  })

  it('says so when there is nothing to show', () => {
    setup([])
    expect(screen.getByText('表示するタスクはありません')).toBeInTheDocument()
  })
})
