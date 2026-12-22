import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { STORAGE_KEY, useBoardStore } from '../store/boardStore'

const alert = () => screen.getByRole('alert', { name: '保存の状態' })
const savedTitles = () =>
  JSON.parse(localStorage.getItem(STORAGE_KEY)!).state.tasks.map((t: { title: string }) => t.title)
const addTask = (user: ReturnType<typeof userEvent.setup>, title: string) =>
  user.type(screen.getByLabelText('新しいタスクのタイトル'), `${title}{Enter}`)
const failToSave = () =>
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })

afterEach(() => vi.restoreAllMocks())

describe('SaveError', () => {
  it('says nothing while the board is saved', async () => {
    const user = userEvent.setup()
    render(<App />)
    await addTask(user, '保存できる')
    expect(savedTitles()).toEqual(['保存できる'])
    expect(alert()).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: '今の内容を書き出す' })).not.toBeInTheDocument()
  })

  it('reports a failed save and still completes the action', async () => {
    const user = userEvent.setup()
    render(<App />)
    failToSave()
    await addTask(user, '保存できない')
    expect(alert()).toHaveTextContent('保存できませんでした')
    expect(screen.getByTestId('task-card')).toHaveTextContent('保存できない')
    expect(screen.getByLabelText('新しいタスクのタイトル')).toHaveValue('')
  })

  it('exports the unsaved changes from the message', async () => {
    const user = userEvent.setup()
    render(<App />)
    failToSave()
    await addTask(user, '保存できない')
    let blob: Blob | undefined
    URL.createObjectURL = vi.fn((b: Blob) => {
      blob = b
      return 'blob:test'
    })
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await user.click(screen.getByRole('button', { name: '今の内容を書き出す' }))
    expect(await blob!.text()).toContain('保存できない')
  })

  it('goes away once a later change is saved, together with the earlier ones', async () => {
    const user = userEvent.setup()
    render(<App />)
    const spy = failToSave()
    await addTask(user, '1つ目')
    spy.mockRestore()
    await addTask(user, '2つ目')
    expect(alert()).toBeEmptyDOMElement()
    expect(savedTitles()).toEqual(['1つ目', '2つ目'])
  })

  it('opens and reports the same when the browser blocks storage', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    await useBoardStore.persist.rehydrate()
    const user = userEvent.setup()
    render(<App />)
    expect(alert()).toBeEmptyDOMElement()
    await addTask(user, '保存できない')
    expect(screen.getByTestId('task-card')).toHaveTextContent('保存できない')
    expect(alert()).toHaveTextContent('保存できませんでした')
  })
})
