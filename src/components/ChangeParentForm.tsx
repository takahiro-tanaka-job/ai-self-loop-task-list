import { useState, type FormEvent } from 'react'
import { useBoardStore, type Task } from '../store/boardStore'
import { buildHierarchy, parentOptions } from '../store/hierarchy'

export function ChangeParentForm({ task, onClose }: { task: Task; onClose: () => void }) {
  const tasks = useBoardStore((s) => s.tasks)
  const archived = useBoardStore((s) => s.archived)
  const changeParent = useBoardStore((s) => s.changeParent)
  const [selectedId, setSelectedId] = useState(task.parentId)
  const options = parentOptions(buildHierarchy(tasks, archived).tree, task)
  // The selected task may have been deleted while this form is open
  const parentId = options.some((o) => o.id === selectedId) ? selectedId : null

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    changeParent(task.id, parentId)
    onClose()
  }

  return (
    <form
      className="change-parent-form"
      onSubmit={onSubmit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      <select
        value={parentId ?? ''}
        onChange={(e) => setSelectedId(e.target.value || null)}
        aria-label={`「${task.title}」の新しい親`}
        autoFocus
      >
        <option value="">親なし</option>
        {options.map(({ id, path }) => (
          <option key={id} value={id}>
            {path}
          </option>
        ))}
      </select>
      <button type="submit" aria-label={`「${task.title}」の親を変更する`}>
        変更
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label={`「${task.title}」の親の変更をキャンセル`}
      >
        キャンセル
      </button>
    </form>
  )
}
