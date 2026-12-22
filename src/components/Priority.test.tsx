import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { STORAGE_KEY, useBoardStore } from '../store/boardStore'
import { menuButton } from '../test-utils'

const state = () => useBoardStore.getState()
const find = (title: string) => state().tasks.find((t) => t.title === title)!
const choice = (title: string, name: string) =>
  screen.getByRole('menuitemradio', { name: `「${title}」の優先度を${name}にする` })
const choose = async (user: ReturnType<typeof userEvent.setup>, title: string, name: string) => {
  await user.click(menuButton(title))
  await user.click(choice(title, name))
}

describe('Priority', () => {
  it('shows the chosen priority as text and removes it with "なし"', async () => {
    state().addTask('A')
    const user = userEvent.setup()
    render(<App />)
    const card = within(screen.getByTestId('task-card'))
    expect(card.queryByText(/優先度/)).not.toBeInTheDocument()
    for (const name of ['高', '中', '低']) {
      await choose(user, 'A', name)
      expect(card.getByText(`優先度：${name}`)).toBeInTheDocument()
    }
    await choose(user, 'A', 'なし')
    expect(card.queryByText(/優先度/)).not.toBeInTheDocument()
  })

  it('marks the current choice in the menu and is chosen with the keyboard only', async () => {
    state().addTask('A')
    const user = userEvent.setup()
    render(<App />)
    menuButton('A').focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('group', { name: '「A」の優先度' })).toBeInTheDocument()
    expect(choice('A', 'なし')).toBeChecked()
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}')
    expect(choice('A', '高')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(menuButton('A')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(choice('A', '高')).toBeChecked()
    expect(choice('A', 'なし')).not.toBeChecked()
  })

  it('keeps the order of the cards, and survives moving, archiving and undoing a delete', () => {
    for (const title of ['A', 'B', 'C']) state().addTask(title)
    const { id } = find('C')
    state().setPriority(id, 'high')
    expect(state().tasks.map((t) => t.title)).toEqual(['A', 'B', 'C'])
    state().deleteTask(id)
    state().undoDelete()
    expect(find('C').priority).toBe('high')
    state().moveTask(id, 'done')
    state().archiveDone()
    expect(state().archived[0].priority).toBe('high')
    state().restoreArchived(id)
    expect(find('C').priority).toBe('high')
    expect(find('A').priority).toBeNull()
  })

  it('is shown in the list view', () => {
    state().addTask('A')
    state().addTask('B')
    state().setPriority(find('A').id, 'medium')
    window.location.hash = '#list'
    render(<App />)
    const [a, b] = screen.getAllByRole('treeitem')
    expect(within(a).getByText('優先度：中')).toBeInTheDocument()
    expect(within(b).queryByText(/優先度/)).not.toBeInTheDocument()
  })

  it('reads data saved by version 7 as having no priority', async () => {
    const task = {
      id: 'a',
      title: '旧',
      status: 'doing',
      description: '説明',
      createdAt: 1,
      startedAt: 2,
      doneAt: null,
      parentId: null,
    }
    const old = { ...task, id: 'b', status: 'done', doneAt: 3 }
    const wipLimits = { todo: null, doing: 2 }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ state: { tasks: [task], archived: [old], wipLimits }, version: 7 }),
    )
    await useBoardStore.persist.rehydrate()
    expect(state().tasks).toEqual([{ ...task, priority: null }])
    expect(state().archived).toEqual([{ ...old, priority: null }])
    expect(state().wipLimits).toEqual(wipLimits)
  })
})
