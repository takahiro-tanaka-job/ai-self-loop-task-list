import type { Task } from './boardStore'

export type TaskNode = { task: Task; archived: boolean; children: TaskNode[] }

export type Hierarchy = {
  // From the top of the hierarchy down to the direct parent
  ancestorsOf: (task: Task) => Task[]
  // Every task below this one, nested
  subtreeOf: (id: string) => TaskNode[]
}

// Archived tasks are included, so a finished subtask still shows under its parent
export const buildHierarchy = (tasks: Task[], archived: Task[]): Hierarchy => {
  // Creation order, because board order changes whenever a card moves
  const all = [...tasks, ...archived].sort((a, b) => a.createdAt - b.createdAt)
  const byId = new Map(all.map((t) => [t.id, t]))
  const archivedIds = new Set(archived.map((t) => t.id))
  const children = new Map<string, Task[]>()
  for (const task of all) {
    if (task.parentId === null) continue
    const siblings = children.get(task.parentId)
    if (siblings) siblings.push(task)
    else children.set(task.parentId, [task])
  }

  const subtreeOf = (id: string): TaskNode[] =>
    (children.get(id) ?? []).map((task) => ({
      task,
      archived: archivedIds.has(task.id),
      children: subtreeOf(task.id),
    }))

  const ancestorsOf = (task: Task) => {
    const ancestors: Task[] = []
    let parent = task.parentId === null ? undefined : byId.get(task.parentId)
    while (parent) {
      ancestors.unshift(parent)
      parent = parent.parentId === null ? undefined : byId.get(parent.parentId)
    }
    return ancestors
  }

  return { ancestorsOf, subtreeOf }
}

export const countProgress = (nodes: TaskNode[]): { done: number; total: number } =>
  nodes.reduce(
    (sum, node) => {
      const below = countProgress(node.children)
      return {
        done: sum.done + below.done + (node.task.status === 'done' ? 1 : 0),
        total: sum.total + below.total + 1,
      }
    },
    { done: 0, total: 0 },
  )

// True when every parent exists and no task is its own ancestor
export const hasValidParents = (tasks: Pick<Task, 'id' | 'parentId'>[]) => {
  const parentOf = new Map(tasks.map((t) => [t.id, t.parentId]))
  // Tasks already known to lead up to a top-level task
  const valid = new Set<string>()
  return tasks.every((task) => {
    const path = new Set<string>()
    let id: string | null = task.id
    while (id !== null && !valid.has(id)) {
      const parentId = parentOf.get(id)
      if (parentId === undefined || path.has(id)) return false
      path.add(id)
      id = parentId
    }
    path.forEach((p) => valid.add(p))
    return true
  })
}
