import { useBoardStore } from '../store/boardStore'
import type { ScopeId } from '../store/scope'

export function ArchiveDone({ doneCount, scopeId }: { doneCount: number; scopeId: ScopeId }) {
  const archiveDone = useBoardStore((s) => s.archiveDone)
  // aria-disabled instead of disabled, so the button keeps focus after it empties the column
  return (
    <button
      type="button"
      className="archive-done"
      onClick={() => archiveDone(scopeId)}
      aria-disabled={doneCount === 0}
      aria-label={
        scopeId === null ? 'Doneのタスクをすべてアーカイブ' : '表示中のDoneのタスクをアーカイブ'
      }
    >
      アーカイブ
    </button>
  )
}
