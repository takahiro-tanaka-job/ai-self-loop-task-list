import { useBoardStore } from '../store/boardStore'

export function ArchiveDone({ doneCount }: { doneCount: number }) {
  const archiveDone = useBoardStore((s) => s.archiveDone)
  // aria-disabled instead of disabled, so the button keeps focus after it empties the column
  return (
    <button
      type="button"
      className="archive-done"
      onClick={archiveDone}
      aria-disabled={doneCount === 0}
      aria-label="Doneのタスクをすべてアーカイブ"
    >
      アーカイブ
    </button>
  )
}
