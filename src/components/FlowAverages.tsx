import type { Task } from '../store/boardStore'
import {
  RECENT_DAYS,
  averageTime,
  cycleTimeMs,
  formatDuration,
  isRecentlyDone,
  leadTimeMs,
} from '../store/leadTime'
import { useNow } from './useNow'

const ROWS = [
  { name: 'average-lead-time', label: '平均リードタイム', timeOf: leadTimeMs },
  { name: 'average-cycle-time', label: '平均サイクルタイム', timeOf: cycleTimeMs },
]

// In a narrow column the text wraps only before the count
function Average({ average }: { average: ReturnType<typeof averageTime> }) {
  if (!average) return '0件'
  return (
    <>
      <span>{formatDuration(average.ms)}</span>
      <wbr />
      <span>（{average.count}件）</span>
    </>
  )
}

// Compares how fast work was finished recently with all the time before
export function FlowAverages({ finished }: { finished: Task[] }) {
  const now = useNow()
  const recent = finished.filter((t) => isRecentlyDone(t, now))
  const rows = ROWS.filter(({ timeOf }) => averageTime(finished, timeOf))
  if (rows.length === 0) return null

  return (
    <table className="flow-averages" aria-label="完了したタスクの平均">
      <thead>
        <tr>
          <td />
          <th scope="col">直近{RECENT_DAYS}日</th>
          <th scope="col">全期間</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ name, label, timeOf }) => (
          <tr key={name} className={name}>
            <th scope="row">{label}</th>
            <td data-testid={`${name}-recent`}>
              <Average average={averageTime(recent, timeOf)} />
            </td>
            <td data-testid={name}>
              <Average average={averageTime(finished, timeOf)} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
