import { STATUSES, STATUS_LABELS, useBoardStore, type Task } from '../store/boardStore'

// One button per status, so a task can go straight to any of them. A select or radio buttons
// would pass through Doing on the way with the arrow keys and record a start time.
export function StatusSwitch({ task, tabIndex }: { task: Task; tabIndex: number }) {
  const moveTask = useBoardStore((s) => s.moveTask)
  return (
    <span className="status-switch" role="group" aria-label={`「${task.title}」の状態`}>
      {STATUSES.map((status) => (
        <button
          key={status}
          type="button"
          className={status}
          tabIndex={tabIndex}
          aria-pressed={task.status === status}
          aria-label={`「${task.title}」を${STATUS_LABELS[status]}にする`}
          onClick={() => moveTask(task.id, status)}
        >
          {STATUS_LABELS[status]}
        </button>
      ))}
    </span>
  )
}
