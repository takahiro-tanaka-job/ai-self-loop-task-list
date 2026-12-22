import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { STORAGE_KEY, useBoardStore, type Task } from '../store/boardStore'

const DAY = 86_400_000
const LABEL = 'Doingで滞留とみなす日数'

const started = (id: string, daysAgo: number): Task => ({
  id,
  title: `タスク${id}`,
  description: '',
  status: 'doing',
  createdAt: 0,
  // An hour more, so that the exact time of the test does not matter
  startedAt: Date.now() - daysAgo * DAY - DAY / 24,
  doneAt: null,
  parentId: null,
  priority: null,
})
const card = (id: string) => screen.getByText(`タスク${id}`).closest('li')!
const input = () => screen.getByRole('spinbutton', { name: LABEL })
const days = () => useBoardStore.getState().stalledAfterDays

describe('Days until a card is stalled', () => {
  it('starts at 3 days and re-marks the cards as soon as it changes', async () => {
    useBoardStore.setState({ tasks: [started('1', 1), started('2', 4)] })
    const user = userEvent.setup()
    render(<App />)
    expect(input()).toHaveValue(3)
    expect(card('1')).not.toHaveClass('stalled')
    expect(card('2')).toHaveClass('stalled')

    await user.clear(input())
    await user.type(input(), '1')
    expect(card('1')).toHaveTextContent('滞留 着手から 1日')

    await user.clear(input())
    await user.type(input(), '5')
    expect(card('1')).not.toHaveClass('stalled')
    expect(card('2')).not.toHaveClass('stalled')
  })

  it('marks no card when it is empty, but still shows the time since work began', async () => {
    useBoardStore.setState({ tasks: [started('1', 50)] })
    const user = userEvent.setup()
    render(<App />)
    await user.clear(input())
    expect(days()).toBeNull()
    expect(input()).toHaveAttribute('placeholder', 'なし')
    expect(card('1')).not.toHaveClass('stalled')
    expect(card('1')).toHaveTextContent('着手から 50日')
    expect(card('1')).not.toHaveTextContent('滞留')
  })

  it.each(['0', '-1', '1.5'])('ignores %s', (value) => {
    render(<App />)
    fireEvent.change(input(), { target: { value } })
    expect(days()).toBe(3)
    expect(input()).toHaveValue(3)
  })

  it('is only on Doing', () => {
    render(<App />)
    expect(within(screen.getByTestId('column-doing')).getByLabelText(LABEL)).toBeInTheDocument()
    expect(screen.getAllByLabelText(LABEL)).toHaveLength(1)
  })

  it('is saved, and data saved by version 8 starts at 3 days', async () => {
    const { tasks, archived, wipLimits, setStalledAfterDays } = useBoardStore.getState()
    setStalledAfterDays(7)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({
      version: 9,
      state: { stalledAfterDays: 7 },
    })
    const v8 = { tasks: [started('1', 4)], archived, wipLimits: { ...wipLimits, doing: 2 } }
    expect(tasks).toEqual([])
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: v8, version: 8 }))
    await useBoardStore.persist.rehydrate()
    expect(days()).toBe(3)
    expect(useBoardStore.getState()).toMatchObject(v8)
  })
})
