import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'
import { chooseFromMenu, menuButton } from '../test-utils'

const setup = () => {
  useBoardStore.getState().addTask('資料作成')
  const user = userEvent.setup()
  render(<App />)
  return user
}

describe('Task description', () => {
  it('opens and closes the description field', async () => {
    const user = setup()
    await chooseFromMenu(user, '資料作成', '「資料作成」の説明を開く')
    expect(screen.getByLabelText('「資料作成」の説明')).toHaveFocus()
    await chooseFromMenu(user, '資料作成', '「資料作成」の説明を閉じる')
    expect(screen.queryByLabelText('「資料作成」の説明')).not.toBeInTheDocument()
    expect(menuButton('資料作成')).toHaveFocus()
  })

  it('saves the description on blur and marks the card', async () => {
    const user = setup()
    await chooseFromMenu(user, '資料作成', '「資料作成」の説明を開く')
    await user.type(screen.getByLabelText('「資料作成」の説明'), '  3ページで  ')
    await user.tab()
    expect(useBoardStore.getState().tasks[0].description).toBe('3ページで')

    await chooseFromMenu(user, '資料作成', '「資料作成」の説明を閉じる')
    expect(screen.getByText('説明あり')).toBeInTheDocument()
  })

  it('shows no marker when there is no description', () => {
    setup()
    expect(screen.queryByText('説明あり')).not.toBeInTheDocument()
  })
})
