import { useRef, useState, type KeyboardEvent } from 'react'
import { useBoardStore, type Task } from '../store/boardStore'
import { isImeKey } from './ime'

// The heading of the page of a task, which can be edited in place
export function TaskTitle({ task }: { task: Task }) {
  const renameTask = useBoardStore((s) => s.renameTask)
  const [draft, setDraft] = useState<string | null>(null)
  const finishedRef = useRef(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const start = () => {
    finishedRef.current = false
    setDraft(task.title)
  }

  // Leaving the input also ends the editing, so make sure this happens only once
  const finish = (save: boolean) => {
    if (finishedRef.current) return
    finishedRef.current = true
    if (save && draft !== null) renameTask(task.id, draft)
    setDraft(null)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    // While composing Japanese text, Enter and Escape only affect the conversion
    if (isImeKey(e) || (e.key !== 'Enter' && e.key !== 'Escape')) return
    e.preventDefault()
    finish(e.key === 'Enter')
    requestAnimationFrame(() => buttonRef.current?.focus())
  }

  if (draft !== null) {
    return (
      <input
        className="title-input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => finish(true)}
        aria-label={`「${task.title}」の新しい名前`}
        autoFocus
      />
    )
  }
  return (
    <div className="task-title">
      <h2 tabIndex={-1} onDoubleClick={start}>
        {task.title}
      </h2>
      <button ref={buttonRef} type="button" onClick={start} aria-label={`「${task.title}」の名前を変更`}>
        名前を変更
      </button>
    </div>
  )
}
