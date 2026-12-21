import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export const STATUSES = ['todo', 'doing', 'done'] as const
export type Status = (typeof STATUSES)[number]

export const STATUS_LABELS: Record<Status, string> = {
  todo: 'To Do',
  doing: 'Doing',
  done: 'Done',
}

export type Task = {
  id: string
  title: string
  status: Status
  createdAt: number
}

// Columns that can have a WIP limit (Done is the end of the flow, so it has none)
export const WIP_STATUSES = ['todo', 'doing'] as const satisfies readonly Status[]
export type WipStatus = (typeof WIP_STATUSES)[number]
export type WipLimits = Record<WipStatus, number | null>

export const DEFAULT_WIP_LIMITS: WipLimits = { todo: null, doing: null }

export const isOverWipLimit = (count: number, limit: number | null) =>
  limit !== null && count > limit

type BoardState = {
  tasks: Task[]
  wipLimits: WipLimits
  addTask: (title: string) => void
  moveTask: (id: string, status: Status) => void
  renameTask: (id: string, title: string) => void
  deleteTask: (id: string) => void
  setWipLimit: (status: WipStatus, limit: number | null) => void
}

type PersistedV1 = { tasks: Task[] }

export const STORAGE_KEY = 'ai-self-loop-kanban'

export const useBoardStore = create<BoardState>()(
  persist(
    (set) => ({
      tasks: [],
      wipLimits: DEFAULT_WIP_LIMITS,
      addTask: (title) => {
        const trimmed = title.trim()
        if (!trimmed) return
        set((state) => ({
          tasks: [
            ...state.tasks,
            { id: crypto.randomUUID(), title: trimmed, status: 'todo', createdAt: Date.now() },
          ],
        }))
      },
      moveTask: (id, status) =>
        set((state) => ({
          tasks: state.tasks.map((t) => (t.id === id ? { ...t, status } : t)),
        })),
      renameTask: (id, title) => {
        const trimmed = title.trim()
        if (!trimmed) return
        set((state) => ({
          tasks: state.tasks.map((t) => (t.id === id ? { ...t, title: trimmed } : t)),
        }))
      },
      deleteTask: (id) =>
        set((state) => ({ tasks: state.tasks.filter((t) => t.id !== id) })),
      setWipLimit: (status, limit) => {
        if (limit !== null && (!Number.isInteger(limit) || limit < 1)) return
        set((state) => ({ wipLimits: { ...state.wipLimits, [status]: limit } }))
      },
    }),
    {
      name: STORAGE_KEY,
      version: 2,
      migrate: (persisted, version) => {
        // v1 -> v2: add WIP limits, keep tasks as they are
        if (version < 2) {
          const v1 = persisted as PersistedV1
          return { tasks: v1.tasks ?? [], wipLimits: DEFAULT_WIP_LIMITS }
        }
        return persisted as Pick<BoardState, 'tasks' | 'wipLimits'>
      },
    },
  ),
)
