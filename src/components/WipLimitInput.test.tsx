import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'

const addDoing = (n: number) => {
  const { addTask, moveTask } = useBoardStore.getState()
  for (let i = 0; i < n; i++) addTask(`作業${i + 1}`)
  for (const t of useBoardStore.getState().tasks) moveTask(t.id, 'doing')
}

describe('WIP limit UI', () => {
  it('sets a limit from the keyboard and shows count / limit', async () => {
    addDoing(2)
    const user = userEvent.setup()
    render(<App />)
    await user.type(screen.getByLabelText('DoingのWIP上限'), '3')
    expect(useBoardStore.getState().wipLimits.doing).toBe(3)
    expect(screen.getByTestId('count-doing')).toHaveTextContent('2 / 3')
    expect(screen.getByTestId('column-doing')).not.toHaveClass('over-limit')
  })

  it('does not warn at the limit and warns above it', () => {
    addDoing(3)
    useBoardStore.getState().setWipLimit('doing', 3)
    render(<App />)
    expect(screen.getByTestId('column-doing')).not.toHaveClass('over-limit')

    act(() => useBoardStore.getState().setWipLimit('doing', 2))
    expect(screen.getByTestId('column-doing')).toHaveClass('over-limit')
    expect(screen.getByText('WIP上限（2）を超えています')).toBeInTheDocument()
  })

  it('removes the limit when the input is cleared', async () => {
    useBoardStore.getState().setWipLimit('doing', 2)
    const user = userEvent.setup()
    render(<App />)
    await user.clear(screen.getByLabelText('DoingのWIP上限'))
    expect(useBoardStore.getState().wipLimits.doing).toBeNull()
  })

  it('has no WIP limit on Done', () => {
    render(<App />)
    expect(screen.queryByLabelText('DoneのWIP上限')).not.toBeInTheDocument()
  })
})
