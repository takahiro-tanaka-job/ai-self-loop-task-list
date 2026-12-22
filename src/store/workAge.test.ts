import { describe, expect, it } from 'vitest'
import { isStalled, workAgeMs } from './leadTime'

describe('workAgeMs', () => {
  it('counts from the start of work while the task is in Doing', () => {
    expect(workAgeMs({ status: 'doing', startedAt: 1000 }, 5000)).toBe(4000)
  })

  it('is null outside Doing and when the start is unknown', () => {
    expect(workAgeMs({ status: 'todo', startedAt: null }, 5000)).toBeNull()
    expect(workAgeMs({ status: 'done', startedAt: 1000 }, 5000)).toBeNull()
    expect(workAgeMs({ status: 'doing', startedAt: null }, 5000)).toBeNull()
  })

  it('is never negative', () => {
    expect(workAgeMs({ status: 'doing', startedAt: 5000 }, 1000)).toBe(0)
  })
})

it('isStalled is true from the given number of days on', () => {
  const DAY = 86_400_000
  expect(isStalled(3 * DAY - 1, 3)).toBe(false)
  expect(isStalled(3 * DAY, 3)).toBe(true)
  expect(isStalled(3 * DAY, 4)).toBe(false)
  expect(isStalled(null, 3)).toBe(false)
  expect(isStalled(100 * DAY, null)).toBe(false)
})
