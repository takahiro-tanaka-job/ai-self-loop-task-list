import { useBoardStore, type Task } from '../store/boardStore'

// aria-disabled instead of disabled, so a button keeps the focus at the edge of the column
export function ShiftButtons({
  task,
  isFirst,
  isLast,
}: {
  task: Task
  isFirst: boolean
  isLast: boolean
}) {
  const shiftTask = useBoardStore((s) => s.shiftTask)
  return (
    <span className="shift-buttons">
      <button
        type="button"
        onClick={() => shiftTask(task.id, 'up')}
        aria-disabled={isFirst}
        aria-label={`「${task.title}」を上へ`}
      >
        ↑
      </button>
      <button
        type="button"
        onClick={() => shiftTask(task.id, 'down')}
        aria-disabled={isLast}
        aria-label={`「${task.title}」を下へ`}
      >
        ↓
      </button>
    </span>
  )
}
