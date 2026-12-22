import { useState, type DragEvent } from 'react'
import {
  STATUS_LABELS,
  WIP_STATUSES,
  isOverWipLimit,
  useBoardStore,
  type Status,
  type WipStatus,
} from '../store/boardStore'
import { averageLeadTimeMs, formatDuration } from '../store/leadTime'
import { AddTaskForm } from './AddTaskForm'
import { TASK_DRAG_TYPE } from './dnd'
import { TaskCard } from './TaskCard'
import { WipLimitInput } from './WipLimitInput'

const isWipStatus = (status: Status): status is WipStatus =>
  (WIP_STATUSES as readonly Status[]).includes(status)

const isTaskDrag = (e: DragEvent) => e.dataTransfer.types.includes(TASK_DRAG_TYPE)

export function Column({ status }: { status: Status }) {
  const tasks = useBoardStore((s) => s.tasks)
  const moveTask = useBoardStore((s) => s.moveTask)
  const wipLimit = useBoardStore((s) => (isWipStatus(status) ? s.wipLimits[status] : null))
  const [dragOver, setDragOver] = useState(false)
  const columnTasks = tasks.filter((t) => t.status === status)
  const label = STATUS_LABELS[status]
  const averageLeadTime = status === 'done' ? averageLeadTimeMs(columnTasks) : null
  const overLimit = isOverWipLimit(columnTasks.length, wipLimit)
  const className = ['column', dragOver && 'drag-over', overLimit && 'over-limit']
    .filter(Boolean)
    .join(' ')

  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (!isTaskDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDragOver(true)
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
    const task = tasks.find((t) => t.id === id)
    if (task && task.status !== status) moveTask(id, status)
  }

  return (
    <section
      className={className}
      aria-label={label}
      data-testid={`column-${status}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="column-header">
        <h2>
          {label}{' '}
          <span className="count" data-testid={`count-${status}`}>
            {wipLimit === null ? columnTasks.length : `${columnTasks.length} / ${wipLimit}`}
          </span>
        </h2>
        {isWipStatus(status) && <WipLimitInput status={status} />}
      </div>
      {averageLeadTime !== null && (
        <p className="average-lead-time" data-testid="average-lead-time">
          平均リードタイム {formatDuration(averageLeadTime)}
        </p>
      )}
      <p className="wip-warning" role="status">
        {overLimit ? `WIP上限（${wipLimit}）を超えています` : ''}
      </p>
      {status === 'todo' && <AddTaskForm />}
      <ul className="cards">
        {columnTasks.map((task) => (
          <TaskCard key={task.id} task={task} />
        ))}
      </ul>
    </section>
  )
}
