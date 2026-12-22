import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { serializeBoard } from '../store/backup'
import {
  DEFAULT_WIP_LIMITS,
  STORAGE_KEY,
  useBoardStore,
  type PersistedState,
  type Task,
} from '../store/boardStore'
import { chooseFromMenu } from '../test-utils'

const task = (id: string, title: string, over: Partial<Task> = {}): Task => ({
  id,
  title,
  description: '',
  status: 'todo',
  createdAt: 1,
  startedAt: null,
  doneAt: null,
  parentId: null,
  priority: null,
  ...over,
})
const current: PersistedState = {
  tasks: [task('1', '今のタスク')],
  archived: [],
  wipLimits: DEFAULT_WIP_LIMITS,
  stalledAfterDays: 3,
}
const saved: PersistedState = {
  tasks: [task('1', '戻すタスク', { description: '元の説明' }), task('2', '別のタスク')],
  archived: [task('3', '済み', { status: 'done', doneAt: 2 })],
  wipLimits: { todo: null, doing: 3 },
  stalledAfterDays: 7,
}
const setup = () => {
  useBoardStore.setState(current)
  render(<App />)
  return userEvent.setup()
}
const jsonFile = (text: string) => new File([text], 'backup.json', { type: 'application/json' })
const fileInput = () => screen.getByLabelText('読み込むファイル')
const importButton = () => screen.getByRole('button', { name: 'ファイルからボードのデータを読み込む' })
const message = () => screen.getByRole('status', { name: '書き出しと読み込みの結果' })
const findConfirm = () => screen.findByRole('alertdialog', { name: '読み込みの確認' })
const board = () => {
  const { tasks, archived, wipLimits, stalledAfterDays } = useBoardStore.getState()
  return { tasks, archived, wipLimits, stalledAfterDays }
}

afterEach(() => vi.restoreAllMocks())

describe('BoardBackup', () => {
  it('downloads the board as a dated JSON file', async () => {
    const user = setup()
    let blob: Blob | undefined
    let fileName = ''
    URL.createObjectURL = vi.fn((b: Blob) => {
      blob = b
      return 'blob:test'
    })
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      fileName = this.download
    })
    await user.click(screen.getByRole('button', { name: 'ボードのデータをファイルに書き出す' }))
    expect(fileName).toMatch(/^kanban-\d{4}-\d{2}-\d{2}\.json$/)
    expect(await blob!.text()).toBe(serializeBoard(current))
    expect(message()).toHaveTextContent('カード1件・アーカイブ済み0件を書き出しました')
  })

  it('asks first, then replaces the board and saves it', async () => {
    const user = setup()
    await user.type(screen.getByLabelText('タスクを検索'), '今の')
    await user.upload(fileInput(), jsonFile(serializeBoard(saved)))
    expect(await findConfirm()).toHaveAccessibleDescription(
      /今のボード（カード1件・アーカイブ済み0件）を、「backup\.json」の内容（カード2件・アーカイブ済み1件）/,
    )
    expect(board()).toEqual(current)

    await user.click(screen.getByRole('button', { name: '置き換える' }))
    expect(board()).toEqual(saved)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).state).toEqual(saved)
    expect(screen.getAllByTestId('task-card')).toHaveLength(2)
    expect(message()).toHaveTextContent('カード2件・アーカイブ済み1件を読み込みました')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(importButton()).toHaveFocus()
  })

  it('changes nothing when cancelled with the button or Escape', async () => {
    const user = setup()
    for (const cancel of ['{Enter}', '{Escape}']) {
      await user.upload(fileInput(), jsonFile(serializeBoard(saved)))
      await findConfirm()
      expect(screen.getByRole('button', { name: 'キャンセル' })).toHaveFocus()
      await user.keyboard(cancel)
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(importButton()).toHaveFocus()
      expect(board()).toEqual(current)
    }
  })

  it('explains why a file cannot be read and keeps the board', async () => {
    const user = setup()
    await user.upload(fileInput(), jsonFile('{ 壊れた'))
    await vi.waitFor(() =>
      expect(message()).toHaveTextContent('「backup.json」を読み込めません。このアプリで書き出した'),
    )
    await user.upload(fileInput(), jsonFile(JSON.stringify({ version: 99, state: saved })))
    await vi.waitFor(() => expect(message()).toHaveTextContent('新しい版のアプリ'))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(board()).toEqual(current)
  })

  it('does not let an open description draft overwrite the imported one', async () => {
    const user = setup()
    await chooseFromMenu(user, '今のタスク', '「今のタスク」の説明を開く')
    await user.keyboard('古い下書き')
    await user.upload(fileInput(), jsonFile(serializeBoard(saved)))
    await findConfirm()
    await user.click(screen.getByRole('button', { name: '置き換える' }))
    expect(screen.queryByLabelText('「戻すタスク」の説明')).not.toBeInTheDocument()
    expect(board()).toEqual(saved)
  })
})
