import { PRIORITY_LABELS, type Priority } from '../store/boardStore'

export function PriorityBadge({ priority }: { priority: Priority | null }) {
  if (priority === null) return null
  return <span className={`priority-badge ${priority}`}>優先度：{PRIORITY_LABELS[priority]}</span>
}
