import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from './App'

describe('App', () => {
  it('adds a task and moves it across columns', async () => {
    const user = userEvent.setup()
    render(<App />)

    await user.type(screen.getByLabelText('新しいタスクのタイトル'), 'テストを書く')
    await user.click(screen.getByRole('button', { name: '追加' }))
    expect(within(screen.getByTestId('column-todo')).getByText('テストを書く')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '「テストを書く」をDoingへ進める' }))
    expect(within(screen.getByTestId('column-doing')).getByText('テストを書く')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '「テストを書く」を削除' }))
    expect(screen.queryByText('テストを書く')).not.toBeInTheDocument()
  })
})
