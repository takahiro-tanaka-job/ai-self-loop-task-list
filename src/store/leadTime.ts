import type { Task } from './boardStore'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

export const leadTimeMs = (task: Pick<Task, 'createdAt' | 'doneAt'>) =>
  task.doneAt === null ? null : Math.max(0, task.doneAt - task.createdAt)

// Time from starting work to Done; null when the start is unknown
export const cycleTimeMs = ({ startedAt, doneAt }: Pick<Task, 'startedAt' | 'doneAt'>) =>
  startedAt === null || doneAt === null ? null : Math.max(0, doneAt - startedAt)

export const formatDuration = (ms: number) => {
  if (ms < HOUR) return '1時間未満'
  if (ms < DAY) return `${Math.floor(ms / HOUR)}時間`
  return `${Math.floor(ms / DAY)}日`
}

// Ignores tasks whose time is unknown
const average = (values: (number | null)[]) => {
  const known = values.filter((v): v is number => v !== null)
  if (known.length === 0) return null
  return known.reduce((a, b) => a + b, 0) / known.length
}

export const averageLeadTimeMs = (tasks: Pick<Task, 'createdAt' | 'doneAt'>[]) =>
  average(tasks.map(leadTimeMs))

export const averageCycleTimeMs = (tasks: Pick<Task, 'startedAt' | 'doneAt'>[]) =>
  average(tasks.map(cycleTimeMs))

// Work that has been in Doing this long is marked as stalled
export const STALLED_AFTER_MS = 3 * DAY

// Time since work began, for tasks in Doing; null elsewhere or when the start is unknown
export const workAgeMs = ({ status, startedAt }: Pick<Task, 'status' | 'startedAt'>, now: number) =>
  status !== 'doing' || startedAt === null ? null : Math.max(0, now - startedAt)

export const isStalled = (ageMs: number | null) => ageMs !== null && ageMs >= STALLED_AFTER_MS
