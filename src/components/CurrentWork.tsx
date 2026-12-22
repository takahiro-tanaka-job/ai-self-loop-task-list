import { useBoardStore, type Task } from '../store/boardStore'
import { currentWork, nextWork, type TaskNode } from '../store/hierarchy'
import { TaskLink } from './TaskLink'

const SHOWN = 3

// What is going on below a task right now, at any depth; when nothing is, what comes next
export function CurrentWork({ task, nodes }: { task: Task; nodes: TaskNode[] }) {
  const tasks = useBoardStore((s) => s.tasks)
  const current = currentWork(nodes)
  const next = current.length === 0 && task.status !== 'done' ? nextWork(tasks, task.id) : null
  const shown = next ? [next] : current.slice(0, SHOWN)
  if (shown.length === 0) return null
  return (
    <p className="current-work">
      <span className={next ? 'work-label next' : 'work-label'}>{next ? '次' : 'いま'}</span>
      {shown.map((t) => (
        <TaskLink key={t.id} task={t} />
      ))}
      {current.length > SHOWN && <span>ほか{current.length - SHOWN}件</span>}
    </p>
  )
}
