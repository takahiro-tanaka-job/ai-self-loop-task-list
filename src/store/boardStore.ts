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

type BoardState = {
  tasks: Task[]
  addTask: (title: string) => void
  moveTask: (id: string, status: Status) => void
  renameTask: (id: string, title: string) => void
  deleteTask: (id: string) => void
}

export const STORAGE_KEY = 'ai-self-loop-kanban'

export const useBoardStore = create<BoardState>()(
  persist(
    (set) => ({
      tasks: [],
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
    }),
    { name: STORAGE_KEY, version: 1 },
  ),
)
