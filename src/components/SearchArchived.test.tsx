import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { STORAGE_KEY, useBoardStore, type Task } from '../store/boardStore'

const task = (id: string, title: string, extra: Partial<Task> = {}): Task => ({
  id,
  title,
  description: '',
  status: 'done',
  createdAt: 0,
  startedAt: null,
  doneAt: 0,
  parentId: null,
  priority: null,
  ...extra,
})
const setup = (tasks: Task[], archived: Task[]) => {
  useBoardStore.setState({ tasks, archived })
  render(<App />)
  return userEvent.setup()
}
const input = () => screen.getByLabelText('タスクを検索')
const result = () => screen.getByRole('status', { name: '検索結果' })
const showButton = () => screen.queryByRole('button', { name: 'アーカイブ済みの一覧を見る' })
const toggle = () => screen.getByTestId('archived-count')
const titles = () =>
  within(screen.getByRole('list', { name: 'アーカイブ済みのタスク' }))
    .getAllByRole('listitem')
    .map((li) => li.querySelector('.archived-title')?.textContent)

describe('Searching archived tasks', () => {
  it('reports archived matches next to the matches on the board, or on their own', async () => {
    const user = setup(
      [task('1', '設計 A')],
      [task('2', '設計 B'), task('3', '別', { description: '設計のメモ' }), task('4', '古い仕事')],
    )
    expect(result()).toBeEmptyDOMElement()
    expect(showButton()).not.toBeInTheDocument()

    await user.type(input(), '設計')
    expect(result()).toHaveTextContent(/^1件見つかりました（ほかにアーカイブ済み 2件）$/)

    await user.clear(input())
    await user.type(input(), '古い')
    expect(result()).toHaveTextContent(
      /^一致するタスクはありません（ほかにアーカイブ済み 1件）$/,
    )
    expect(showButton()).toBeInTheDocument()
  })

  it('says nothing about archived tasks when none match or the query is blank', async () => {
    const user = setup([task('1', '設計')], [task('2', '別')])
    await user.type(input(), '設計')
    expect(result()).toHaveTextContent(/^1件見つかりました$/)
    expect(showButton()).not.toBeInTheDocument()

    await user.clear(input())
    await user.type(input(), ' ')
    expect(result()).toBeEmptyDOMElement()
    expect(showButton()).not.toBeInTheDocument()
  })

  it('reports edited cards and archived matches together', async () => {
    const user = setup([task('1', '設計')], [task('2', '設計 B')])
    await user.type(input(), '設計')
    await user.dblClick(screen.getByText('設計'))
    await user.clear(screen.getByLabelText('「設計」の新しいタイトル'))
    await user.keyboard('実装{Enter}')
    expect(result()).toHaveTextContent(
      '一致するタスクはありません（ほかに編集したカード 1件を表示中、アーカイブ済み 1件）',
    )
  })

  it('opens the list with only the matches and moves the focus to its button', async () => {
    const user = setup([], [task('1', '設計'), task('2', '別')])
    await user.type(input(), '設計')
    await user.tab()
    await user.tab()
    expect(showButton()).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(toggle()).toHaveFocus()
    expect(titles()).toEqual(['設計'])

    // The list can be closed as usual, and opened from the search again
    await user.keyboard('{Enter}')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    await user.click(showButton()!)
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    // Pressing it while the list is open only moves the focus
    await user.click(showButton()!)
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(toggle()).toHaveFocus()
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).state).not.toHaveProperty(
      'revealingArchived',
    )
  })

  it('goes from the list view to the board and opens the list there', async () => {
    window.location.hash = '#list'
    const user = setup([task('1', '別')], [task('2', '設計')])
    await user.type(input(), '設計')
    await user.click(showButton()!)
    expect(await screen.findByRole('list', { name: 'アーカイブ済みのタスク' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#board')
    expect(toggle()).toHaveFocus()
    expect(titles()).toEqual(['設計'])
  })

  it('counts only the direct subtasks when the board shows those', async () => {
    window.location.hash = '#board/p'
    const user = setup(
      [task('p', '親', { status: 'todo', doneAt: null })],
      [task('1', '設計 子', { parentId: 'p' }), task('2', '設計 ほか')],
    )
    await user.type(input(), '設計')
    expect(result()).toHaveTextContent('（ほかにアーカイブ済み 1件）')
    await user.click(showButton()!)
    expect(window.location.hash).toBe('#board/p')
    expect(titles()).toEqual(['設計 子'])
  })
})
