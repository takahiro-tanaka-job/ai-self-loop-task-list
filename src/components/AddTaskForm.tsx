import { useState, type FormEvent } from 'react'
import { useBoardStore, type Task } from '../store/boardStore'

// With a parent, new tasks become its subtasks
export function AddTaskForm({ parent }: { parent: Task | null }) {
  const addTask = useBoardStore((s) => s.addTask)
  const [title, setTitle] = useState('')

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    addTask(title, parent?.id)
    setTitle('')
  }

  return (
    <form className="add-form" onSubmit={onSubmit}>
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={parent ? '新しい子タスク' : '新しいタスク'}
        aria-label={parent ? `「${parent.title}」の新しい子タスクのタイトル` : '新しいタスクのタイトル'}
      />
      <button type="submit">追加</button>
    </form>
  )
}
