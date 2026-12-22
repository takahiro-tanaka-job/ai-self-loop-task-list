import type { Task } from '../store/boardStore'
import { countProgress, type TaskNode } from '../store/hierarchy'
import { StatusBadge } from './StatusBadge'
import { scopeHref } from './view'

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

type Props = {
  task: Task
  nodes: TaskNode[]
  // Leaves out the list, for when only one level of the hierarchy should be visible
  summaryOnly: boolean
}

export function Subtasks({ task, nodes, summaryOnly }: Props) {
  const { done, total } = countProgress(nodes)
  const label = `「${task.title}」の子タスク ${total}件中${done}件完了`
  const text = `子タスク ${done}/${total} 完了`
  return (
    <div className="subtasks">
      {summaryOnly ? (
        <span className="subtasks-progress">{text}</span>
      ) : (
        <details open>
          <summary aria-label={label}>{text}</summary>
          <SubtaskList nodes={nodes} />
        </details>
      )}
      {/* Not draggable, so that dragging from here still moves the card */}
      <a
        className="show-subtasks"
        href={scopeHref(task.id)}
        draggable={false}
        aria-label={`「${task.title}」の子タスクだけを表示`}
      >
        子タスクだけを表示
      </a>
    </div>
  )
}
