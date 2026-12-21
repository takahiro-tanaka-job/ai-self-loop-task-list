import { STATUS_LABELS, useBoardStore, type Status } from '../store/boardStore'
import { AddTaskForm } from './AddTaskForm'
import { TaskCard } from './TaskCard'

export function Column({ status }: { status: Status }) {
  const tasks = useBoardStore((s) => s.tasks)
  const columnTasks = tasks.filter((t) => t.status === status)
  const label = STATUS_LABELS[status]

  return (
    <section className="column" aria-label={label} data-testid={`column-${status}`}>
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
