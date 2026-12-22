import type { KeyboardEvent, MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { STATUSES, STATUS_LABELS, useBoardStore, type Status, type Task } from '../store/boardStore'
import type { TaskNode } from '../store/hierarchy'
import { CurrentWork } from './CurrentWork'
import { TASK_DRAG_TYPE } from './dnd'
import { findTaskElement } from './findTask'
import { PriorityBadge } from './PriorityBadge'
import { ShiftButtons } from './ShiftButtons'
import { TaskLink } from './TaskLink'
import { TaskProgress } from './TaskProgress'

type Props = {
  task: Task
  nodes: TaskNode[]
  // In the overview only the essentials are shown, so the top-level tasks stay in front
  compact: boolean
  isFirst: boolean
  isLast: boolean
  // A card being dragged would be dropped just before this one
  isDropTarget: boolean
}

export function SubtaskCard({ task, nodes, compact, isFirst, isLast, isDropTarget }: Props) {
  const moveTask = useBoardStore((s) => s.moveTask)
  const index = STATUSES.indexOf(task.status)
  const prev = STATUSES[index - 1]
  const next = STATUSES[index + 1]

  // The card is built anew in the other column, so move the focus to the same button there, or
  // to the opposite one in the first and last column. flushSync puts it on the page first.
  const moveAndFocus = (e: MouseEvent, status: Status, direction: 'prev' | 'next') => {
    flushSync(() => moveTask(task.id, status))
    const card = findTaskElement(task.id)
    const target =
      card?.querySelector<HTMLElement>(`[data-move="${direction}"]`) ??
      card?.querySelector<HTMLElement>('[data-move]')
    // detail is 0 for the keyboard. After a mouse click the page must not jump to the card.
    target?.focus({ preventScroll: e.detail > 0 })
  }

  // The focus stays on a move button, so holding Enter would send the card back and forth
  const ignoreHeldKey = (e: KeyboardEvent) => {
    if (e.repeat && e.key === 'Enter') e.preventDefault()
  }

  return (
    <li
      className={['card', compact && 'compact', isDropTarget && 'drop-before']
        .filter(Boolean)
        .join(' ')}
      data-testid="task-card"
      data-task-id={task.id}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(TASK_DRAG_TYPE, task.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      <div className="card-main">
        <TaskLink task={task} />
        <PriorityBadge priority={task.priority} />
        <TaskProgress task={task} nodes={nodes} />
        {!compact && <CurrentWork task={task} nodes={nodes} />}
      </div>
      <div className="card-actions">
        {!compact && <ShiftButtons task={task} isFirst={isFirst} isLast={isLast} />}
        {prev && (
          <button
            type="button"
            data-move="prev"
            onClick={(e) => moveAndFocus(e, prev, 'prev')}
            onKeyDown={ignoreHeldKey}
            aria-label={`「${task.title}」を${STATUS_LABELS[prev]}へ戻す`}
          >
            ←
          </button>
        )}
        {next && (
          <button
            type="button"
            data-move="next"
            onClick={(e) => moveAndFocus(e, next, 'next')}
            onKeyDown={ignoreHeldKey}
            aria-label={`「${task.title}」を${STATUS_LABELS[next]}へ進める`}
          >
            →
          </button>
        )}
      </div>
    </li>
  )
}
