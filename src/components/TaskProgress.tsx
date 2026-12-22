import type { Task } from '../store/boardStore'
import { countProgress, type TaskNode } from '../store/hierarchy'
import { OpenSubtasks } from './OpenSubtasks'

// How far everything below a task is, at every level
export function TaskProgress({ task, nodes }: { task: Task; nodes: TaskNode[] }) {
  const { done, doing, total } = countProgress(nodes)
  if (total === 0) return null
  return (
    <span className="progress">
      <span className="progress-bar" aria-hidden="true">
        <span className="done" style={{ width: `${(done / total) * 100}%` }} />
        <span className="doing" style={{ width: `${(doing / total) * 100}%` }} />
      </span>
      <span className="progress-text">
        完了 {done}/{total}
      </span>
      {done === total && task.status !== 'done' && (
        <strong className="all-done">子タスクはすべて完了</strong>
      )}
      <OpenSubtasks task={task} nodes={nodes} />
    </span>
  )
}
