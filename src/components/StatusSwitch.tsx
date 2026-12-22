import type { MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { STATUSES, STATUS_LABELS, useBoardStore, type Status, type Task } from '../store/boardStore'
import { findTaskElement } from './findTask'

// One button per status, so a task can go straight to any of them. A select or radio buttons
// would pass through Doing on the way with the arrow keys and record a start time.
export function StatusSwitch({ task, tabIndex }: { task: Task; tabIndex?: number }) {
  const moveTask = useBoardStore((s) => s.moveTask)

  // In the overview the task is built anew under another heading, so move the focus along.
  // Under Done it may be folded away; then the focus goes to what unfolds it.
  const move = (e: MouseEvent, status: Status) => {
    flushSync(() => moveTask(task.id, status))
    const element = findTaskElement(task.id)
    const target =
      element?.closest('details:not([open])')?.querySelector<HTMLElement>('summary') ??
      element?.querySelector<HTMLElement>(`.status-switch .${status}`)
    // detail is 0 for the keyboard. After a mouse click the page must not jump.
    target?.focus({ preventScroll: e.detail > 0 })
  }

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
          onClick={(e) => move(e, status)}
        >
          {STATUS_LABELS[status]}
        </button>
      ))}
    </span>
  )
}
