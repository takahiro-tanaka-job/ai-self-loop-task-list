import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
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
const setup = (tasks: Task[], archived: Task[] = []) => {
  useBoardStore.setState({ tasks, archived })
  render(<App />)
  return userEvent.setup()
}
const button = (id: string, status: string) =>
  screen.getByRole('button', { name: `「タスク${id}」を${status}にする` })
const row = (id: string) => screen.getAllByRole('treeitem').find((el) => el.dataset.taskId === id)!
const stored = (id: string) => useBoardStore.getState().tasks.find((t) => t.id === id)!

beforeEach(() => {
  window.location.hash = '#list'
})

describe('StatusSwitch', () => {
  it('shows the current status and changes it', async () => {
    const user = setup([task('1', null)])
    const group = within(screen.getByRole('group', { name: '「タスク1」の状態' }))
    expect(group.getAllByRole('button').map((b) => b.textContent)).toEqual(['To Do', 'Doing', 'Done'])
    expect(button('1', 'To Do')).toHaveAttribute('aria-pressed', 'true')
    expect(row('1')).toHaveAccessibleName(/^タスク1 ?To Do$/)

    await user.click(button('1', 'Doing'))
    expect(button('1', 'To Do')).toHaveAttribute('aria-pressed', 'false')
    expect(button('1', 'Doing')).toHaveAttribute('aria-pressed', 'true')
    expect(row('1')).toHaveAccessibleName(/^タスク1 ?Doing$/)
  })

  it('records times and order like a move on the board', async () => {
    const user = setup([task('1', null), task('2', null, { status: 'doing', startedAt: 1 })])
    await user.click(button('1', 'Doing'))
    expect(stored('1').startedAt).not.toBeNull()
    expect(useBoardStore.getState().tasks.map((t) => t.id)).toEqual(['2', '1'])
    await user.click(button('1', 'Done'))
    expect(stored('1').doneAt).not.toBeNull()
    await user.click(button('1', 'To Do'))
    expect(stored('1')).toMatchObject({ status: 'todo', startedAt: null, doneAt: null })
  })

  it('goes straight from To Do to Done, without a start time', async () => {
    const user = setup([task('1', null)])
    await user.click(button('1', 'Done'))
    expect(stored('1')).toMatchObject({ status: 'done', startedAt: null })
  })

  it('changes nothing when the current status is pressed', async () => {
    const user = setup([task('1', null), task('2', null)])
    const before = useBoardStore.getState().tasks
    await user.click(button('1', 'To Do'))
    expect(useBoardStore.getState().tasks).toBe(before)
  })

  it('leaves archived tasks as they are', () => {
    setup([task('2', '1')], [task('1', null, { status: 'done', doneAt: 2 })])
    expect(row('1')).toHaveTextContent('Done（アーカイブ済み）')
    expect(within(row('1')).queryByRole('button')).not.toBeInTheDocument()
    expect(within(row('2')).getAllByRole('button')).toHaveLength(3)
  })

  it('is reached with Tab from its row, keeps the focus, and announces the change', async () => {
    const user = setup([task('1', null), task('2', '1'), task('3', null)])
    act(() => row('1').focus())
    await user.keyboard('{ArrowDown}{Tab}{Tab}')
    expect(button('2', 'Doing')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(stored('2').status).toBe('doing')
    expect(button('2', 'Doing')).toHaveFocus()
    expect(screen.getByRole('status', { name: '移動結果' })).toHaveTextContent(
      '「タスク2」を Doing の 1/1 番目に移動しました',
    )
    await user.keyboard('{Tab} ')
    expect(stored('2').status).toBe('done')
    // Only the buttons of the current row are Tab stops
    await user.keyboard('{Tab}')
    expect(screen.getByRole('tree')).not.toContainElement(document.activeElement as HTMLElement)
  })

  it('does not open or close the row it is in', async () => {
    const user = setup([task('1', null), task('2', '1')])
    act(() => button('1', 'Doing').focus())
    await user.keyboard('{Enter}{ArrowLeft} ')
    expect(row('1')).toHaveAttribute('aria-expanded', 'true')
    expect(stored('1').status).toBe('doing')
  })

  it('works on a search result and on a collapsed task', async () => {
    const user = setup([task('1', null), task('2', '1')])
    await user.click(screen.getByRole('button', { name: 'すべて閉じる' }))
    await user.click(button('1', 'Doing'))
    expect(row('1')).toHaveAttribute('aria-expanded', 'false')
    await user.type(screen.getByLabelText('タスクを検索'), 'タスク2')
    await user.click(button('2', 'Done'))
    expect(stored('2').status).toBe('done')
    expect(row('2')).toBeInTheDocument()
  })
})
