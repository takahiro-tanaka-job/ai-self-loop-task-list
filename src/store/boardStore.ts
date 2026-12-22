import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { buildHierarchy, countOpen } from './hierarchy'
import { reportingStorage } from './saveStatus'
import { isInScope, type ScopeId } from './scope'
import { isShown, matchesQuery, type Search } from './search'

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

// Columns that can have a WIP limit (Done is the end of the flow, so it has none)
export const WIP_STATUSES = ['todo', 'doing'] as const satisfies readonly Status[]
export type WipStatus = (typeof WIP_STATUSES)[number]
export type WipLimits = Record<WipStatus, number | null>

export const DEFAULT_WIP_LIMITS: WipLimits = { todo: null, doing: null }

// Days in Doing after which a card is marked as stalled
export const DEFAULT_STALLED_AFTER_DAYS = 3

// A WIP limit or a number of days; null means it is not used
export const isValidLimit = (value: unknown): value is number | null =>
  value === null || (Number.isInteger(value) && Number(value) >= 1)

export const isOverWipLimit = (count: number, limit: number | null) =>
  limit !== null && count > limit

// childIds: tasks that moved up one level when their parent was deleted
export type DeletedTask = { task: Task; index: number; childIds: string[] }

// Where a task ended up after its last move; position counts from 1 among all tasks in the column.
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

// Array order is the display order, so a column's order is the order of its tasks in the array.
// Puts the task before `beforeId`, or at the end of the column when it is null.
// Returns the same array when nothing changes.
const placeTask = (tasks: Task[], id: string, status: Status, beforeId: string | null) => {
  const task = tasks.find((t) => t.id === id)
  if (!task || beforeId === id) return tasks
  if (task.status === status) {
    const column = tasks.filter((t) => t.status === status)
    const nextId = column[column.indexOf(task) + 1]?.id ?? null
    if (nextId === beforeId) return tasks
  }
  const placed =
    task.status === status
      ? task
      : {
          ...task,
          status,
          startedAt: startedAtAfterMove(task, status),
          doneAt: status === 'done' ? Date.now() : null,
        }
  const rest = tasks.filter((t) => t.id !== id)
  const index = rest.findIndex((t) => t.id === beforeId)
  rest.splice(index === -1 ? rest.length : index, 0, placed)
  return rest
}

// State after a move; null when nothing moved
const afterMove = (before: Task[], after: Task[], archived: Task[], id: string) => {
  const task = after.find((t) => t.id === id)
  if (after === before || !task) return null
  const column = after.filter((t) => t.status === task.status)
  const finished =
    task.status === 'done' && before.find((t) => t.id === id)?.status !== 'done'
  const lastMoved: MovedTask = {
    title: task.title,
    status: task.status,
    position: column.indexOf(task) + 1,
    total: column.length,
    openSubtasks: finished ? countOpen(buildHierarchy(after, archived).subtreeOf(id)) : 0,
  }
  return { tasks: after, lastMoved }
}

// Applies an edit; a task that was found by the search stays visible when it no longer matches
const editTask = (
  state: Search & { tasks: Task[] },
  id: string,
  changes: Partial<Pick<Task, 'title' | 'description'>>,
) => {
  const before = state.tasks.find((t) => t.id === id)
  if (!before) return state
  const after = { ...before, ...changes }
  const stoppedMatching = matchesQuery(before, state.query) && !matchesQuery(after, state.query)
  return {
    tasks: state.tasks.map((t) => (t.id === id ? after : t)),
    keptIds:
      stoppedMatching && !state.keptIds.includes(id) ? [...state.keptIds, id] : state.keptIds,
  }
}

