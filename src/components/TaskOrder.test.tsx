import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'

const setup = () => {
  for (const title of ['A', 'B', 'C']) useBoardStore.getState().addTask(title)
  const user = userEvent.setup()
  render(<App />)
  return user
}
const titles = () => useBoardStore.getState().tasks.map((t) => t.title)

describe('Reordering with buttons', () => {
  it('moves a card one step per key press and keeps focus on the button', async () => {
    const user = setup()
    const down = screen.getByRole('button', { name: '「A」を下へ' })
    down.focus()
    await user.keyboard('{Enter}')
    expect(titles()).toEqual(['B', 'A', 'C'])
    await user.keyboard('{Enter}')
    expect(titles()).toEqual(['B', 'C', 'A'])
    expect(down).toHaveFocus()
    expect(down).toHaveAttribute('aria-disabled', 'true')
  })

  it('marks only the edge buttons as disabled and ignores them', async () => {
    const user = setup()
    const up = screen.getByRole('button', { name: '「A」を上へ' })
    expect(up).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: '「C」を下へ' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: '「B」を上へ' })).toHaveAttribute('aria-disabled', 'false')
    expect(screen.getByRole('button', { name: '「B」を下へ' })).toHaveAttribute('aria-disabled', 'false')
    await user.click(up)
    expect(titles()).toEqual(['A', 'B', 'C'])
  })
})
