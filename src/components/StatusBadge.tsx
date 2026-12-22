import { STATUS_LABELS, type Status } from '../store/boardStore'

export function StatusBadge({ status, archived }: { status: Status; archived: boolean }) {
  return (
    <span className={`status-badge ${status}`}>
      {STATUS_LABELS[status]}
      {archived && '（アーカイブ済み）'}
    </span>
  )
}
