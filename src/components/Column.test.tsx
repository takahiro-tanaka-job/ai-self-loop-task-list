import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from '../App'
import { useBoardStore } from '../store/boardStore'

// jsdom has no DataTransfer, so use a minimal stand-in
const makeDataTransfer = () => {
  const data = new Map<string, string>()
  return {
    get types() {
      return [...data.keys()]
    },
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    dropEffect: 'none',
    effectAllowed: 'all',
  }
}

const setup = () => {
  useBoardStore.getState().addTask('ドラッグするタスク')
  render(<App />)
  return { card: screen.getByText('ドラッグするタスク').closest('li')!, dataTransfer: makeDataTransfer() }
}

describe('Column drag and drop', () => {
  it('moves a dropped card to the target column', () => {
    const { card, dataTransfer } = setup()
    const doing = screen.getByTestId('column-doing')
    fireEvent.dragStart(card, { dataTransfer })
    fireEvent.dragOver(doing, { dataTransfer })
    fireEvent.drop(doing, { dataTransfer })
    expect(useBoardStore.getState().tasks[0].status).toBe('doing')
  })

  it('highlights the column while a card is dragged over it', () => {
    const { card, dataTransfer } = setup()
    const done = screen.getByTestId('column-done')
    fireEvent.dragStart(card, { dataTransfer })
    fireEvent.dragOver(done, { dataTransfer })
    expect(done).toHaveClass('drag-over')
    fireEvent.dragLeave(done, { dataTransfer, relatedTarget: document.body })
    expect(done).not.toHaveClass('drag-over')
  })

  it('keeps the task in place when dropped on its own column', () => {
    const { card, dataTransfer } = setup()
    const todo = screen.getByTestId('column-todo')
    const before = useBoardStore.getState().tasks
    fireEvent.dragStart(card, { dataTransfer })
    fireEvent.drop(todo, { dataTransfer })
    expect(useBoardStore.getState().tasks).toBe(before)
  })

  it('ignores drags that are not tasks', () => {
    setup()
    const doing = screen.getByTestId('column-doing')
    const dataTransfer = makeDataTransfer()
    dataTransfer.setData('text/plain', 'hello')
    fireEvent.dragOver(doing, { dataTransfer })
    expect(doing).not.toHaveClass('drag-over')
  })
})
