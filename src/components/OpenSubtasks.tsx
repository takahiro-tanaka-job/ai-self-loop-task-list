import type { Task } from '../store/boardStore'
import { countOpen, type TaskNode } from '../store/hierarchy'

// Warns on a Done task while something below it is not Done yet
export function OpenSubtasks({ task, nodes }: { task: Task; nodes: TaskNode[] }) {
  const open = countOpen(nodes)
  if (task.status !== 'done' || open === 0) return null
  return <strong className="open-subtasks">未完了の子タスク {open}件</strong>
}
