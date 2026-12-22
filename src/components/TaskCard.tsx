import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { TASK_DRAG_TYPE } from './dnd'
import { formatDuration, leadTimeMs } from '../store/leadTime'
import { STATUSES, STATUS_LABELS, useBoardStore, type Task } from '../store/boardStore'

type Props = {
  task: Task
  isFirst: boolean
  isLast: boolean
  // A card being dragged would be dropped just before this one
  isDropTarget: boolean
}

export function TaskCard({ task, isFirst, isLast, isDropTarget }: Props) {
  const moveTask = useBoardStore((s) => s.moveTask)
  const shiftTask = useBoardStore((s) => s.shiftTask)
  const renameTask = useBoardStore((s) => s.renameTask)
  const deleteTask = useBoardStore((s) => s.deleteTask)
  const setDescription = useBoardStore((s) => s.setDescription)
  const [descriptionOpen, setDescriptionOpen] = useState(false)
  const [descriptionDraft, setDescriptionDraft] = useState(task.description)
  const descriptionId = useId()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(task.title)
  const finishedRef = useRef(false)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const leadTime = leadTimeMs(task)
  const index = STATUSES.indexOf(task.status)
  const prev = STATUSES[index - 1]
  const next = STATUSES[index + 1]

  const startEditing = () => {
    finishedRef.current = false
    setDraft(task.title)
    setEditing(true)
  }

  const finishEditing = (save: boolean) => {
    if (finishedRef.current) return
    finishedRef.current = true
    if (save) renameTask(task.id, draft)
    setEditing(false)
    // Return focus to the edit button so keyboard users keep their place
    requestAnimationFrame(() => editButtonRef.current?.focus())
  }

  const toggleDescription = () => {
    if (!descriptionOpen) setDescriptionDraft(task.description)
    setDescriptionOpen(!descriptionOpen)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      finishEditing(true)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      finishEditing(false)
    }
  }

  return (
    <li
      className={isDropTarget ? 'card drop-before' : 'card'}
      data-testid="task-card"
      data-task-id={task.id}
      draggable={!editing}
      onDragStart={(e) => {
        e.dataTransfer.setData(TASK_DRAG_TYPE, task.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      {editing ? (
        <input
          className="card-title-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => finishEditing(true)}
          aria-label={`「${task.title}」の新しいタイトル`}
          autoFocus
        />
      ) : (
        <span className="card-title" onDoubleClick={startEditing}>
          {task.title}
        </span>
      )}
      {descriptionOpen ? (
        <textarea
          id={descriptionId}
          className="card-description-input"
          value={descriptionDraft}
          onChange={(e) => setDescriptionDraft(e.target.value)}
          onBlur={() => setDescription(task.id, descriptionDraft)}
          placeholder="完了条件やメモ"
          rows={3}
          aria-label={`「${task.title}」の説明`}
        />
      ) : (
        task.description && <span className="has-description">説明あり</span>
      )}
      {leadTime !== null && (
        <span className="lead-time">リードタイム {formatDuration(leadTime)}</span>
      )}
      <div className="card-actions">
        <button
          type="button"
          onClick={toggleDescription}
          aria-expanded={descriptionOpen}
          aria-controls={descriptionOpen ? descriptionId : undefined}
          aria-label={`「${task.title}」の説明を${descriptionOpen ? '閉じる' : '開く'}`}
        >
          説明
        </button>
        {!editing && (
          <button
            type="button"
            ref={editButtonRef}
            onClick={startEditing}
            aria-label={`「${task.title}」のタイトルを編集`}
          >
            編集
          </button>
        )}
        {/* aria-disabled instead of disabled, so the button keeps focus at the edge of the column */}
        <button
          type="button"
          onClick={() => shiftTask(task.id, 'up')}
          aria-disabled={isFirst}
          aria-label={`「${task.title}」を上へ`}
        >
          ↑
        </button>
        <button
          type="button"
          onClick={() => shiftTask(task.id, 'down')}
          aria-disabled={isLast}
          aria-label={`「${task.title}」を下へ`}
        >
          ↓
        </button>
        {prev && (
          <button
            type="button"
            onClick={() => moveTask(task.id, prev)}
            aria-label={`「${task.title}」を${STATUS_LABELS[prev]}へ戻す`}
          >
            ←
          </button>
        )}
        {next && (
          <button
            type="button"
            onClick={() => moveTask(task.id, next)}
            aria-label={`「${task.title}」を${STATUS_LABELS[next]}へ進める`}
          >
            →
          </button>
        )}
        <button
          type="button"
          className="danger"
          onClick={() => deleteTask(task.id)}
          aria-label={`「${task.title}」を削除`}
        >
          削除
        </button>
      </div>
    </li>
  )
}
