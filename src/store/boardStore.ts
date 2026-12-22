import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { buildHierarchy, countOpen } from './hierarchy'
import { reportingStorage } from './saveStatus'

export const STATUSES = ['todo', 'doing', 'done'] as const
export type Status = (typeof STATUSES)[number]

export const STATUS_LABELS: Record<Status, string> = {
  todo: 'To Do',
  doing: 'Doing',
  done: 'Done',
}

// From the most to the least important
export const PRIORITIES = ['high', 'medium', 'low'] as const
export type Priority = (typeof PRIORITIES)[number]

export const PRIORITY_LABELS: Record<Priority, string> = { high: '高', medium: '中', low: '低' }

export type Task = {
  id: string
  title: string
  status: Status
  description: string
  createdAt: number
  // When work began: the first move to Doing since the task was last in To Do; null if unknown
  startedAt: number | null
  // When the task last entered Done; null while it is not Done
  doneAt: number | null
  // Task this one is a part of; null at the top of the hierarchy
  parentId: string | null
  // null when no priority is set; it never changes the order of the cards
  priority: Priority | null
}

// childIds: tasks that moved up one level when their parent was deleted
export type DeletedTask = { task: Task; index: number; childIds: string[] }

// Where a task ended up after its last move; position counts from 1 among the tasks with the same
// parent and status.
// openSubtasks: tasks below it that are not Done, counted only when the move finished the task
export type MovedTask = {
  title: string
  status: Status
  position: number
  total: number
  openSubtasks: number
}

// The new parent of a task; null when the task is now at the top of the hierarchy
export type ReparentedTask = { title: string; parentTitle: string | null }

const setParent = (tasks: Task[], ids: string[], parentId: string | null) =>
  tasks.map((t) => (ids.includes(t.id) ? { ...t, parentId } : t))

// Going back to To Do starts over; going back from Done keeps the start, so rework counts too
const startedAtAfterMove = (task: Task, status: Status) => {
  if (status === 'todo') return null
  if (status === 'doing') return task.startedAt ?? Date.now()
  return task.startedAt
}

// The tasks shown together in one column: same parent, same status. parentId null is the top level.
export const siblingsIn = (tasks: Task[], parentId: string | null, status: Status) =>
  tasks.filter((t) => t.parentId === parentId && t.status === status)

// Work on a subtask means its parents have begun too, so the top level never says To Do
// while something below it is moving
const startParents = (tasks: Task[], task: Task) => {
  const waiting = new Set(
    buildHierarchy(tasks)
      .ancestorsOf(task)
      .filter((t) => t.status === 'todo')
      .map((t) => t.id),
  )
  if (waiting.size === 0) return tasks
  return tasks.map((t): Task =>
    waiting.has(t.id) ? { ...t, status: 'doing', startedAt: Date.now() } : t,
  )
}

const canBeUnder = (tasks: Task[], id: string, parentId: string | null) => {
  if (parentId === null) return true
  const parent = tasks.find((t) => t.id === parentId)
  if (!parent || parentId === id) return false
  return !buildHierarchy(tasks)
    .ancestorsOf(parent)
    .some((t) => t.id === id)
}

// Array order is the display order, so a column's order is the order of its tasks in the array.
// Puts the task before `beforeId`, or at the end of the column when it is null.
// Returns the same array when nothing changes.
const placeTask = (
  tasks: Task[],
  id: string,
  status: Status,
  beforeId: string | null,
  parentId: string | null,
) => {
  const task = tasks.find((t) => t.id === id)
  if (!task || beforeId === id || !canBeUnder(tasks, id, parentId)) return tasks
  if (task.status === status && task.parentId === parentId) {
    const column = siblingsIn(tasks, parentId, status)
    const nextId = column[column.indexOf(task) + 1]?.id ?? null
    if (nextId === beforeId) return tasks
  }
  const placed: Task =
    task.status === status
      ? { ...task, parentId }
      : {
          ...task,
          parentId,
          status,
          startedAt: startedAtAfterMove(task, status),
          doneAt: status === 'done' ? Date.now() : null,
        }
  const rest = tasks.filter((t) => t.id !== id)
  const index = rest.findIndex((t) => t.id === beforeId)
  rest.splice(index === -1 ? rest.length : index, 0, placed)
  return status === 'todo' ? rest : startParents(rest, placed)
}

// State after a move; null when nothing moved
const afterMove = (before: Task[], after: Task[], id: string) => {
  const task = after.find((t) => t.id === id)
  if (after === before || !task) return null
  const column = siblingsIn(after, task.parentId, task.status)
  const finished = task.status === 'done' && before.find((t) => t.id === id)?.status !== 'done'
  const lastMoved: MovedTask = {
    title: task.title,
    status: task.status,
    position: column.indexOf(task) + 1,
    total: column.length,
    openSubtasks: finished ? countOpen(buildHierarchy(after).subtreeOf(id)) : 0,
  }
  return { tasks: after, lastMoved }
}

