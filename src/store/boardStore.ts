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
  description: string
  createdAt: number
  // When the task last entered Done; null while it is not Done
  doneAt: number | null
}

// Columns that can have a WIP limit (Done is the end of the flow, so it has none)
export const WIP_STATUSES = ['todo', 'doing'] as const satisfies readonly Status[]
export type WipStatus = (typeof WIP_STATUSES)[number]
export type WipLimits = Record<WipStatus, number | null>

export const DEFAULT_WIP_LIMITS: WipLimits = { todo: null, doing: null }

export const isOverWipLimit = (count: number, limit: number | null) =>
  limit !== null && count > limit

export type DeletedTask = { task: Task; index: number }

type BoardState = {
  tasks: Task[]
  wipLimits: WipLimits
  // Last deleted task, kept in memory only so it can be undone
  lastDeleted: DeletedTask | null
  addTask: (title: string) => void
  moveTask: (id: string, status: Status) => void
  renameTask: (id: string, title: string) => void
  setDescription: (id: string, description: string) => void
  deleteTask: (id: string) => void
  undoDelete: () => void
  dismissUndo: () => void
  setWipLimit: (status: WipStatus, limit: number | null) => void
}

type PersistedState = Pick<BoardState, 'tasks' | 'wipLimits'>
type PersistedV1 = { tasks: Omit<Task, 'description' | 'doneAt'>[] }
type PersistedV2 = { tasks: Omit<Task, 'description' | 'doneAt'>[]; wipLimits: WipLimits }
type PersistedV3 = { tasks: Omit<Task, 'doneAt'>[]; wipLimits: WipLimits }

export const STORAGE_KEY = 'ai-self-loop-kanban'

export const useBoardStore = create<BoardState>()(
  persist(
    (set) => ({
      tasks: [],
      wipLimits: DEFAULT_WIP_LIMITS,
      lastDeleted: null,
      addTask: (title) => {
        const trimmed = title.trim()
        if (!trimmed) return
        set((state) => ({
          tasks: [
            ...state.tasks,
            {
              id: crypto.randomUUID(),
              title: trimmed,
              description: '',
              status: 'todo',
              createdAt: Date.now(),
              doneAt: null,
            },
          ],
        }))
      },
      moveTask: (id, status) =>
        set((state) => ({
          tasks: state.tasks.map((t) => {
            if (t.id !== id || t.status === status) return t
            return { ...t, status, doneAt: status === 'done' ? Date.now() : null }
          }),
        })),
      renameTask: (id, title) => {
        const trimmed = title.trim()
        if (!trimmed) return
        set((state) => ({
          tasks: state.tasks.map((t) => (t.id === id ? { ...t, title: trimmed } : t)),
        }))
      },
      setDescription: (id, description) =>
        set((state) => ({
          tasks: state.tasks.map((t) =>
            t.id === id ? { ...t, description: description.trim() } : t,
          ),
        })),
      deleteTask: (id) =>
        set((state) => {
          const index = state.tasks.findIndex((t) => t.id === id)
          if (index === -1) return state
          return {
            tasks: state.tasks.filter((t) => t.id !== id),
            lastDeleted: { task: state.tasks[index], index },
          }
        }),
      undoDelete: () =>
        set((state) => {
          if (!state.lastDeleted) return state
          const { task, index } = state.lastDeleted
          const tasks = [...state.tasks]
          tasks.splice(Math.min(index, tasks.length), 0, task)
          return { tasks, lastDeleted: null }
        }),
      dismissUndo: () => set({ lastDeleted: null }),
      setWipLimit: (status, limit) => {
        if (limit !== null && (!Number.isInteger(limit) || limit < 1)) return
        set((state) => ({ wipLimits: { ...state.wipLimits, [status]: limit } }))
      },
    }),
    {
      name: STORAGE_KEY,
      // lastDeleted is session-only and is not saved
      partialize: (state): PersistedState => ({ tasks: state.tasks, wipLimits: state.wipLimits }),
      version: 4,
      migrate: (persisted, version) => {
        let data = persisted
        // v1 -> v2: add WIP limits, keep tasks as they are
        if (version < 2) {
          data = { tasks: (data as PersistedV1).tasks ?? [], wipLimits: DEFAULT_WIP_LIMITS }
        }
        // v2 -> v3: tasks get an empty description
        if (version < 3) {
          const v2 = data as PersistedV2
          data = { ...v2, tasks: v2.tasks.map((t) => ({ ...t, description: '' })) }
        }
        // v3 -> v4: completion time is unknown for tasks that were already Done
        if (version < 4) {
          const v3 = data as PersistedV3
          data = { ...v3, tasks: v3.tasks.map((t) => ({ ...t, doneAt: null })) }
        }
        return data as PersistedState
      },
    },
  ),
)
