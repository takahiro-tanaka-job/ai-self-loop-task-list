import { useEffect, useId, useRef, useState } from 'react'
import { useBoardStore } from '../store/boardStore'
import type { Hierarchy } from '../store/hierarchy'
import { formatDuration, leadTimeMs } from '../store/leadTime'
import { isInScope, type ScopeId } from '../store/scope'
import { matchesQuery } from '../store/search'

type Props = Pick<Hierarchy, 'ancestorsOf'> & { scopeId: ScopeId }

export function ArchivedTasks({ ancestorsOf, scopeId }: Props) {
  const allArchived = useBoardStore((s) => s.archived)
  const query = useBoardStore((s) => s.query)
  const restoreArchived = useBoardStore((s) => s.restoreArchived)
  const revealing = useBoardStore((s) => s.revealingArchived)
  const setRevealing = useBoardStore((s) => s.setRevealingArchived)
  const [open, setOpen] = useState(false)
  if (revealing && !open) setOpen(true)
  const listId = useId()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!revealing) return
    toggleRef.current?.focus({ preventScroll: true })
    // The whole list, not only the button that has the focus
    rootRef.current?.scrollIntoView({ block: 'nearest' })
    setRevealing(false)
  }, [revealing, setRevealing])

  const archived = allArchived.filter((t) => isInScope(t, scopeId))
  if (archived.length === 0) return null

  // The latest archived first, since that is the one most likely archived by mistake
  const visible = archived.filter((t) => matchesQuery(t, query)).reverse()

  const restore = (id: string, button: HTMLButtonElement) => {
    // The pressed button is about to disappear, so move the focus to what stays
    const row = button.closest('li')
    const neighbour = row?.nextElementSibling ?? row?.previousElementSibling
    const target =
      neighbour?.querySelector('button') ??
      (archived.length > 1
        ? toggleRef.current
        : button.closest('section')?.querySelector<HTMLButtonElement>('.archive-done'))
    target?.focus()
    restoreArchived(id)
  }

  return (
    <div className="archived" ref={rootRef}>
      <button
        type="button"
        ref={toggleRef}
        className="archived-count"
        data-testid="archived-count"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
      >
        アーカイブ済み {archived.length}件
      </button>
      {open && (
        <div id={listId}>
          {visible.length === 0 ? (
            <p className="archived-note">検索に一致するアーカイブ済みのタスクはありません</p>
          ) : (
            <ul className="archived-list" aria-label="アーカイブ済みのタスク">
              {visible.map((task) => {
                const ancestors = ancestorsOf(task)
                const leadTime = leadTimeMs(task)
                return (
                  <li key={task.id}>
                    {ancestors.length > 0 && (
                      <span className="card-parents">
                        親：{ancestors.map((t) => t.title).join(' › ')}
                      </span>
                    )}
                    <span className="archived-title">{task.title}</span>
                    {task.doneAt !== null && (
                      <span className="archived-done-at">
                        完了 {new Date(task.doneAt).toLocaleDateString('ja-JP')}
                      </span>
                    )}
                    {leadTime !== null && (
                      <span className="lead-time">リードタイム {formatDuration(leadTime)}</span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => restore(task.id, e.currentTarget)}
                      aria-label={`「${task.title}」をDoneへ戻す`}
                    >
                      Doneへ戻す
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
