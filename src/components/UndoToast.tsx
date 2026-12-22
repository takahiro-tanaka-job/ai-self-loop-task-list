import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import { useBoardStore } from '../store/boardStore'
import { findTaskElement } from './findTask'

export const UNDO_TIMEOUT_MS = 5000

// A task in the overview or on a board, where its link takes the focus, or a row in the list
const findTask = (id: string) => {
  const element = findTaskElement(id)
  if (element?.role === 'treeitem') return element
  return element?.querySelector<HTMLElement>('.task-link') ?? element
}

// The search box is in every view, and may be the reason why the task is not visible
const findSearchBox = () => document.querySelector<HTMLElement>('[role="search"] input')

export function UndoToast() {
  const lastDeleted = useBoardStore((s) => s.lastDeleted)
  const undoDelete = useBoardStore((s) => s.undoDelete)
  const dismissUndo = useBoardStore((s) => s.dismissUndo)

  useEffect(() => {
    if (!lastDeleted) return
    const timer = setTimeout(dismissUndo, UNDO_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [lastDeleted, dismissUndo])

  // The undo button disappears with the toast, so move the focus to what came back.
  // flushSync puts it on the page before it is looked up.
  const undoDeleteAndFocus = (id: string) => {
    flushSync(undoDelete)
    ;(findTask(id) ?? findSearchBox())?.focus()
  }

  return (
    <div className="toast-region" role="status" aria-live="polite" aria-label="通知">
      {lastDeleted && (
        <div className="toast">
          <span>
            「{lastDeleted.task.title}」を削除しました
            {lastDeleted.childIds.length > 0 &&
              `（子タスク ${lastDeleted.childIds.length}件は1つ上の階層に残しました）`}
          </span>
          <button type="button" onClick={() => undoDeleteAndFocus(lastDeleted.task.id)}>
            元に戻す
          </button>
        </div>
      )}
    </div>
  )
}