// Undoing a delete must not take a task back from the parent chosen since then
const withoutMovedChild = (
  { tasks: before, lastDeleted }: { tasks: Task[]; lastDeleted: DeletedTask | null },
  after: Task[],
  id: string,
) => {
  const parentIn = (tasks: Task[]) => tasks.find((t) => t.id === id)?.parentId
  if (!lastDeleted?.childIds.includes(id) || parentIn(before) === parentIn(after)) {
    return lastDeleted
  }
  return { ...lastDeleted, childIds: lastDeleted.childIds.filter((c) => c !== id) }
}

const editTask = (tasks: Task[], id: string, changes: Partial<Task>) =>
  tasks.map((t) => (t.id === id ? { ...t, ...changes } : t))

type BoardState = {
  tasks: Task[]
  // Last deleted task, kept in memory only so it can be undone
  lastDeleted: DeletedTask | null
  // Last task moved on the board or in the hierarchy, kept in memory only so it can be announced
  lastMoved: MovedTask | ReparentedTask | null
  dismissMoved: () => void
  // Search text; while there is one, the matching tasks are listed. Kept in memory only
  query: string
  setQuery: (query: string) => void
  addTask: (title: string, parentId?: string) => void
  // Moves to the end of another column
  moveTask: (id: string, status: Status) => void
  // Moves to a position in any column, also under another parent; beforeId null means the end
  placeTask: (
    id: string,
    status: Status,
    beforeId: string | null,
    parentId: string | null,
  ) => void
  // Moves past the neighbour with the same parent and status
  shiftTask: (id: string, direction: 'up' | 'down') => void
  renameTask: (id: string, title: string) => void
  setDescription: (id: string, description: string) => void
  setPriority: (id: string, priority: Priority | null) => void
  // Puts the task, with everything below it, under another task or at the top when null.
  // Does nothing when the new parent is the task itself or below it.
  changeParent: (id: string, parentId: string | null) => void
  // Subtasks are kept and move up one level
  deleteTask: (id: string) => void
  undoDelete: () => void
  dismissUndo: () => void
  // Tasks whose subtasks are hidden in the list view, kept in memory only
  collapsedIds: string[]
  setCollapsedIds: (ids: string[]) => void
  // Top-level tasks opened or closed by hand in the overview, kept in memory only
  laneOpen: Record<string, boolean>
  setLaneOpen: (id: string, open: boolean) => void
  // Goes up when the whole board is replaced, so cards drop drafts of the old tasks
  boardRevision: number
  // Replaces everything that is saved, e.g. with the contents of a backup file
  replaceBoard: (board: PersistedState) => void
}

export type PersistedState = Pick<BoardState, 'tasks'>
type WipLimits = { todo: number | null; doing: number | null }
type TaskV7 = Omit<Task, 'priority'>
type TaskV6 = Omit<TaskV7, 'startedAt'>
type TaskV5 = Omit<TaskV6, 'parentId'>
type PersistedV1 = { tasks: Omit<TaskV5, 'description' | 'doneAt'>[] }
type PersistedV2 = { tasks: Omit<TaskV5, 'description' | 'doneAt'>[]; wipLimits: WipLimits }
type PersistedV3 = { tasks: Omit<TaskV5, 'doneAt'>[]; wipLimits: WipLimits }
type PersistedV4 = { tasks: TaskV5[]; wipLimits: WipLimits }
type PersistedV5 = { tasks: TaskV5[]; wipLimits: WipLimits; archived: TaskV5[] }
type PersistedV6 = { tasks: TaskV6[]; wipLimits: WipLimits; archived: TaskV6[] }
type PersistedV7 = { tasks: TaskV7[]; wipLimits: WipLimits; archived: TaskV7[] }
type PersistedV8 = { tasks: Task[]; wipLimits: WipLimits; archived: Task[] }
type PersistedV9 = PersistedV8 & { stalledAfterDays: number | null }

export const STORAGE_KEY = 'ai-self-loop-kanban'

export const BOARD_VERSION = 10

