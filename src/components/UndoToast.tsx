import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import { useBoardStore } from '../store/boardStore'

export const UNDO_TIMEOUT_MS = 5000

// A card on the board, where its menu button takes the focus, or a row in the list
const findTask = (id: string) => {
  const elements = [...document.querySelectorAll<HTMLElement>('[data-task-id]')]
  const element = elements.find((el) => el.dataset.taskId === id)
  return element?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? element
}

// The search box is in every view, and may be the reason why the task is not visible
const findSearchBox = () => document.querySelector<HTMLElement>('[role="search"] input')

export function UndoToast() {
  const lastDeleted = useBoardStore((s) => s.lastDeleted)
  const lastArchived = useBoardStore((s) => s.lastArchived)
  const undoDelete = useBoardStore((s) => s.undoDelete)
  const undoArchive = useBoardStore((s) => s.undoArchive)
  const dismissUndo = useBoardStore((s) => s.dismissUndo)

  useEffect(() => {
    if (!lastDeleted && !lastArchived) return
    const timer = setTimeout(dismissUndo, UNDO_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [lastDeleted, lastArchived, dismissUndo])

  // The undo button disappears with the toast, so move the focus to what came back.
  // flushSync puts it on the page before it is looked up.
  const undoDeleteAndFocus = (id: string) => {
    flushSync(undoDelete)
    ;(findTask(id) ?? findSearchBox())?.focus()
  }

  const undoArchiveAndFocus = (firstId: string) => {
    flushSync(undoArchive)
    const archiveButton = document.querySelector<HTMLElement>('.archive-done')
    ;(archiveButton ?? findTask(firstId) ?? findSearchBox())?.focus()
  }

  return (
    <div className="toast-region" role="status" aria-live="polite" aria-label="通知">
      {lastDeleted && (
        <div className="toast">
          <span>「{lastDeleted.task.title}」を削除しました</span>
          <button type="button" onClick={() => undoDeleteAndFocus(lastDeleted.task.id)}>
            元に戻す
          </button>
        </div>
      )}
      {lastArchived && (
        <div className="toast">
          <span>{lastArchived.length}件をアーカイブしました</span>
          <button type="button" onClick={() => undoArchiveAndFocus(lastArchived[0].id)}>
            元に戻す
          </button>
        </div>
      )}
    </div>
  )
}
