import {
  BOARD_VERSION,
  PRIORITIES,
  STATUSES,
  migrateBoard,
  persistedState,
  type PersistedState,
  type Task,
} from './boardStore'
import { hasValidParents } from './hierarchy'

// Same shape as the data in localStorage, so the same migration works for both
export const serializeBoard = (board: PersistedState) =>
  JSON.stringify({ version: BOARD_VERSION, state: persistedState(board) }, null, 2)

export const backupFileName = (date: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `kanban-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.json`
}

export type ParsedBackup = { ok: true; board: PersistedState } | { ok: false; error: string }

const NOT_A_BACKUP = 'このアプリで書き出したファイルではないか、内容が壊れています'
const TOO_NEW = '新しい版のアプリで書き出されたファイルです。ページを再読み込みしてから試してください'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isTask = (value: unknown): value is Task =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.id !== '' &&
  typeof value.title === 'string' &&
  value.title.trim() !== '' &&
  typeof value.description === 'string' &&
  STATUSES.some((status) => status === value.status) &&
  Number.isFinite(value.createdAt) &&
  (value.startedAt === null || Number.isFinite(value.startedAt)) &&
  (value.doneAt === null || Number.isFinite(value.doneAt)) &&
  (value.parentId === null || typeof value.parentId === 'string') &&
  (value.priority === null || PRIORITIES.some((priority) => priority === value.priority))

const isBoard = (value: unknown): value is PersistedState => {
  if (!isRecord(value) || !Array.isArray(value.tasks)) return false
  const tasks: unknown[] = value.tasks
  return (
    tasks.every(isTask) &&
    new Set(tasks.map((t) => t.id)).size === tasks.length &&
    hasValidParents(tasks)
  )
}

export const parseBackup = (text: string): ParsedBackup => {
  try {
    const file: unknown = JSON.parse(text)
    if (!isRecord(file) || !Number.isInteger(file.version)) return { ok: false, error: NOT_A_BACKUP }
    const version = Number(file.version)
    if (version > BOARD_VERSION) return { ok: false, error: TOO_NEW }
    if (version < 1 || !isRecord(file.state) || !Array.isArray(file.state.tasks)) {
      return { ok: false, error: NOT_A_BACKUP }
    }
    const board = migrateBoard(file.state, version)
    return isBoard(board) ? { ok: true, board } : { ok: false, error: NOT_A_BACKUP }
  } catch {
    return { ok: false, error: NOT_A_BACKUP }
  }
}