// Brings data saved by an older version up to BOARD_VERSION
export const migrateBoard = (persisted: unknown, version: number): PersistedState => {
  let data = persisted
  // v1 -> v2: add WIP limits, keep tasks as they are
  if (version < 2) {
    data = { tasks: (data as PersistedV1).tasks ?? [], wipLimits: { todo: null, doing: null } }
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
  // v4 -> v5: nothing has been archived yet
  if (version < 5) data = { ...(data as PersistedV4), archived: [] }
  // v5 -> v6: there was no hierarchy, so every task is at the top
  if (version < 6) {
    const v5 = data as PersistedV5
    const atTop = (t: TaskV5): TaskV6 => ({ ...t, parentId: null })
    data = { ...v5, tasks: v5.tasks.map(atTop), archived: v5.archived.map(atTop) }
  }
  // v6 -> v7: when work began is unknown for existing tasks
  if (version < 7) {
    const v6 = data as PersistedV6
    const notStarted = (t: TaskV6): TaskV7 => ({ ...t, startedAt: null })
    data = { ...v6, tasks: v6.tasks.map(notStarted), archived: v6.archived.map(notStarted) }
  }
  // v7 -> v8: existing tasks have no priority
  if (version < 8) {
    const v7 = data as PersistedV7
    const noPriority = (t: TaskV7): Task => ({ ...t, priority: null })
    data = { ...v7, tasks: v7.tasks.map(noPriority), archived: v7.archived.map(noPriority) }
  }
  // v8 -> v9: the number of days was fixed until now
  if (version < 9) {
    data = { ...(data as PersistedV8), stalledAfterDays: 3 }
  }
  // v9 -> v10: no more archive, limits or stalled days. Archived tasks are Done tasks again,
  // in front because they were finished first.
  if (version < 10) {
    const v9 = data as PersistedV9
    data = { tasks: [...v9.archived, ...v9.tasks] }
  }
  return data as PersistedState
}

// The part of the state that is saved; everything else is session-only
export const persistedState = (state: PersistedState): PersistedState => ({ tasks: state.tasks })

export const useBoardStore = create<BoardState>()(
  persist(
    (set) => ({
      tasks: [],
      lastDeleted: null,
      lastMoved: null,
      dismissMoved: () => set({ lastMoved: null }),
      query: '',
      setQuery: (query) => set({ query }),
      addTask: (title, parentId) => {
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
              startedAt: null,
              doneAt: null,
              parentId: parentId ?? null,
              priority: null,
            },
          ],
        }))
      },
      moveTask: (id, status) =>
        set((state) => {
          const task = state.tasks.find((t) => t.id === id)
          if (!task || task.status === status) return state
          const after = placeTask(state.tasks, id, status, null, task.parentId)
          return afterMove(state.tasks, after, id) ?? state
        }),
      placeTask: (id, status, beforeId, parentId) =>
        set((state) => {
          const after = placeTask(state.tasks, id, status, beforeId, parentId)
          return {
            ...(afterMove(state.tasks, after, id) ?? state),
            lastDeleted: withoutMovedChild(state, after, id),
          }
        }),
      shiftTask: (id, direction) =>
        set((state) => {
          const task = state.tasks.find((t) => t.id === id)
          if (!task) return state
          const column = siblingsIn(state.tasks, task.parentId, task.status)
          const index = column.indexOf(task)
          const neighbour = column[index + (direction === 'up' ? -1 : 1)]
          if (!neighbour) return state
          const beforeId = direction === 'up' ? neighbour.id : (column[index + 2]?.id ?? null)
          const after = placeTask(state.tasks, id, task.status, beforeId, task.parentId)
          return afterMove(state.tasks, after, id) ?? state
        }),
      renameTask: (id, title) => {
        const trimmed = title.trim()
        if (!trimmed) return
        set((state) => ({ tasks: editTask(state.tasks, id, { title: trimmed }) }))
      },
      setDescription: (id, description) =>
        set((state) => ({
          tasks: editTask(state.tasks, id, { description: description.trim() }),
        })),
      setPriority: (id, priority) =>
        set((state) => ({ tasks: editTask(state.tasks, id, { priority }) })),
      changeParent: (id, parentId) =>
        set((state) => {
          const task = state.tasks.find((t) => t.id === id)
          if (!task || task.parentId === parentId) return state
          if (!canBeUnder(state.tasks, id, parentId)) return state
          const moved = { ...task, parentId }
          const placed = setParent(state.tasks, [id], parentId)
          const tasks = task.status === 'todo' ? placed : startParents(placed, moved)
          return {
            tasks,
            lastMoved: {
              title: task.title,
              parentTitle: tasks.find((t) => t.id === parentId)?.title ?? null,
            },
            lastDeleted: withoutMovedChild(state, tasks, id),
          }
        }),
      deleteTask: (id) =>
        set((state) => {
          const index = state.tasks.findIndex((t) => t.id === id)
          if (index === -1) return state
          const task = state.tasks[index]
          const childIds = state.tasks.filter((t) => t.parentId === id).map((t) => t.id)
          return {
            tasks: setParent(
              state.tasks.filter((t) => t.id !== id),
              childIds,
              task.parentId,
            ),
            lastDeleted: { task, index, childIds },
            lastMoved: null,
          }
        }),
      undoDelete: () =>
        set((state) => {
          if (!state.lastDeleted) return state
          const { task, index, childIds } = state.lastDeleted
          const tasks = setParent(state.tasks, childIds, task.id)
          tasks.splice(Math.min(index, tasks.length), 0, task)
          return { tasks, lastDeleted: null }
        }),
      dismissUndo: () => set({ lastDeleted: null }),
      collapsedIds: [],
      setCollapsedIds: (collapsedIds) => set({ collapsedIds }),
      laneOpen: {},
      setLaneOpen: (id, open) =>
        set((state) => ({ laneOpen: { ...state.laneOpen, [id]: open } })),
      boardRevision: 0,
      replaceBoard: (board) =>
        set((state) => ({
          ...persistedState(board),
          lastDeleted: null,
          lastMoved: null,
          query: '',
          collapsedIds: [],
          laneOpen: {},
          boardRevision: state.boardRevision + 1,
        })),
    }),
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => reportingStorage),
      partialize: (state) => persistedState(state),
      version: BOARD_VERSION,
      migrate: migrateBoard,
    },
  ),
)
