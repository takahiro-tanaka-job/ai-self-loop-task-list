import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { STORAGE_KEY, useBoardStore, type Task } from '../store/boardStore'
import { hasValidParents } from '../store/hierarchy'
import { chooseFromMenu, menuButton } from '../test-utils'

const task = (id: string, parentId: string | null = null, over: Partial<Task> = {}): Task => ({
  id,
  title: id,
  description: '',
  status: 'todo',
  createdAt: 1,
  startedAt: null,
  doneAt: null,
  parentId,
  priority: null,
  ...over,
})
const state = () => useBoardStore.getState()
const parentOf = (id: string) => state().tasks.find((t) => t.id === id)?.parentId
const setup = (tasks: Task[], archived: Task[] = []) => {
  useBoardStore.setState({ tasks, archived })
  render(<App />)
  return userEvent.setup()
}
const card = (title: string) =>
  within(
    screen
      .getAllByTestId('task-card')
      .find((el) => el.querySelector('.card-title')?.textContent === title)!,
  )
const open = async (user: UserEvent, title: string) => {
  await chooseFromMenu(user, title, `「${title}」の親を変更`)
  return screen.getByRole('combobox', { name: `「${title}」の新しい親` })
}
const options = (select: HTMLElement) =>
  within(select)
    .getAllByRole('option')
    .map((o) => o.textContent)
const submit = (user: UserEvent, title: string) =>
  user.click(screen.getByRole('button', { name: `「${title}」の親を変更する` }))

describe('Changing the parent of a task', () => {
  it('puts a task under another one and back to the top, and says so', async () => {
    const user = setup([task('A'), task('B', 'A'), task('C')])
    const select = await open(user, 'C')
    expect(select).toHaveFocus()
    expect(select).toHaveDisplayValue('親なし')
    await user.selectOptions(select, 'A › B')
    // Nothing changes until it is confirmed
    expect(parentOf('C')).toBeNull()
    await submit(user, 'C')
    expect(card('C').getByText('親：A › B')).toBeInTheDocument()
    expect(screen.getByRole('status', { name: '移動結果' })).toHaveTextContent(
      '「C」の親を「B」に変更しました',
    )
    await waitFor(() => expect(menuButton('C')).toHaveFocus())

    const again = await open(user, 'C')
    expect(again).toHaveDisplayValue('A › B')
    await user.selectOptions(again, '親なし')
    await submit(user, 'C')
    expect(card('C').queryByText(/^親：/)).not.toBeInTheDocument()
    expect(screen.getByRole('status', { name: '移動結果' })).toHaveTextContent(
      '「C」を親なしにしました',
    )
  })

  it('does not offer the task itself or anything below it', async () => {
    const user = setup(
      [task('A'), task('B', 'A'), task('C', 'B'), task('D', 'old'), task('E')],
      [task('old', 'B', { status: 'done', doneAt: 2 })],
    )
    // D is on the board, but below B through an archived task
    expect(options(await open(user, 'B'))).toEqual(['親なし', 'A', 'E'])
  })

  it('offers an archived task only when it is the parent already', async () => {
    const user = setup(
      [task('A', 'old'), task('B')],
      [task('old', null, { status: 'done', doneAt: 2 })],
    )
    const select = await open(user, 'A')
    expect(options(select)).toEqual(['親なし', 'B', 'old'])
    expect(select).toHaveDisplayValue('old')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(menuButton('A')).toHaveFocus())
    expect(options(await open(user, 'B'))).toEqual(['親なし', 'old › A'])
  })

  it('closes without a change on Escape and on cancel', async () => {
    const user = setup([task('A'), task('B')])
    await user.selectOptions(await open(user, 'B'), 'A')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    await waitFor(() => expect(menuButton('B')).toHaveFocus())
    await user.selectOptions(await open(user, 'B'), 'A')
    await user.click(screen.getByRole('button', { name: '「B」の親の変更をキャンセル' }))
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(parentOf('B')).toBeNull()
  })

  it('moves the focus to the shown parent when the card leaves its subtasks', async () => {
    window.location.hash = '#board/A'
    const user = setup([task('A'), task('B', 'A')])
    await user.selectOptions(await open(user, 'B'), '親なし')
    await submit(user, 'B')
    expect(screen.queryByTestId('task-card')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('A', { selector: 'strong' })).toHaveFocus())
  })
})

describe('changeParent', () => {
  it('takes subtasks along, keeps columns and order, and is saved', () => {
    const tasks = [task('A'), task('B', null, { status: 'doing' }), task('C', 'B'), task('D', 'C')]
    useBoardStore.setState({ tasks })
    state().changeParent('B', 'A')
    expect(state().tasks).toEqual(tasks.map((t) => (t.id === 'B' ? { ...t, parentId: 'A' } : t)))
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(saved.version).toBe(9)
    expect(saved.state.tasks[1].parentId).toBe('A')
  })

  it('refuses a parent that is unknown, the task itself or below it', () => {
    useBoardStore.setState({
      tasks: [task('A'), task('B', 'A'), task('D', 'old')],
      archived: [task('old', 'B', { status: 'done', doneAt: 2 })],
    })
    const before = state().tasks
    for (const parentId of ['A', 'B', 'D', 'old', 'unknown']) state().changeParent('A', parentId)
    expect(state().tasks).toBe(before)
  })

  it('keeps the new parent when a delete is undone, without making a loop', () => {
    useBoardStore.setState({ tasks: [task('P'), task('X', 'P'), task('C', 'X'), task('D', 'X')] })
    state().deleteTask('X')
    state().changeParent('C', null)
    state().changeParent('P', 'C')
    state().undoDelete()
    expect(['P', 'X', 'C', 'D'].map(parentOf)).toEqual(['C', 'P', null, 'X'])
    expect(hasValidParents(state().tasks)).toBe(true)
  })
})
