import { useState, type DragEvent } from 'react'
import { STATUS_LABELS, useBoardStore, type Status } from '../store/boardStore'
import { AddTaskForm } from './AddTaskForm'
import { TASK_DRAG_TYPE } from './dnd'
import { TaskCard } from './TaskCard'

const isTaskDrag = (e: DragEvent) => e.dataTransfer.types.includes(TASK_DRAG_TYPE)

export function Column({ status }: { status: Status }) {
  const tasks = useBoardStore((s) => s.tasks)
  const moveTask = useBoardStore((s) => s.moveTask)
  const [dragOver, setDragOver] = useState(false)
  const columnTasks = tasks.filter((t) => t.status === status)
  const label = STATUS_LABELS[status]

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
      className={dragOver ? 'column drag-over' : 'column'}
      aria-label={label}
      data-testid={`column-${status}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <h2>
        {label} <span className="count">{columnTasks.length}</span>
      </h2>
      {status === 'todo' && <AddTaskForm />}
      <ul className="cards">
        {columnTasks.map((task) => (
          <TaskCard key={task.id} task={task} />
        ))}
      </ul>
    </section>
  )
}
