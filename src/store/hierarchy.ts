import type { Task } from './boardStore'

export type TaskNode = { task: Task; children: TaskNode[] }

export type Hierarchy = {
  // From the top of the hierarchy down to the direct parent
  ancestorsOf: (task: Task) => Task[]
  // Every task below this one, nested
  subtreeOf: (id: string) => TaskNode[]
  // Every task, nested from the top level
  tree: TaskNode[]
}

export const buildHierarchy = (tasks: Task[]): Hierarchy => {
  // Creation order, because board order changes whenever a card moves
  const all = [...tasks].sort((a, b) => a.createdAt - b.createdAt)
  const byId = new Map(all.map((t) => [t.id, t]))
  const children = new Map<string, Task[]>()
  for (const task of all) {
    if (task.parentId === null) continue
    const siblings = children.get(task.parentId)
    if (siblings) siblings.push(task)
    else children.set(task.parentId, [task])
  }

  const toNode = (task: Task): TaskNode => ({
    task,
    children: subtreeOf(task.id),
  })
  const subtreeOf = (id: string): TaskNode[] => (children.get(id) ?? []).map(toNode)

  const ancestorsOf = (task: Task) => {
    const ancestors: Task[] = []
    let parent = task.parentId === null ? undefined : byId.get(task.parentId)
    while (parent) {
      ancestors.unshift(parent)
      parent = parent.parentId === null ? undefined : byId.get(parent.parentId)
    }
    return ancestors
  }

  return {
    ancestorsOf,
    subtreeOf,
    tree: all.filter((t) => t.parentId === null).map(toNode),
  }
}

// Keeps the matching tasks and the ancestors that lead to them
export const pruneTree = (nodes: TaskNode[], keep: (node: TaskNode) => boolean): TaskNode[] =>
  nodes.flatMap((node) => {
    const children = pruneTree(node.children, keep)
    return keep(node) || children.length > 0 ? [{ ...node, children }] : []
  })

export type ParentOption = { id: string; path: string }

// Every task that can become the parent of this one, so not the task itself or anything below it
export const parentOptions = (nodes: TaskNode[], task: Task, above = ''): ParentOption[] =>
  nodes.flatMap((node) => {
    if (node.task.id === task.id) return []
    const path = above + node.task.title
    return [
      { id: node.task.id, path },
      ...parentOptions(node.children, task, `${path} › `),
    ]
  })

export type TreeRow = {
  node: TaskNode
  // 1 at the top
  level: number
  position: number
  siblingCount: number
  parentId: string | null
}

// The visible rows from top to bottom, leaving out what is inside collapsed tasks
export const treeRows = (
  nodes: TaskNode[],
  collapsed: ReadonlySet<string>,
  level = 1,
  parentId: string | null = null,
): TreeRow[] =>
  nodes.flatMap((node, i) => [
    { node, level, position: i + 1, siblingCount: nodes.length, parentId },
    ...(collapsed.has(node.task.id)
      ? []
      : treeRows(node.children, collapsed, level + 1, node.task.id)),
  ])

export type Progress = { done: number; doing: number; total: number }

// Counts every task in these trees, at every level
export const countProgress = (nodes: TaskNode[]): Progress =>
  nodes.reduce(
    (sum, { task, children }) => {
      const below = countProgress(children)
      return {
        done: sum.done + below.done + (task.status === 'done' ? 1 : 0),
        doing: sum.doing + below.doing + (task.status === 'doing' ? 1 : 0),
        total: sum.total + below.total + 1,
      }
    },
    { done: 0, doing: 0, total: 0 },
  )

// The actual work going on: tasks in Doing, leaving out those that have one further down
export const currentWork = (nodes: TaskNode[]): Task[] =>
  nodes.flatMap(({ task, children }) => {
    const below = currentWork(children)
    return below.length > 0 || task.status !== 'doing' ? below : [task]
  })

// What comes first in To Do below this task, as deep as it goes; follows the order of the cards
export const nextWork = (tasks: Task[], parentId: string): Task | null => {
  const next = tasks.find((t) => t.parentId === parentId && t.status === 'todo')
  return next ? (nextWork(tasks, next.id) ?? next) : null
}

// Tasks that are not Done yet, at every level
export const countOpen = (nodes: TaskNode[]) => {
  const { done, total } = countProgress(nodes)
  return total - done
}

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
