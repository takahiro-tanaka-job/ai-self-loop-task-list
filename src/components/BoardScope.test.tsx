import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { DEFAULT_WIP_LIMITS, useBoardStore, type Task } from '../store/boardStore'

const task = (title: string, parentId: string | null, over: Partial<Task> = {}): Task => ({
  id: title,
  title,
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

// The example in the owner's request (#57)
const example = () => [
  task('親1', null),
  task('親1の子1', '親1'),
  task('親1の子2', '親1'),
  task('親2', null, { status: 'doing' }),
  task('親2の子1', '親2'),
  task('親2の子2', '親2', { status: 'doing' }),
  task('親2の子3', '親2', done),
  task('親2の子4', '親2', done),
  task('親2の子4の子1', '親2の子4'),
  task('親2の子4の子2', '親2の子4'),
]
const state = () => useBoardStore.getState()
const setup = (tasks = example(), archived: Task[] = []) => {
  useBoardStore.setState({ tasks, archived })
  render(<App />)
  return userEvent.setup()
}
const cardsIn = (status: string) =>
  within(screen.getByTestId(`column-${status}`))
    .queryAllByTestId('task-card')
    .map((el) => el.querySelector('.card-title')?.textContent)
const scopeNav = () => screen.findByRole('navigation', { name: '表示中の階層' })
const showSubtasks = async (user: ReturnType<typeof userEvent.setup>, title: string) => {
  await user.click(screen.getByRole('link', { name: `「${title}」の子タスクだけを表示` }))
  await waitFor(() =>
    expect(document.querySelector('.board-scope [aria-current]')).toHaveTextContent(title),
  )
}

describe('Showing only the direct subtasks of a task', () => {
  it('shows the direct subtasks in their columns, and no deeper level anywhere', async () => {
    const user = setup()
    // The board starts out with every task, as before
    expect(screen.getAllByTestId('task-card')).toHaveLength(10)
    expect(screen.queryByRole('navigation', { name: '表示中の階層' })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: '「親1の子1」の子タスクだけを表示' }),
    ).not.toBeInTheDocument()
    await showSubtasks(user, '親2')
    expect(cardsIn('todo')).toEqual(['親2の子1'])
    expect(cardsIn('doing')).toEqual(['親2の子2'])
    expect(cardsIn('done')).toEqual(['親2の子3', '親2の子4'])
    expect(screen.queryByText('親2の子4の子1')).not.toBeInTheDocument()
    expect(screen.getByText('子タスク 0/2 完了')).toBeInTheDocument()
    expect(await scopeNav()).toHaveTextContent('直下の子タスク 4件だけを表示しています')
  })

  it('goes down a level and back up, keeping the focus', async () => {
    const user = setup()
    await showSubtasks(user, '親2')
    expect(screen.getByText('親2', { selector: 'strong' })).toHaveFocus()
    await showSubtasks(user, '親2の子4')
    expect(cardsIn('todo')).toEqual(['親2の子4の子1', '親2の子4の子2'])
    const nav = await scopeNav()
    expect(within(nav).getAllByRole('listitem').map((el) => el.textContent)).toEqual([
      'すべてのタスク',
      '親2',
      '親2の子4 Done',
    ])
    await user.click(within(nav).getByRole('link', { name: '親2' }))
    await waitFor(() => expect(cardsIn('todo')).toEqual(['親2の子1']))
    await user.click(within(nav).getByRole('link', { name: 'すべてのタスク' }))
    await waitFor(() => expect(screen.getAllByTestId('task-card')).toHaveLength(10))
    expect(screen.getByRole('link', { name: '「親2」の子タスクだけを表示' })).toHaveFocus()
  })

  it('counts and searches the shown tasks, but checks the WIP limit for the whole column', async () => {
    useBoardStore.setState({ wipLimits: { ...DEFAULT_WIP_LIMITS, doing: 1 } })
    const user = setup()
    await showSubtasks(user, '親2')
    expect(screen.getByTestId('count-doing')).toHaveTextContent(/^1$/)
    expect(screen.getByText('全体 2 / 1')).toBeInTheDocument()
    expect(screen.getByText('WIP上限（1）を超えています')).toBeInTheDocument()
    await user.type(screen.getByLabelText('タスクを検索'), '子1')
    expect(screen.getByRole('status', { name: '検索結果' })).toHaveTextContent('1件見つかりました')
    expect(cardsIn('todo')).toEqual(['親2の子1'])
  })

  it('adds new tasks under the selected task', async () => {
    const user = setup()
    await showSubtasks(user, '親2')
    await user.type(screen.getByLabelText('「親2」の新しい子タスクのタイトル'), '追加分{Enter}')
    expect(cardsIn('todo')).toEqual(['親2の子1', '追加分'])
    expect(state().tasks.at(-1)?.parentId).toBe('親2')
  })

  it('reorders past the neighbour that is shown', async () => {
    const user = setup([
      task('親', null),
      task('子A', '親'),
      task('別', null),
      task('子B', '親'),
    ])
    await showSubtasks(user, '親')
    await user.click(screen.getByRole('button', { name: '「子B」を上へ' }))
    expect(cardsIn('todo')).toEqual(['子B', '子A'])
    expect(state().tasks.map((t) => t.id)).toEqual(['親', '子B', '子A', '別'])
  })

  it('archives and lists only the shown Done tasks', async () => {
    const user = setup(
      [task('親', null), task('子', '親', done), task('別の完了', null, done)],
      [task('前の子', '親', done), task('前の別', null, done)],
    )
    await showSubtasks(user, '親')
    expect(screen.getByTestId('archived-count')).toHaveTextContent('アーカイブ済み 1件')
    await user.click(screen.getByRole('button', { name: '表示中のDoneのタスクをアーカイブ' }))
    expect(state().tasks.map((t) => t.id)).toEqual(['親', '別の完了'])
    await user.click(screen.getByTestId('archived-count'))
    const list = screen.getByRole('list', { name: 'アーカイブ済みのタスク' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(within(list).queryByText('前の別')).not.toBeInTheDocument()
  })

  it('shows every task when the selected task no longer exists', async () => {
    const user = setup()
    await showSubtasks(user, '親2')
    act(() =>
      state().replaceBoard({
        tasks: [task('新しい', null)],
        archived: [],
        wipLimits: DEFAULT_WIP_LIMITS,
        stalledAfterDays: 3,
      }),
    )
    expect(cardsIn('todo')).toEqual(['新しい'])
    expect(screen.queryByRole('navigation', { name: '表示中の階層' })).not.toBeInTheDocument()
  })
})
