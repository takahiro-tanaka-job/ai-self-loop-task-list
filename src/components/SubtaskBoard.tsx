import { useState, type DragEvent } from 'react'
import {
  STATUSES,
  STATUS_LABELS,
  siblingsIn,
  useBoardStore,
  type Status,
  type Task,
} from '../store/boardStore'
import { buildHierarchy } from '../store/hierarchy'
import { TASK_DRAG_TYPE, dropBeforeId } from './dnd'
import { SubtaskCard } from './SubtaskCard'

type Props = { parent: Task; compact?: boolean }

// The kanban of one task: only its direct subtasks, so levels never mix
export function SubtaskBoard({ parent, compact = false }: Props) {
  return (
    <div className="board">
      {STATUSES.map((status) => (
        <SubtaskColumn key={status} parent={parent} status={status} compact={compact} />
      ))}
    </div>
  )
}

const isTaskDrag = (e: DragEvent) => e.dataTransfer.types.includes(TASK_DRAG_TYPE)

const findDropBeforeId = (e: DragEvent<HTMLElement>) => {
  const cards = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-task-id]')]
  return dropBeforeId(
    cards.map((el) => {
      const { top, height } = el.getBoundingClientRect()
      return { id: el.dataset.taskId!, top, height }
    }),
    e.clientY,
  )
}

function SubtaskColumn({
  parent,
  status,
  compact,
}: {
  parent: Task
  status: Status
  compact: boolean
}) {
  const tasks = useBoardStore((s) => s.tasks)
  const placeTask = useBoardStore((s) => s.placeTask)
  const [dragOver, setDragOver] = useState(false)
  // Where a drop would go: before this card, or at the end when null
  const [dropBefore, setDropBefore] = useState<string | null>(null)
  const cards = siblingsIn(tasks, parent.id, status)
  const { subtreeOf } = buildHierarchy(tasks)

  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (!isTaskDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDragOver(true)
    setDropBefore(findDropBeforeId(e))
  }

  const onDragLeave = (e: DragEvent<HTMLElement>) => {
    // Ignore leaves into this column's own children
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragOver(false)
  }

  const onDrop = (e: DragEvent<HTMLElement>) => {
    setDragOver(false)
    const id = e.dataTransfer.getData(TASK_DRAG_TYPE)
    if (!id) return
    e.preventDefault()
    placeTask(id, status, findDropBeforeId(e), parent.id)
  }

  return (
    <section
      className={dragOver ? 'column drag-over' : 'column'}
      aria-label={`「${parent.title}」の${STATUS_LABELS[status]}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <h4 className={status}>
        {STATUS_LABELS[status]} <span className="count">{cards.length}</span>
      </h4>
      <ul className={dragOver && dropBefore === null ? 'cards drop-at-end' : 'cards'}>
        {cards.map((task, i) => (
          <SubtaskCard
            key={task.id}
            task={task}
            nodes={subtreeOf(task.id)}
            compact={compact}
            isFirst={i === 0}
            isLast={i === cards.length - 1}
            isDropTarget={dragOver && dropBefore === task.id}
          />
        ))}
      </ul>
    </section>
  )
}
