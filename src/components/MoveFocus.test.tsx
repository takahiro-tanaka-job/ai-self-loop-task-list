import { act, createEvent, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'
import { TASK_DRAG_TYPE } from './dnd'
import { scopeHref } from './view'

const { addTask, setQuery } = useBoardStore.getState()
const tasks = () => useBoardStore.getState().tasks
const button = (name: string) => screen.getByRole('button', { name })

const setup = () => {
  const user = userEvent.setup()
  render(<App />)
  return user
}

afterEach(() => {
  window.location.hash = ''
  vi.restoreAllMocks()
})

describe('focus after moving a card to another column', () => {
  it('follows the card to the same button, or to the opposite one at the ends', async () => {
    addTask('A')
    addTask('B')
    const user = setup()
    act(() => button('「A」をDoingへ進める').focus())
    await user.keyboard('{Enter}')
    expect(button('「A」をDoneへ進める')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(tasks().find((t) => t.title === 'A')?.status).toBe('done')
    expect(button('「A」をDoingへ戻す')).toHaveFocus()
    await user.keyboard(' ')
    expect(button('「A」をTo Doへ戻す')).toHaveFocus()
    await user.keyboard(' ')
    expect(tasks().find((t) => t.title === 'A')?.status).toBe('todo')
    expect(button('「A」をDoingへ進める')).toHaveFocus()
  })

  it('ignores Enter while it is held down', () => {
    addTask('A')
    setup()
    const press = (repeat: boolean) => {
      const next = button('「A」をDoingへ進める')
      const event = createEvent.keyDown(next, { key: 'Enter', repeat })
      fireEvent(next, event)
      return event.defaultPrevented
    }
    expect(press(false)).toBe(false)
    expect(press(true)).toBe(true)
  })

  it('works during a search and while only subtasks are shown', async () => {
    addTask('親')
    addTask('子', tasks()[0].id)
    window.location.hash = scopeHref(tasks()[0].id)
    setQuery('子')
    const user = setup()
    act(() => button('「子」をDoingへ進める').focus())
    await user.keyboard('{Enter}')
    expect(button('「子」をDoneへ進める')).toHaveFocus()
  })

  it('scrolls to the card for the keyboard only', async () => {
    addTask('A')
    const user = setup()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    await user.click(button('「A」をDoingへ進める'))
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true })
    await user.keyboard('{Enter}')
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: false })
  })

  it('leaves the focus alone on drag and drop', () => {
    addTask('A')
    setup()
    const search = screen.getByLabelText('タスクを検索')
    act(() => search.focus())
    fireEvent.drop(screen.getByTestId('column-doing'), {
      dataTransfer: { types: [TASK_DRAG_TYPE], getData: () => tasks()[0].id },
    })
    expect(tasks()[0].status).toBe('doing')
    expect(search).toHaveFocus()
  })
})
