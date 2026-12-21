import { STATUSES, STATUS_LABELS, useBoardStore, type Task } from '../store/boardStore'

export function TaskCard({ task }: { task: Task }) {
  const moveTask = useBoardStore((s) => s.moveTask)
  const deleteTask = useBoardStore((s) => s.deleteTask)
  const index = STATUSES.indexOf(task.status)
  const prev = STATUSES[index - 1]
  const next = STATUSES[index + 1]

  return (
    <li className="card" data-testid="task-card">
      <span className="card-title">{task.title}</span>
      <div className="card-actions">
        {prev && (
          <button
            type="button"
            onClick={() => moveTask(task.id, prev)}
            aria-label={`「${task.title}」を${STATUS_LABELS[prev]}へ戻す`}
          >
            ←
          </button>
        )}
        {next && (
          <button
            type="button"
            onClick={() => moveTask(task.id, next)}
            aria-label={`「${task.title}」を${STATUS_LABELS[next]}へ進める`}
          >
            →
          </button>
        )}
        <button
          type="button"
          className="danger"
          onClick={() => deleteTask(task.id)}
          aria-label={`「${task.title}」を削除`}
        >
          削除
        </button>
      </div>
    </li>
  )
}
