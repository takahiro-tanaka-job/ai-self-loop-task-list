import { useState, type FormEvent } from 'react'
import { isImeKey } from './ime'
import { useBoardStore, type Task } from '../store/boardStore'

export function AddSubtaskForm({ parent, onClose }: { parent: Task; onClose: () => void }) {
  const addTask = useBoardStore((s) => s.addTask)
  const [title, setTitle] = useState('')

  // Stays open after adding, so several subtasks can be entered in a row
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    addTask(title, parent.id)
    setTitle('')
  }

  return (
    <form
      className="add-subtask-form"
      onSubmit={onSubmit}
      onKeyDown={(e) => {
        // While composing Japanese text, Escape only cancels the conversion
        if (e.key === 'Escape' && !isImeKey(e)) onClose()
      }}
    >
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="子タスク"
        aria-label={`「${parent.title}」の子タスクのタイトル`}
        autoFocus
      />
      <button type="submit" aria-label={`「${parent.title}」に子タスクを追加する`}>
        追加
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label={`「${parent.title}」の子タスクの入力を閉じる`}
      >
        閉じる
      </button>
    </form>
  )
}