type BoardState = {
  tasks: Task[]
  // Done tasks taken off the board, oldest first; kept for lead time statistics
  archived: Task[]
  wipLimits: WipLimits
  // Days in Doing after which a card is marked as stalled; null when no card is marked
  stalledAfterDays: number | null
  // Last deleted task, kept in memory only so it can be undone
  lastDeleted: DeletedTask | null
  // Last archived tasks, kept in memory only so archiving can be undone
  lastArchived: Task[] | null
  // Last task moved on the board or in the hierarchy, kept in memory only so it can be announced
  lastMoved: MovedTask | ReparentedTask | null
  dismissMoved: () => void
  // Search text that narrows the visible cards, kept in memory only
  query: string
  // Tasks edited during this search that no longer match it, kept in memory only
  keptIds: string[]
  setQuery: (query: string) => void
  // True from asking for the archived list until that list is open with the focus on it
  revealingArchived: boolean
  setRevealingArchived: (revealing: boolean) => void
  // Clears the search when it would hide the new task
  addTask: (title: string, parentId?: string) => void
  // Moves to the end of another column
  moveTask: (id: string, status: Status) => void
  // Moves to a position in any column; beforeId null means the end
  placeTask: (id: string, status: Status, beforeId: string | null) => void
  // Moves past the neighbouring visible card in the column
  shiftTask: (id: string, direction: 'up' | 'down', scopeId?: ScopeId) => void
  renameTask: (id: string, title: string) => void
  setDescription: (id: string, description: string) => void
  setPriority: (id: string, priority: Priority | null) => void
  // Puts the task, with everything below it, under another task or at the top when null.
  // Does nothing when the new parent is the task itself or below it.
  changeParent: (id: string, parentId: string | null) => void
  // Subtasks are kept and move up one level
  deleteTask: (id: string) => void
  undoDelete: () => void
  // Takes every Done task in the scope off the board
  archiveDone: (scopeId?: ScopeId) => void
  undoArchive: () => void
  // Puts one archived task back at the top of Done, with its times unchanged
  restoreArchived: (id: string) => void
  dismissUndo: () => void
  setWipLimit: (status: WipStatus, limit: number | null) => void
  setStalledAfterDays: (days: number | null) => void
  // Tasks whose subtasks are hidden in the list view, kept in memory only
  collapsedIds: string[]
  setCollapsedIds: (ids: string[]) => void
  // Goes up when the whole board is replaced, so cards drop drafts of the old tasks
  boardRevision: number
  // Replaces everything that is saved, e.g. with the contents of a backup file
  replaceBoard: (board: PersistedState) => void
}

export type PersistedState = Pick<
  BoardState,
  'tasks' | 'wipLimits' | 'archived' | 'stalledAfterDays'
>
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

export const STORAGE_KEY = 'ai-self-loop-kanban'

export const BOARD_VERSION = 9

// Brings data saved by an older version up to BOARD_VERSION
export const migrateBoard = (persisted: unknown, version: number): PersistedState => {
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
    data = { ...(data as PersistedV8), stalledAfterDays: DEFAULT_STALLED_AFTER_DAYS }
  }
  return data as PersistedState
}

// The part of the state that is saved; everything else is session-only
export const persistedState = (state: PersistedState): PersistedState => ({
  tasks: state.tasks,
  wipLimits: state.wipLimits,
  archived: state.archived,
  stalledAfterDays: state.stalledAfterDays,
})

