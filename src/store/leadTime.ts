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

// The average over the tasks whose time is known, and how many those are; null when there are none
export const averageTime = <T>(tasks: T[], timeOf: (task: T) => number | null) => {
  const known = tasks.map(timeOf).filter((v) => v !== null)
  if (known.length === 0) return null
  return { ms: known.reduce((a, b) => a + b, 0) / known.length, count: known.length }
}

// How far back the recent averages go
export const RECENT_DAYS = 30

export const isRecentlyDone = ({ doneAt }: Pick<Task, 'doneAt'>, now: number) =>
  doneAt !== null && doneAt >= now - RECENT_DAYS * DAY

// Time since work began, for tasks in Doing; null elsewhere or when the start is unknown
export const workAgeMs = ({ status, startedAt }: Pick<Task, 'status' | 'startedAt'>, now: number) =>
  status !== 'doing' || startedAt === null ? null : Math.max(0, now - startedAt)

// Whether work has been in Doing for the given number of days; never when that is null
export const isStalled = (ageMs: number | null, afterDays: number | null) =>
  ageMs !== null && afterDays !== null && ageMs >= afterDays * DAY
