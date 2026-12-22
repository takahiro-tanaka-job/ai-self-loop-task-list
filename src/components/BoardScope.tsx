import { useBoardStore, type Task } from '../store/boardStore'
import { buildHierarchy } from '../store/hierarchy'
import { isInScope } from '../store/scope'
import { StatusBadge } from './StatusBadge'
import { scopeHref } from './view'

// Shows whose subtasks are on the board, and the way back up the hierarchy
export function BoardScope({ scope }: { scope: Task }) {
  const tasks = useBoardStore((s) => s.tasks)
  const archived = useBoardStore((s) => s.archived)
  const ancestors = buildHierarchy(tasks, archived).ancestorsOf(scope)
  const count = tasks.filter((t) => isInScope(t, scope.id)).length

  return (
    <nav className="board-scope" aria-label="表示中の階層">
      <ol>
        <li>
          <a href="#board">すべてのタスク</a>
        </li>
        {ancestors.map((task) => (
          <li key={task.id}>
            <a href={scopeHref(task.id)}>{task.title}</a>
          </li>
        ))}
        <li>
          <strong aria-current="page" tabIndex={-1}>
            {scope.title}
          </strong>{' '}
          <StatusBadge status={scope.status} archived={archived.includes(scope)} />
        </li>
      </ol>
      <span className="board-scope-note">直下の子タスク {count}件だけを表示しています</span>
    </nav>
  )
}
