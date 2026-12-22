import { useRef, useState } from 'react'
import {
  PRIORITIES,
  PRIORITY_LABELS,
  useBoardStore,
  type Priority,
  type Task,
} from '../store/boardStore'
import { buildHierarchy } from '../store/hierarchy'
import { AddTaskForm } from './AddTaskForm'
import { ChangeParentForm } from './ChangeParentForm'
import { CurrentWork } from './CurrentWork'
import { StatusSwitch } from './StatusSwitch'
import { SubtaskBoard } from './SubtaskBoard'
import { TaskProgress } from './TaskProgress'
import { TaskTitle } from './TaskTitle'
import { HOME_HREF, taskHref } from './view'

// One task opened: everything that can be done with it, and the kanban of its direct subtasks
export function TaskPage({ task }: { task: Task }) {
  const tasks = useBoardStore((s) => s.tasks)
  const setDescription = useBoardStore((s) => s.setDescription)
  const setPriority = useBoardStore((s) => s.setPriority)
  const deleteTask = useBoardStore((s) => s.deleteTask)
  const [description, setDraft] = useState(task.description)
  const [changingParent, setChangingParent] = useState(false)
  const parentButtonRef = useRef<HTMLButtonElement>(null)
  const { ancestorsOf, subtreeOf } = buildHierarchy(tasks)
  const nodes = subtreeOf(task.id)

  const remove = () => {
    window.location.hash = task.parentId === null ? HOME_HREF : taskHref(task.parentId)
    deleteTask(task.id)
  }

  return (
    <div className="task-page">
      <nav className="path" aria-label="上の階層">
        <ol>
          <li>
            <a href={HOME_HREF}>全体</a>
          </li>
          {ancestorsOf(task).map((t) => (
            <li key={t.id}>
              <a href={taskHref(t.id)}>{t.title}</a>
            </li>
          ))}
          <li aria-current="page">{task.title}</li>
        </ol>
      </nav>
      <section className={`task-panel ${task.status}`} aria-label={`「${task.title}」の内容`}>
        <div className="task-panel-header">
          <TaskTitle task={task} />
          <StatusSwitch task={task} />
        </div>
        <TaskProgress task={task} nodes={nodes} />
        <CurrentWork task={task} nodes={nodes} />
        <textarea
          value={description}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setDescription(task.id, description)}
          placeholder="目的・完了条件・メモ"
          rows={2}
          aria-label={`「${task.title}」の説明`}
        />
        <div className="task-panel-actions">
          <label>
            優先度{' '}
            <select
              value={task.priority ?? ''}
              onChange={(e) => setPriority(task.id, (e.target.value || null) as Priority | null)}
              aria-label={`「${task.title}」の優先度`}
            >
              <option value="">なし</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </option>
              ))}
            </select>
          </label>
          {changingParent ? (
            <ChangeParentForm
              task={task}
              onClose={() => {
                setChangingParent(false)
                requestAnimationFrame(() => parentButtonRef.current?.focus())
              }}
            />
          ) : (
            <button
              ref={parentButtonRef}
              type="button"
              onClick={() => setChangingParent(true)}
              aria-label={`「${task.title}」の親を変更`}
            >
              親を変更
            </button>
          )}
          <button
            type="button"
            className="danger"
            onClick={remove}
            aria-label={`「${task.title}」を削除`}
          >
            削除
          </button>
        </div>
      </section>
      <div className="subtasks-header">
        <h3>子タスク</h3>
        <AddTaskForm parent={task} />
      </div>
      <SubtaskBoard parent={task} />
    </div>
  )
}
