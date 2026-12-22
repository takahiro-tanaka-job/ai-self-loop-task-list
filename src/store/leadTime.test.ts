import { describe, expect, it } from 'vitest'
import { averageLeadTimeMs, formatDuration, leadTimeMs } from './leadTime'

const HOUR = 3_600_000
const DAY = 24 * HOUR

describe('leadTime', () => {
  it('is null until the task is done', () => {
    expect(leadTimeMs({ createdAt: 0, doneAt: null })).toBeNull()
    expect(leadTimeMs({ createdAt: 0, doneAt: 3 * DAY })).toBe(3 * DAY)
  })

  it('formats under an hour, in hours, then in whole days', () => {
    expect(formatDuration(HOUR - 1)).toBe('1時間未満')
    expect(formatDuration(HOUR)).toBe('1時間')
    expect(formatDuration(DAY - 1)).toBe('23時間')
    expect(formatDuration(DAY)).toBe('1日')
    expect(formatDuration(2.9 * DAY)).toBe('2日')
  })

  it('averages only tasks with a recorded completion', () => {
    expect(averageLeadTimeMs([{ createdAt: 0, doneAt: null }])).toBeNull()
    expect(
      averageLeadTimeMs([
        { createdAt: 0, doneAt: 2 * DAY },
        { createdAt: 0, doneAt: 4 * DAY },
        { createdAt: 0, doneAt: null },
      ]),
    ).toBe(3 * DAY)
  })
})
