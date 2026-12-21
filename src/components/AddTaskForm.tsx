import { useState, type FormEvent } from 'react'
import { useBoardStore } from '../store/boardStore'

export function AddTaskForm() {
  const addTask = useBoardStore((s) => s.addTask)
  const [title, setTitle] = useState('')

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    addTask(title)
    setTitle('')
  }

  return (
    <form className="add-form" onSubmit={onSubmit}>
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="新しいタスク"
        aria-label="新しいタスクのタイトル"
      />
      <button type="submit">追加</button>
    </form>
  )
}
