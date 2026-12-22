import { act, render, screen, waitFor } from '@testing-library/react'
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

  const setupWithDescription = () => {
    const user = setup()
    const { tasks, setDescription } = useBoardStore.getState()
    act(() => setDescription(tasks[0].id, '3ページで'))
    return user
  }
  const openButton = () => screen.getByRole('button', { name: '説明あり：「資料作成」の説明を開く' })
  const closeButton = () => screen.getByRole('button', { name: '「資料作成」の説明を閉じる' })
  const field = () => screen.getByLabelText('「資料作成」の説明')

  it('opens the description from the marker with one press', async () => {
    const user = setupWithDescription()
    await user.click(openButton())
    expect(field()).toHaveFocus()
    expect(field()).toHaveValue('3ページで')
  })

  it('saves and closes from the same button, which keeps the focus', async () => {
    const user = setupWithDescription()
    await user.click(openButton())
    await user.type(field(), 'まとめる')
    await user.click(closeButton())
    expect(useBoardStore.getState().tasks[0].description).toBe('3ページでまとめる')
    expect(screen.queryByLabelText('「資料作成」の説明')).not.toBeInTheDocument()
    expect(openButton()).toHaveFocus()
  })

  it('moves the focus to the menu button when an emptied description is closed', async () => {
    const user = setupWithDescription()
    await user.click(openButton())
    await user.clear(field())
    await user.click(closeButton())
    expect(useBoardStore.getState().tasks[0].description).toBe('')
    expect(screen.queryByText('説明あり')).not.toBeInTheDocument()
    await waitFor(() => expect(menuButton('資料作成')).toHaveFocus())
  })
})
