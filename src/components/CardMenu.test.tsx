import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'
import { menuButton } from '../test-utils'

const setup = () => {
  useBoardStore.getState().addTask('A')
  const user = userEvent.setup()
  render(<App />)
  return user
}
const item = (name: string) => screen.getByRole('menuitem', { name })

describe('CardMenu', () => {
  it('leaves only the move buttons and the menu button on the card', () => {
    useBoardStore.getState().addTask('A')
    useBoardStore.getState().moveTask(useBoardStore.getState().tasks[0].id, 'doing')
    render(<App />)
    const buttons = within(screen.getByTestId('task-card')).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['↑', '↓', '←', '→', '…'])
  })

  it('opens with the first item focused and moves with the keyboard', async () => {
    const user = setup()
    const button = menuButton('A')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    button.focus()
    await user.keyboard('{Enter}')
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(item('「A」の説明を開く')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(item('「A」のタイトルを編集')).toHaveFocus()
    await user.keyboard('{End}')
    expect(item('「A」を削除')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(item('「A」の説明を開く')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(item('「A」を削除')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(item('「A」の説明を開く')).toHaveFocus()
  })

  it('closes with Escape and returns focus to the menu button', async () => {
    const user = setup()
    menuButton('A').focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(menuButton('A')).toHaveFocus()
  })

  it('closes on a click outside, on Tab, and on a second click', async () => {
    const user = setup()
    await user.click(menuButton('A'))
    await user.click(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await user.click(menuButton('A'))
    await user.tab()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await user.click(menuButton('A'))
    await user.click(menuButton('A'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('saves a title being edited when the menu is opened', async () => {
    const user = setup()
    await user.dblClick(screen.getByText('A'))
    await user.type(screen.getByLabelText('「A」の新しいタイトル'), 'BC')
    await user.click(menuButton('A'))
    expect(useBoardStore.getState().tasks[0].title).toBe('ABC')
    expect(item('「ABC」の説明を開く')).toHaveFocus()
  })
})
