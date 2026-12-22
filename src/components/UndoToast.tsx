import { useEffect } from 'react'
import { useBoardStore } from '../store/boardStore'

export const UNDO_TIMEOUT_MS = 5000

export function UndoToast() {
  const lastDeleted = useBoardStore((s) => s.lastDeleted)
  const undoDelete = useBoardStore((s) => s.undoDelete)
  const dismissUndo = useBoardStore((s) => s.dismissUndo)

  useEffect(() => {
    if (!lastDeleted) return
    const timer = setTimeout(dismissUndo, UNDO_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [lastDeleted, dismissUndo])

  return (
    <div className="toast-region" role="status" aria-live="polite" aria-label="通知">
      {lastDeleted && (
        <div className="toast">
          <span>「{lastDeleted.task.title}」を削除しました</span>
          <button type="button" onClick={undoDelete}>
            元に戻す
          </button>
        </div>
      )}
    </div>
  )
}