export const useBoardStore = create<BoardState>()(
  persist(
    (set) => ({
      tasks: [],
      archived: [],
      wipLimits: DEFAULT_WIP_LIMITS,
      stalledAfterDays: DEFAULT_STALLED_AFTER_DAYS,
      lastDeleted: null,
      lastArchived: null,
      lastMoved: null,
      dismissMoved: () => set({ lastMoved: null }),
      query: '',
      keptIds: [],
      setQuery: (query) => set({ query, keptIds: [] }),
      revealingArchived: false,
      setRevealingArchived: (revealingArchived) => set({ revealingArchived }),
      addTask: (title, parentId) => {
        const trimmed = title.trim()
        if (!trimmed) return
        set((state) => ({
          ...(matchesQuery({ title: trimmed, description: '' }, state.query)
            ? {}
            : { query: '', keptIds: [] }),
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
          if (state.tasks.find((t) => t.id === id)?.status === status) return state
          const after = placeTask(state.tasks, id, status, null)
          return afterMove(state.tasks, after, state.archived, id) ?? state
        }),
      placeTask: (id, status, beforeId) =>
        set((state) => {
          const after = placeTask(state.tasks, id, status, beforeId)
          return afterMove(state.tasks, after, state.archived, id) ?? state
        }),
      shiftTask: (id, direction, scopeId = null) =>
        set((state) => {
          const task = state.tasks.find((t) => t.id === id)
          if (!task) return state
          const column = state.tasks.filter((t) => t.status === task.status)
          const visible = column.filter(
            (t) => t === task || (isInScope(t, scopeId) && isShown(t, state)),
          )
          const neighbour = visible[visible.indexOf(task) + (direction === 'up' ? -1 : 1)]
          if (!neighbour) return state
          const beforeId =
            direction === 'up'
              ? neighbour.id
              : (column[column.indexOf(neighbour) + 1]?.id ?? null)
          const after = placeTask(state.tasks, id, task.status, beforeId)
          return afterMove(state.tasks, after, state.archived, id) ?? state
        }),
      renameTask: (id, title) => {
        const trimmed = title.trim()
        if (!trimmed) return
        set((state) => editTask(state, id, { title: trimmed }))
      },
      setDescription: (id, description) =>
        set((state) => editTask(state, id, { description: description.trim() })),
      setPriority: (id, priority) =>
        set((state) => ({
          tasks: state.tasks.map((t) => (t.id === id ? { ...t, priority } : t)),
        })),
      changeParent: (id, parentId) =>
        set((state) => {
          const task = state.tasks.find((t) => t.id === id)
          if (!task || task.parentId === parentId) return state
          const parent = [...state.tasks, ...state.archived].find((t) => t.id === parentId)
          if (parentId !== null) {
            if (!parent || parentId === id) return state
            const { ancestorsOf } = buildHierarchy(state.tasks, state.archived)
            if (ancestorsOf(parent).some((t) => t.id === id)) return state
          }
          const { lastDeleted } = state
          return {
            tasks: setParent(state.tasks, [id], parentId),
            lastMoved: { title: task.title, parentTitle: parent?.title ?? null },
            // Undoing a delete must not take the task back from the parent chosen since then
            lastDeleted: lastDeleted?.childIds.includes(id)
              ? { ...lastDeleted, childIds: lastDeleted.childIds.filter((c) => c !== id) }
              : lastDeleted,
          }
        }),
      deleteTask: (id) =>
        set((state) => {
          const index = state.tasks.findIndex((t) => t.id === id)
          if (index === -1) return state
          const task = state.tasks[index]
          const childIds = [...state.tasks, ...state.archived]
            .filter((t) => t.parentId === id)
            .map((t) => t.id)
          return {
            tasks: setParent(
              state.tasks.filter((t) => t.id !== id),
              childIds,
              task.parentId,
            ),
            archived: setParent(state.archived, childIds, task.parentId),
            lastDeleted: { task, index, childIds },
            lastArchived: null,
            lastMoved: null,
          }
        }),
      undoDelete: () =>
        set((state) => {
          if (!state.lastDeleted) return state
          const { task, index, childIds } = state.lastDeleted
          const tasks = setParent(state.tasks, childIds, task.id)
          tasks.splice(Math.min(index, tasks.length), 0, task)
          return {
            tasks,
            archived: setParent(state.archived, childIds, task.id),
            lastDeleted: null,
          }
        }),
      archiveDone: (scopeId = null) =>
        set((state) => {
          const isArchiving = (t: Task) => t.status === 'done' && isInScope(t, scopeId)
          const done = state.tasks.filter(isArchiving)
          if (done.length === 0) return state
          return {
            tasks: state.tasks.filter((t) => !isArchiving(t)),
            archived: [...state.archived, ...done],
            lastArchived: done,
            lastMoved: null,
            lastDeleted: null,
          }
        }),
      undoArchive: () =>
        set((state) => {
          if (!state.lastArchived) return state
          const ids = new Set(state.lastArchived.map((t) => t.id))
          return {
            // In front, so they come before tasks that entered Done after archiving
            tasks: [...state.lastArchived, ...state.tasks],
            archived: state.archived.filter((t) => !ids.has(t.id)),
            lastArchived: null,
          }
        }),
      restoreArchived: (id) =>
        set((state) => {
          const task = state.archived.find((t) => t.id === id)
          if (!task) return state
          const archived = state.archived.filter((t) => t.id !== id)
          return {
            ...afterMove(state.tasks, [task, ...state.tasks], archived, id),
            archived,
            // Undoing the whole batch would bring this task back a second time
            lastArchived: null,
          }
        }),
      dismissUndo: () => set({ lastDeleted: null, lastArchived: null }),
      setWipLimit: (status, limit) => {
        if (!isValidLimit(limit)) return
        set((state) => ({ wipLimits: { ...state.wipLimits, [status]: limit } }))
      },
      setStalledAfterDays: (days) => {
        if (isValidLimit(days)) set({ stalledAfterDays: days })
      },
      collapsedIds: [],
      setCollapsedIds: (collapsedIds) => set({ collapsedIds }),
      boardRevision: 0,
      replaceBoard: (board) =>
        set((state) => ({
          ...persistedState(board),
          lastDeleted: null,
          lastArchived: null,
          lastMoved: null,
          query: '',
          keptIds: [],
          collapsedIds: [],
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
