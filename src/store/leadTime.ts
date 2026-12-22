import type { Task } from './boardStore'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

export const leadTimeMs = (task: Pick<Task, 'createdAt' | 'doneAt'>) =>
  task.doneAt === null ? null : Math.max(0, task.doneAt - task.createdAt)

export const formatDuration = (ms: number) => {
  if (ms < HOUR) return '1時間未満'
  if (ms < DAY) return `${Math.floor(ms / HOUR)}時間`
  return `${Math.floor(ms / DAY)}日`
}

export const averageLeadTimeMs = (tasks: Pick<Task, 'createdAt' | 'doneAt'>[]) => {
  const times = tasks.map(leadTimeMs).filter((t): t is number => t !== null)
  if (times.length === 0) return null
  return times.reduce((a, b) => a + b, 0) / times.length
}
