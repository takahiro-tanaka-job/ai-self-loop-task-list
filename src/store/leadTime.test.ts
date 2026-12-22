import { describe, expect, it } from 'vitest'
import { averageTime, cycleTimeMs, formatDuration, isRecentlyDone, leadTimeMs } from './leadTime'

const HOUR = 3_600_000
const DAY = 24 * HOUR

describe('leadTime', () => {
  it('is null until the task is done', () => {
    expect(leadTimeMs({ createdAt: 0, doneAt: null })).toBeNull()
    expect(leadTimeMs({ createdAt: 0, doneAt: 3 * DAY })).toBe(3 * DAY)
  })

  it('measures cycle time only when both the start and the end are known', () => {
    expect(cycleTimeMs({ startedAt: DAY, doneAt: 3 * DAY })).toBe(2 * DAY)
    expect(cycleTimeMs({ startedAt: null, doneAt: 3 * DAY })).toBeNull()
    expect(cycleTimeMs({ startedAt: DAY, doneAt: null })).toBeNull()
    expect(averageTime([{ startedAt: null, doneAt: DAY }], cycleTimeMs)).toBeNull()
    expect(
      averageTime(
        [
          { startedAt: DAY, doneAt: 3 * DAY },
          { startedAt: 0, doneAt: 4 * DAY },
          { startedAt: null, doneAt: 9 * DAY },
        ],
        cycleTimeMs,
      ),
    ).toEqual({ ms: 3 * DAY, count: 2 })
  })

  it('formats under an hour, in hours, then in whole days', () => {
    expect(formatDuration(HOUR - 1)).toBe('1時間未満')
    expect(formatDuration(HOUR)).toBe('1時間')
    expect(formatDuration(DAY - 1)).toBe('23時間')
    expect(formatDuration(DAY)).toBe('1日')
    expect(formatDuration(2.9 * DAY)).toBe('2日')
  })

  it('averages only tasks with a recorded completion', () => {
    expect(averageTime([{ createdAt: 0, doneAt: null }], leadTimeMs)).toBeNull()
    expect(
      averageTime(
        [
          { createdAt: 0, doneAt: 2 * DAY },
          { createdAt: 0, doneAt: 4 * DAY },
          { createdAt: 0, doneAt: null },
        ],
        leadTimeMs,
      ),
    ).toEqual({ ms: 3 * DAY, count: 2 })
  })

  it('counts a task as recent until more than 30 days have passed since it was done', () => {
    expect(isRecentlyDone({ doneAt: null }, 40 * DAY)).toBe(false)
    expect(isRecentlyDone({ doneAt: 10 * DAY }, 40 * DAY)).toBe(true)
    expect(isRecentlyDone({ doneAt: 10 * DAY - 1 }, 40 * DAY)).toBe(false)
  })
})
