import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'
import { chooseFromMenu } from '../test-utils'

const setup = () => {
  useBoardStore.getState().addTask('元のタイトル')
  const user = userEvent.setup()
  render(<App />)
  return user
}

describe('TaskCard title editing', () => {
  it('opens an input filled with the current title', async () => {
    const user = setup()
    await chooseFromMenu(user, '元のタイトル', '「元のタイトル」のタイトルを編集')
    const input = screen.getByLabelText('「元のタイトル」の新しいタイトル')
    expect(input).toHaveValue('元のタイトル')
    expect(input).toHaveFocus()
  })

  it('saves a trimmed title on Enter', async () => {
    const user = setup()
    await chooseFromMenu(user, '元のタイトル', '「元のタイトル」のタイトルを編集')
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
    await chooseFromMenu(user, '元のタイトル', '「元のタイトル」のタイトルを編集')
    await user.clear(screen.getByLabelText('「元のタイトル」の新しいタイトル'))
    await user.keyboard('{Enter}')
    expect(screen.getByText('元のタイトル')).toBeInTheDocument()
  })

  it('cancels with Escape', async () => {
    const user = setup()
    await chooseFromMenu(user, '元のタイトル', '「元のタイトル」のタイトルを編集')
    await user.type(screen.getByLabelText('「元のタイトル」の新しいタイトル'), '追記{Escape}')
    expect(screen.getByText('元のタイトル')).toBeInTheDocument()
    expect(useBoardStore.getState().tasks[0].title).toBe('元のタイトル')
  })
})

// Chrome and Firefox set isComposing. Safari ends the composition first and leaves only keyCode 229.
describe.each([
  ['isComposing', { isComposing: true, keyCode: 229 }],
  ['keyCode 229 only (Safari)', { isComposing: false, keyCode: 229 }],
])('IME conversion keys: %s', (_name, ime) => {
  // Returns true when the app left the key to the IME
  const pressImeKey = (element: HTMLElement, key: string) => {
    const event = createEvent.keyDown(element, { key, ...ime })
    fireEvent(element, event)
    return !event.defaultPrevented
  }

  it('keeps editing on the Enter that confirms the conversion, then saves on the next Enter', async () => {
    const user = setup()
    await chooseFromMenu(user, '元のタイトル', '「元のタイトル」のタイトルを編集')
    const input = screen.getByLabelText('「元のタイトル」の新しいタイトル')
    await user.clear(input)
    await user.type(input, '会議の準備')

    expect(pressImeKey(input, 'Enter')).toBe(true)
    expect(input).toBeInTheDocument()
    expect(input).toHaveFocus()
    expect(useBoardStore.getState().tasks[0].title).toBe('元のタイトル')

    await user.keyboard('{Enter}')
    expect(input).not.toBeInTheDocument()
    expect(useBoardStore.getState().tasks[0].title).toBe('会議の準備')
  })

  it('keeps editing on the Escape that cancels the conversion', async () => {
    const user = setup()
    await chooseFromMenu(user, '元のタイトル', '「元のタイトル」のタイトルを編集')
    const input = screen.getByLabelText('「元のタイトル」の新しいタイトル')
    await user.type(input, '追記')

    expect(pressImeKey(input, 'Escape')).toBe(true)
    expect(input).toHaveValue('元のタイトル追記')
    expect(input).toHaveFocus()
  })

  it('keeps the search query and the subtask form on Escape', async () => {
    const user = setup()
    const search = screen.getByLabelText('タスクを検索')
    await user.type(search, '元')
    pressImeKey(search, 'Escape')
    expect(search).toHaveValue('元')

    await chooseFromMenu(user, '元のタイトル', '「元のタイトル」に子タスクを追加')
    const subtask = screen.getByLabelText('「元のタイトル」の子タスクのタイトル')
    pressImeKey(subtask, 'Escape')
    expect(subtask).toBeInTheDocument()
  })
})
