import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'
import { chooseFromMenu } from '../test-utils'
import { MOVE_MESSAGE_MS } from './MoveAnnouncer'

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const result = () => screen.getByRole('status', { name: '移動結果' })
const notice = () => screen.getByRole('status', { name: '通知' })
const idOf = (title: string) => useBoardStore.getState().tasks.find((t) => t.title === title)!.id

beforeEach(() => {
  for (const title of ['A', 'B', 'C']) useBoardStore.getState().addTask(title)
  render(<App />)
})

describe('Move announcement', () => {
  it('is empty until a card moves', () => {
    expect(result()).toBeEmptyDOMElement()
  })

  it('tells the new position after reordering in a column', () => {
    press('「A」を下へ')
    expect(result()).toHaveTextContent('「A」を To Do の 2/3 番目に移動しました')
    press('「A」を上へ')
    expect(result()).toHaveTextContent('「A」を To Do の 1/3 番目に移動しました')
  })

  it('tells the new column and position after moving across columns', () => {
    press('「A」をDoingへ進める')
    press('「C」をDoingへ進める')
    expect(result()).toHaveTextContent('「C」を Doing の 2/2 番目に移動しました')
    press('「C」をTo Doへ戻す')
    expect(result()).toHaveTextContent('「C」を To Do の 2/2 番目に移動しました')
  })

  it('tells where a card was dropped', () => {
    act(() => useBoardStore.getState().placeTask(idOf('C'), 'todo', idOf('B')))
    expect(result()).toHaveTextContent('「C」を To Do の 2/3 番目に移動しました')
  })

  it('counts cards hidden by the search, like the number in the column header', () => {
    act(() => useBoardStore.getState().setQuery('C'))
    press('「C」をDoingへ進める')
    press('「C」をTo Doへ戻す')
    expect(result()).toHaveTextContent('「C」を To Do の 3/3 番目に移動しました')
  })

  it('says nothing when the card cannot move', () => {
    press('「A」を上へ')
    act(() => useBoardStore.getState().placeTask(idOf('A'), 'todo', idOf('B')))
    expect(result()).toBeEmptyDOMElement()
  })
})

describe('Move announcement next to other messages', () => {
  it('leaves the deletion notice and its undo button in place', async () => {
    await chooseFromMenu(userEvent.setup(), 'A', '「A」を削除')
    press('「B」をDoingへ進める')
    expect(notice()).toHaveTextContent('「A」を削除しました')
    expect(notice()).not.toHaveTextContent('移動しました')
    expect(result()).toHaveTextContent('「B」を Doing の 1/1 番目に移動しました')
  })

  it('is cleared by a later deletion or archiving', async () => {
    press('「B」をDoingへ進める')
    await chooseFromMenu(userEvent.setup(), 'A', '「A」を削除')
    expect(result()).toBeEmptyDOMElement()
    press('「B」をDoneへ進める')
    expect(result()).not.toBeEmptyDOMElement()
    press('Doneのタスクをすべてアーカイブ')
    expect(result()).toBeEmptyDOMElement()
  })

  it('does not replace the WIP warning', () => {
    act(() => useBoardStore.getState().setWipLimit('doing', 1))
    press('「A」をDoingへ進める')
    press('「B」をDoingへ進める')
    expect(screen.getByTestId('column-doing')).toHaveTextContent('WIP上限（1）を超えています')
    expect(result()).toHaveTextContent('「B」を Doing の 2/2 番目に移動しました')
  })
})

describe('Move announcement timing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('disappears some time after the last move', () => {
    press('「A」を下へ')
    act(() => vi.advanceTimersByTime(MOVE_MESSAGE_MS - 1))
    press('「A」を下へ')
    act(() => vi.advanceTimersByTime(MOVE_MESSAGE_MS - 1))
    expect(result()).toHaveTextContent('「A」を To Do の 3/3 番目に移動しました')
    act(() => vi.advanceTimersByTime(1))
    expect(result()).toBeEmptyDOMElement()
  })
})
