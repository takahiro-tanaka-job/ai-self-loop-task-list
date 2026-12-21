import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'

const setup = () => {
  useBoardStore.getState().addTask('元のタイトル')
  const user = userEvent.setup()
  render(<App />)
  return user
}

describe('TaskCard title editing', () => {
  it('opens an input filled with the current title', async () => {
    const user = setup()
    await user.click(screen.getByRole('button', { name: '「元のタイトル」のタイトルを編集' }))
    const input = screen.getByLabelText('「元のタイトル」の新しいタイトル')
    expect(input).toHaveValue('元のタイトル')
    expect(input).toHaveFocus()
  })

  it('saves a trimmed title on Enter', async () => {
    const user = setup()
    await user.click(screen.getByRole('button', { name: '「元のタイトル」のタイトルを編集' }))
    const input = screen.getByLabelText('「元のタイトル」の新しいタイトル')
    await user.clear(input)
    await user.type(input, '  直したタイトル  {Enter}')
    expect(screen.getByText('直したタイトル')).toBeInTheDocument()
    expect(useBoardStore.getState().tasks[0].title).toBe('直したタイトル')
  })

  it('saves on blur', async () => {
    const user = setup()
    await user.dblClick(screen.getByText('元のタイトル'))
    const input = screen.getByLabelText('「元のタイトル」の新しいタイトル')
    await user.clear(input)
    await user.type(input, 'フォーカスを外して保存')
    await user.click(document.body)
    expect(screen.getByText('フォーカスを外して保存')).toBeInTheDocument()
  })

  it('keeps the original title when confirmed empty', async () => {
    const user = setup()
    await user.click(screen.getByRole('button', { name: '「元のタイトル」のタイトルを編集' }))
    await user.clear(screen.getByLabelText('「元のタイトル」の新しいタイトル'))
    await user.keyboard('{Enter}')
    expect(screen.getByText('元のタイトル')).toBeInTheDocument()
  })

  it('cancels with Escape', async () => {
    const user = setup()
    await user.click(screen.getByRole('button', { name: '「元のタイトル」のタイトルを編集' }))
    await user.type(screen.getByLabelText('「元のタイトル」の新しいタイトル'), '追記{Escape}')
    expect(screen.getByText('元のタイトル')).toBeInTheDocument()
    expect(useBoardStore.getState().tasks[0].title).toBe('元のタイトル')
  })
})
