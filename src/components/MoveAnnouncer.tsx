import { useEffect } from 'react'
import {
  STATUS_LABELS,
  useBoardStore,
  type MovedTask,
  type ReparentedTask,
} from '../store/boardStore'

export const MOVE_MESSAGE_MS = 5000

const message = (moved: MovedTask | ReparentedTask) => {
  if ('status' in moved) {
    const place = `「${moved.title}」を ${STATUS_LABELS[moved.status]} の ${moved.position}/${moved.total} 番目に移動しました`
    return moved.openSubtasks > 0
      ? `${place}。未完了の子タスクが ${moved.openSubtasks}件あります`
      : place
  }
  return moved.parentTitle === null
    ? `「${moved.title}」を親なしにしました`
    : `「${moved.title}」の親を「${moved.parentTitle}」に変更しました`
}

// Tells screen reader users where a card went. Separate from the undo toast, so a move
// neither replaces the undo button nor makes the toast's message be read again.
export function MoveAnnouncer() {
  const moved = useBoardStore((s) => s.lastMoved)
  const dismissMoved = useBoardStore((s) => s.dismissMoved)

  useEffect(() => {
    if (!moved) return
    const timer = setTimeout(dismissMoved, MOVE_MESSAGE_MS)
    return () => clearTimeout(timer)
  }, [moved, dismissMoved])

  return (
    <div className="visually-hidden" role="status" aria-live="polite" aria-label="移動結果">
      {moved && message(moved)}
    </div>
  )
}
