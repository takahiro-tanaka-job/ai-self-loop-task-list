import { useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { AddSubtaskForm } from './AddSubtaskForm'
import { CardMenu } from './CardMenu'
import { ChangeParentForm } from './ChangeParentForm'
import { TASK_DRAG_TYPE } from './dnd'
import { findTaskElement } from './findTask'
import { isImeKey } from './ime'
import { OpenSubtasks } from './OpenSubtasks'
import { PriorityBadge } from './PriorityBadge'
import { Subtasks } from './Subtasks'
import { useNow } from './useNow'
import type { TaskNode } from '../store/hierarchy'
import type { ScopeId } from '../store/scope'
import { cycleTimeMs, formatDuration, isStalled, leadTimeMs, workAgeMs } from '../store/leadTime'
import {
  PRIORITIES,
  PRIORITY_LABELS,
  STATUSES,
  STATUS_LABELS,
  useBoardStore,
  type Status,
  type Task,
} from '../store/boardStore'

type Props = {
  task: Task
  // From the top of the hierarchy down to the direct parent
  ancestors: Task[]
  subtasks: TaskNode[]
  // Set while only the direct subtasks of one task are shown
  scopeId: ScopeId
  isFirst: boolean
  isLast: boolean
  // A card being dragged would be dropped just before this one
  isDropTarget: boolean
}

export function TaskCard({
  task,
  ancestors,
  subtasks,
  scopeId,
  isFirst,
  isLast,
  isDropTarget,
}: Props) {
  const moveTask = useBoardStore((s) => s.moveTask)
  const shiftTask = useBoardStore((s) => s.shiftTask)
  const renameTask = useBoardStore((s) => s.renameTask)
  const deleteTask = useBoardStore((s) => s.deleteTask)
  const setDescription = useBoardStore((s) => s.setDescription)
  const setPriority = useBoardStore((s) => s.setPriority)
  const stalledAfterDays = useBoardStore((s) => s.stalledAfterDays)
  const [descriptionOpen, setDescriptionOpen] = useState(false)
  const [descriptionDraft, setDescriptionDraft] = useState(task.description)
  const [addingSubtask, setAddingSubtask] = useState(false)
  const [changingParent, setChangingParent] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(task.title)
  const finishedRef = useRef(false)
  const cardRef = useRef<HTMLLIElement>(null)
  const leadTime = leadTimeMs(task)
  const cycleTime = cycleTimeMs(task)
  const workAge = workAgeMs(task, useNow())
  const stalled = isStalled(workAge, stalledAfterDays)
  const className = ['card', isDropTarget && 'drop-before', stalled && 'stalled']
    .filter(Boolean)
    .join(' ')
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
  }

  // Return focus to the menu button so keyboard users keep their place. A card that left the
  // shown subtasks is gone, so then the focus goes to the task whose subtasks are shown.
  const focusMenuButton = () => {
    requestAnimationFrame(() => {
      const target =
        cardRef.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ??
        document.querySelector<HTMLElement>('.board-scope [aria-current]')
      target?.focus()
    })
  }

  // The card is built anew in the other column, so move the focus to the same button there, or
  // to the opposite one in the first and last column. flushSync puts it on the page first.
  const moveAndFocus = (e: MouseEvent, status: Status, direction: 'prev' | 'next') => {
    flushSync(() => moveTask(task.id, status))
    const card = findTaskElement(task.id)
    const target =
      card?.querySelector<HTMLElement>(`[data-move="${direction}"]`) ??
      card?.querySelector<HTMLElement>('[data-move]')
    // detail is 0 for the keyboard. After a mouse click the page must not jump to the card.
    target?.focus({ preventScroll: e.detail > 0 })
  }

  // The focus stays on a move button, so holding Enter would send the card back and forth
  const ignoreHeldKey = (e: KeyboardEvent) => {
    if (e.repeat && e.key === 'Enter') e.preventDefault()
  }

  const toggleDescription = () => {
    if (!descriptionOpen) setDescriptionDraft(task.description)
    setDescriptionOpen(!descriptionOpen)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // While composing Japanese text, Enter and Escape only affect the conversion
    if (isImeKey(e)) return
    if (e.key === 'Enter') {
      e.preventDefault()
      finishEditing(true)
      focusMenuButton()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      finishEditing(false)
      focusMenuButton()
    }
  }

  return (
    <li
      ref={cardRef}
      className={className}
      data-testid="task-card"
      data-task-id={task.id}
      draggable={!editing}
      onDragStart={(e) => {
        e.dataTransfer.setData(TASK_DRAG_TYPE, task.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      {/* The path above the board already shows the parents when there is a scope */}
      {scopeId === null && ancestors.length > 0 && (
        <span className="card-parents">親：{ancestors.map((t) => t.title).join(' › ')}</span>
      )}
      <PriorityBadge priority={task.priority} />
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
      {(descriptionOpen || task.description) && (
        <button
          type="button"
          className="description-toggle"
          onClick={() => {
            toggleDescription()
            // Closing an emptied description removes this button
            if (descriptionOpen && !task.description) focusMenuButton()
          }}
          aria-label={
            descriptionOpen
              ? `「${task.title}」の説明を閉じる`
              : `説明あり：「${task.title}」の説明を開く`
          }
        >
          {descriptionOpen ? '説明を閉じる' : '説明あり'}
        </button>
      )}
      {descriptionOpen && (
        <textarea
          className="card-description-input"
          value={descriptionDraft}
          onChange={(e) => setDescriptionDraft(e.target.value)}
          onBlur={() => setDescription(task.id, descriptionDraft)}
          placeholder="完了条件やメモ"
          rows={3}
          aria-label={`「${task.title}」の説明`}
          autoFocus
        />
      )}
      {workAge !== null && (
        <span className="work-age">
          {stalled && <strong className="stalled-label">滞留</strong>} 着手から{' '}
          {formatDuration(workAge)}
        </span>
      )}
      {leadTime !== null && (
        <span className="lead-time">リードタイム {formatDuration(leadTime)}</span>
      )}
      {cycleTime !== null && (
        <span className="cycle-time">サイクルタイム {formatDuration(cycleTime)}</span>
      )}
      <OpenSubtasks task={task} nodes={subtasks} />
      {subtasks.length > 0 && <Subtasks task={task} nodes={subtasks} summaryOnly={scopeId !== null} />}
      {addingSubtask && (
        <AddSubtaskForm
          parent={task}
          onClose={() => {
            setAddingSubtask(false)
            focusMenuButton()
          }}
        />
      )}
      {changingParent && (
        <ChangeParentForm
          task={task}
          onClose={() => {
            setChangingParent(false)
            focusMenuButton()
          }}
        />
      )}
      <div className="card-actions">
        {/* aria-disabled instead of disabled, so the button keeps focus at the edge of the column */}
        <button
          type="button"
          onClick={() => shiftTask(task.id, 'up', scopeId)}
          aria-disabled={isFirst}
          aria-label={`「${task.title}」を上へ`}
        >
          ↑
        </button>
        <button
          type="button"
          onClick={() => shiftTask(task.id, 'down', scopeId)}
          aria-disabled={isLast}
          aria-label={`「${task.title}」を下へ`}
        >
          ↓
        </button>
        {prev && (
          <button
            type="button"
            data-move="prev"
            onClick={(e) => moveAndFocus(e, prev, 'prev')}
            onKeyDown={ignoreHeldKey}
            aria-label={`「${task.title}」を${STATUS_LABELS[prev]}へ戻す`}
          >
            ←
          </button>
        )}
        {next && (
          <button
            type="button"
            data-move="next"
            onClick={(e) => moveAndFocus(e, next, 'next')}
            onKeyDown={ignoreHeldKey}
            aria-label={`「${task.title}」を${STATUS_LABELS[next]}へ進める`}
          >
            →
          </button>
        )}
        <CardMenu
          label={`「${task.title}」のその他の操作`}
          items={[
            {
              text: descriptionOpen ? '説明を閉じる' : '説明を開く',
              label: `「${task.title}」の説明を${descriptionOpen ? '閉じる' : '開く'}`,
              onSelect: toggleDescription,
            },
            {
              text: 'タイトルを編集',
              label: `「${task.title}」のタイトルを編集`,
              onSelect: startEditing,
            },
            {
              text: '子タスクを追加',
              label: `「${task.title}」に子タスクを追加`,
              onSelect: () => setAddingSubtask(true),
            },
            {
              groupLabel: `「${task.title}」の優先度`,
              choices: [...PRIORITIES, null].map((priority) => {
                const name = priority ? PRIORITY_LABELS[priority] : 'なし'
                return {
                  text: `優先度：${name}`,
                  label: `「${task.title}」の優先度を${name}にする`,
                  checked: task.priority === priority,
                  onSelect: () => setPriority(task.id, priority),
                }
              }),
            },
            {
              text: '親を変更',
              label: `「${task.title}」の親を変更`,
              onSelect: () => setChangingParent(true),
            },
            {
              text: '削除',
              label: `「${task.title}」を削除`,
              danger: true,
              onSelect: () => deleteTask(task.id),
            },
          ]}
        />
      </div>
    </li>
  )
}
