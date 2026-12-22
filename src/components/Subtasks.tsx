import { countProgress, type TaskNode } from '../store/hierarchy'
import { StatusBadge } from './StatusBadge'

function SubtaskList({ nodes }: { nodes: TaskNode[] }) {
  return (
    <ul>
      {nodes.map(({ task, archived, children }) => (
        <li key={task.id}>
          <StatusBadge status={task.status} archived={archived} />{' '}
          <span className="subtask-title">{task.title}</span>
          {children.length > 0 && <SubtaskList nodes={children} />}
        </li>
      ))}
    </ul>
  )
}

export function Subtasks({ title, nodes }: { title: string; nodes: TaskNode[] }) {
  const { done, total } = countProgress(nodes)
  return (
    <details className="subtasks" open>
      <summary aria-label={`「${title}」の子タスク ${total}件中${done}件完了`}>
        子タスク {done}/{total} 完了
      </summary>
      <SubtaskList nodes={nodes} />
    </details>
  )
}
