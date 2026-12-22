import { useId, useRef, useState } from 'react'
import { useBoardStore, type Task } from '../store/boardStore'
import type { TaskNode } from '../store/hierarchy'
import { AddSubtaskForm } from './AddSubtaskForm'
import { CurrentWork } from './CurrentWork'
import { PriorityBadge } from './PriorityBadge'
import { ShiftButtons } from './ShiftButtons'
import { StatusSwitch } from './StatusSwitch'
import { SubtaskBoard } from './SubtaskBoard'
import { TaskLink } from './TaskLink'
import { TaskProgress } from './TaskProgress'

type Props = { task: Task; nodes: TaskNode[]; isFirst: boolean; isLast: boolean }

// One top-level task: how it is going at a glance, and its own kanban when opened
export function Lane({ task, nodes, isFirst, isLast }: Props) {
  const openedByHand = useBoardStore((s) => s.laneOpen[task.id])
  const setLaneOpen = useBoardStore((s) => s.setLaneOpen)
  const [adding, setAdding] = useState(false)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const bodyId = useId()
  // What is in progress shows its kanban until it is closed by hand
  const open = openedByHand ?? (task.status === 'doing' && nodes.length > 0)

  return (
    <article className={`lane ${task.status}`} aria-label={task.title} data-task-id={task.id}>
      <div className="lane-header">
        <button
          type="button"
          className="lane-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          aria-label={`「${task.title}」の子タスク`}
          onClick={() => setLaneOpen(task.id, !open)}
        >
          {open ? '▾' : '▸'}
        </button>
        <div className="lane-main">
          <h3>
            <TaskLink task={task} />
            <PriorityBadge priority={task.priority} />
          </h3>
          <CurrentWork task={task} nodes={nodes} />
        </div>
        <TaskProgress task={task} nodes={nodes} />
        <div className="lane-actions">
          <StatusSwitch task={task} />
          <ShiftButtons task={task} isFirst={isFirst} isLast={isLast} />
        </div>
      </div>
      <div id={bodyId} className="lane-body" hidden={!open}>
        {open && (
          <>
            {nodes.length > 0 && <SubtaskBoard parent={task} compact />}
            {adding ? (
              <AddSubtaskForm
                parent={task}
                onClose={() => {
                  setAdding(false)
                  requestAnimationFrame(() => addButtonRef.current?.focus())
                }}
              />
            ) : (
              <button
                ref={addButtonRef}
                type="button"
                className="add-subtask"
                aria-label={`「${task.title}」に子タスクを追加`}
                onClick={() => setAdding(true)}
              >
                ＋ 子タスク
              </button>
            )}
          </>
        )}
      </div>
    </article>
  )
}
