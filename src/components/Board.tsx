import { useEffect, useRef } from 'react'
import { STATUSES, useBoardStore, type Task } from '../store/boardStore'
import { BoardScope } from './BoardScope'
import { Column } from './Column'

// With a scope, only the direct subtasks of that task are shown
export function Board({ scope }: { scope: Task | null }) {
  const boardRevision = useBoardStore((s) => s.boardRevision)
  const rootRef = useRef<HTMLDivElement>(null)
  const scopeId = scope?.id ?? null
  const previousScopeId = useRef(scopeId)

  // The link that was pressed disappears with the old scope, so move the focus to the
  // selected task, or back to its card when every task is shown again
  useEffect(() => {
    const previousId = previousScopeId.current
    if (previousId === scopeId) return
    previousScopeId.current = scopeId
    const root = rootRef.current
    const target =
      scopeId === null
        ? [...(root?.querySelectorAll<HTMLElement>('[data-task-id]') ?? [])]
            .find((el) => el.dataset.taskId === previousId)
            ?.querySelector<HTMLElement>('.show-subtasks')
        : root?.querySelector<HTMLElement>('.board-scope [aria-current]')
    target?.focus()
  }, [scopeId])

  return (
    <div ref={rootRef}>
      {scope && <BoardScope scope={scope} />}
      <div className="board" key={boardRevision}>
        {STATUSES.map((status) => (
          <Column key={status} status={status} scope={scope} />
        ))}
      </div>
    </div>
  )
}
