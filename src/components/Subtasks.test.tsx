import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Task } from '../store/boardStore'
import { chooseFromMenu, menuButton } from '../test-utils'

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
const card = (id: string) => {
  const found = screen.getAllByTestId('task-card').find((el) => el.dataset.taskId === id)
  if (!found) throw new Error(`no card ${id}`)
  return found
}
const progress = (id: string) => within(card(id)).getByText(/^子タスク \d/).textContent

describe('Subtasks on the board', () => {
  it('shows all levels with their status on the parent, and the parents on each subtask', () => {
    setup(
      [task('1', null, { status: 'doing' }), task('2', '1', { status: 'done', doneAt: 2 }), task('3', '2')],
      [task('4', '1', { status: 'done', doneAt: 2 })],
    )
    const items = within(card('1')).getAllByRole('listitem')
    expect(items.map((el) => el.textContent)).toEqual([
      'Done タスク2To Do タスク3',
      'To Do タスク3',
      'Done（アーカイブ済み） タスク4',
    ])
    expect(items[0]).toContainElement(items[1])
    expect(progress('1')).toBe('子タスク 2/3 完了')
    expect(within(card('3')).getByText('親：タスク1 › タスク2')).toBeInTheDocument()
    expect(within(card('1')).queryByText(/^親：/)).not.toBeInTheDocument()
    expect(within(card('3')).queryByText(/^子タスク/)).not.toBeInTheDocument()
  })

  it('updates the parent card when a subtask moves, without moving the parent', async () => {
    const user = setup([task('1', null), task('2', '1', { status: 'doing' })])
    expect(progress('1')).toBe('子タスク 0/1 完了')
    await user.click(screen.getByRole('button', { name: '「タスク2」をDoneへ進める' }))
    expect(progress('1')).toBe('子タスク 1/1 完了')
    expect(screen.getByTestId('column-todo')).toContainElement(card('1'))
  })

  it('adds several subtasks by keyboard, then returns focus to the menu button', async () => {
    const user = setup([task('1', null)])
    await chooseFromMenu(user, 'タスク1', '「タスク1」に子タスクを追加')
    const input = screen.getByLabelText('「タスク1」の子タスクのタイトル')
    expect(input).toHaveFocus()
    await user.keyboard('子A{Enter} {Enter}子B{Enter}')
    expect(progress('1')).toBe('子タスク 0/2 完了')
    expect(input).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(input).not.toBeInTheDocument()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(menuButton('タスク1')).toHaveFocus()
    expect(useBoardStore.getState().tasks.map((t) => t.title)).toEqual(['タスク1', '子A', '子B'])
  })
})
