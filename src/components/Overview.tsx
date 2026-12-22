import { STATUS_LABELS, siblingsIn, useBoardStore, type Status } from '../store/boardStore'
import { buildHierarchy } from '../store/hierarchy'
import { AddTaskForm } from './AddTaskForm'
import { Lane } from './Lane'

// The first screen: only top-level tasks, one lane each, with the ones in progress on top
export function Overview() {
  const tasks = useBoardStore((s) => s.tasks)
  const { subtreeOf } = buildHierarchy(tasks)

  const lanes = (status: Status) =>
    siblingsIn(tasks, null, status).map((task, i, all) => (
      <Lane
        key={task.id}
        task={task}
        nodes={subtreeOf(task.id)}
        isFirst={i === 0}
        isLast={i === all.length - 1}
      />
    ))
  const heading = (status: Status) => (
    <h2 className={status}>
      {STATUS_LABELS[status]}{' '}
      <span className="count">{siblingsIn(tasks, null, status).length}</span>
    </h2>
  )

  return (
    <div className="overview">
      <AddTaskForm parent={null} />
      {tasks.length === 0 && (
        <p className="empty">
          まず大きなタスク（目的や成果）を1つ追加してください。その中に子タスクを作って進めます。
        </p>
      )}
      {(['doing', 'todo'] as const).map((status) => (
        <section key={status} className="lanes" aria-label={STATUS_LABELS[status]}>
          {heading(status)}
          {lanes(status)}
        </section>
      ))}
      {siblingsIn(tasks, null, 'done').length > 0 && (
        <section className="lanes" aria-label={STATUS_LABELS.done}>
          <details>
            <summary>{heading('done')}</summary>
            {lanes('done')}
          </details>
        </section>
      )}
    </div>
  )
}
