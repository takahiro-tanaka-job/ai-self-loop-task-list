import { useState, type DragEvent } from 'react'
import {
  STATUS_LABELS,
  WIP_STATUSES,
  isOverWipLimit,
  useBoardStore,
  type Status,
  type Task,
  type WipStatus,
} from '../store/boardStore'
import { buildHierarchy } from '../store/hierarchy'
import { averageCycleTimeMs, averageLeadTimeMs, formatDuration } from '../store/leadTime'
import { isInScope } from '../store/scope'
import { isShown } from '../store/search'
import { AddTaskForm } from './AddTaskForm'
import { ArchiveDone } from './ArchiveDone'
import { ArchivedTasks } from './ArchivedTasks'
import { TASK_DRAG_TYPE, dropBeforeId } from './dnd'
import { TaskCard } from './TaskCard'
import { WipLimitInput } from './WipLimitInput'

const isWipStatus = (status: Status): status is WipStatus =>
  (WIP_STATUSES as readonly Status[]).includes(status)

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

export function Column({ status, scope }: { status: Status; scope: Task | null }) {
  const scopeId = scope?.id ?? null
  const tasks = useBoardStore((s) => s.tasks)
  const archived = useBoardStore((s) => s.archived)
  const query = useBoardStore((s) => s.query)
  const keptIds = useBoardStore((s) => s.keptIds)
  const placeTask = useBoardStore((s) => s.placeTask)
  const wipLimit = useBoardStore((s) => (isWipStatus(status) ? s.wipLimits[status] : null))
  const [dragOver, setDragOver] = useState(false)
  // Where a drop would go: before this card, or at the end when null
  const [dropBefore, setDropBefore] = useState<string | null>(null)
  // The WIP limit is about all the work in progress, so it ignores the scope
  const allColumnTasks = tasks.filter((t) => t.status === status)
  const columnTasks = allColumnTasks.filter((t) => isInScope(t, scopeId))
  // Counts and lead time use columnTasks, so searching does not change them
  const visibleTasks = columnTasks.filter((t) => isShown(t, { query, keptIds }))
  const hierarchy = buildHierarchy(tasks, archived)
  const label = STATUS_LABELS[status]
  const finished = status === 'done' ? [...archived.filter((t) => isInScope(t, scopeId)), ...columnTasks] : []
  const averageLeadTime = averageLeadTimeMs(finished)
  const averageCycleTime = averageCycleTimeMs(finished)
  const overLimit = isOverWipLimit(allColumnTasks.length, wipLimit)
  const totalText =
    wipLimit === null ? `${allColumnTasks.length}` : `${allColumnTasks.length} / ${wipLimit}`
  const className = ['column', dragOver && 'drag-over', overLimit && 'over-limit']
    .filter(Boolean)
    .join(' ')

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
    placeTask(id, status, findDropBeforeId(e))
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
            {scope ? columnTasks.length : totalText}
          </span>
          {scope && <span className="count-total">全体 {totalText}</span>}
        </h2>
        {isWipStatus(status) && <WipLimitInput status={status} />}
        {status === 'done' && <ArchiveDone doneCount={columnTasks.length} scopeId={scopeId} />}
      </div>
      {averageLeadTime !== null && (
        <p className="average-lead-time" data-testid="average-lead-time">
          平均リードタイム {formatDuration(averageLeadTime)}
        </p>
      )}
      {averageCycleTime !== null && (
        <p className="average-cycle-time" data-testid="average-cycle-time">
          平均サイクルタイム {formatDuration(averageCycleTime)}
        </p>
      )}
      {status === 'done' && <ArchivedTasks ancestorsOf={hierarchy.ancestorsOf} scopeId={scopeId} />}
      <p className="wip-warning" role="status">
        {overLimit ? `WIP上限（${wipLimit}）を超えています` : ''}
      </p>
      {status === 'todo' && <AddTaskForm parent={scope} />}
      <ul className={dragOver && dropBefore === null ? 'cards drop-at-end' : 'cards'}>
        {visibleTasks.map((task, i) => (
          <TaskCard
            key={task.id}
            task={task}
            ancestors={hierarchy.ancestorsOf(task)}
            scopeId={scopeId}
            subtasks={hierarchy.subtreeOf(task.id)}
            isFirst={i === 0}
            isLast={i === visibleTasks.length - 1}
            isDropTarget={dragOver && dropBefore === task.id}
          />
        ))}
      </ul>
    </section>
  )
}
