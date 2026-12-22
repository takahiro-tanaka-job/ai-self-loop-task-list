import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore, type Task } from '../store/boardStore'

const task = (id: string, parentId: string | null, status: Task['status'] = 'todo'): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status,
  createdAt: Number(id),
  startedAt: null,
  doneAt: status === 'done' ? 1 : null,
  parentId,
  priority: null,
})
const setup = (tasks: Task[], archived: Task[] = []) => {
  useBoardStore.setState({ tasks, archived })
  render(<App />)
}
const card = (id: string) =>
  screen.getAllByTestId('task-card').find((el) => el.dataset.taskId === id)!
const warning = (id: string) => within(card(id)).queryByText(/^未完了の子タスク/)
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const result = () => screen.getByRole('status', { name: '移動結果' })

describe('Open subtasks of a Done task', () => {
  it('warns on the card once it is Done, counting every level', () => {
    setup([task('1', null, 'doing'), task('2', '1', 'done'), task('3', '2'), task('4', '1')])
    expect(warning('1')).not.toBeInTheDocument()
    press('「タスク1」をDoneへ進める')
    expect(screen.getByTestId('column-done')).toContainElement(card('1'))
    expect(warning('1')).toHaveTextContent('未完了の子タスク 2件')
    expect(warning('2')).toHaveTextContent('未完了の子タスク 1件')
  })

  it('goes away when the last subtask is finished or the parent leaves Done', () => {
    setup([task('1', null, 'done'), task('2', '1', 'doing')])
    expect(warning('1')).toBeInTheDocument()
    press('「タスク2」をDoneへ進める')
    expect(warning('1')).not.toBeInTheDocument()
    press('「タスク2」をDoingへ戻す')
    expect(warning('1')).toBeInTheDocument()
    press('「タスク1」をDoingへ戻す')
    expect(warning('1')).not.toBeInTheDocument()
  })

  it('counts open tasks below an archived subtask', () => {
    setup([task('1', null, 'done'), task('3', '2')], [task('2', '1', 'done')])
    expect(warning('1')).toHaveTextContent('未完了の子タスク 1件')
  })

  it('also warns while only the subtasks of one task are shown', () => {
    window.location.hash = '#board/1'
    setup([task('1', null), task('2', '1', 'done'), task('3', '2')])
    expect(warning('2')).toHaveTextContent('未完了の子タスク 1件')
  })

  it('announces the open subtasks only when the move finishes the task', () => {
    setup([task('1', null, 'doing'), task('2', '1'), task('3', null, 'done')])
    press('「タスク1」をDoneへ進める')
    expect(result()).toHaveTextContent(
      '「タスク1」を Done の 2/2 番目に移動しました。未完了の子タスクが 1件あります',
    )
    press('「タスク1」を上へ')
    expect(result()).toHaveTextContent(/番目に移動しました$/)
    press('「タスク2」をDoingへ進める')
    expect(result()).toHaveTextContent(/番目に移動しました$/)
  })

  it('announces them when an archived task comes back to Done', () => {
    setup([task('2', '1')], [task('1', null, 'done')])
    useBoardStore.getState().restoreArchived('1')
    expect(useBoardStore.getState().lastMoved).toMatchObject({ status: 'done', openSubtasks: 1 })
  })
})

describe('Open subtasks in the list view', () => {
  it('warns on Done tasks, also archived ones', () => {
    window.location.hash = '#list'
    setup([task('2', '1'), task('3', null, 'done'), task('4', '3')], [task('1', null, 'done')])
    const rows = screen.getAllByRole('treeitem')
    expect(rows.map((r) => within(r).queryByText(/^未完了の子タスク/)?.textContent)).toEqual([
      '未完了の子タスク 1件',
      undefined,
      '未完了の子タスク 1件',
      undefined,
    ])
  })
})
