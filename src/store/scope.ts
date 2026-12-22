import type { Task } from './boardStore'

// The task whose direct subtasks are the only ones shown; null shows every task
export type ScopeId = string | null

export const isInScope = (task: Pick<Task, 'parentId'>, scopeId: ScopeId) =>
  scopeId === null || task.parentId === scopeId
