import { useBoardStore, type Task } from '../store/boardStore'
import { taskHref } from './view'

// The title of a task; opens the page of that task
export function TaskLink({
  task,
  className = '',
  tabIndex,
}: {
  task: Task
  className?: string
  tabIndex?: number
}) {
  const setQuery = useBoardStore((s) => s.setQuery)
  return (
    <a
      className={`task-link ${className}`}
      href={taskHref(task.id)}
      tabIndex={tabIndex}
      // The card around it is what can be dragged
      draggable={false}
      // The search results are in front of the page, so close them
      onClick={() => setQuery('')}
    >
      {task.title}
    </a>
  )
}
