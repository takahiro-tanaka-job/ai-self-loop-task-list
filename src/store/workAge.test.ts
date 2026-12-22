import { describe, expect, it } from 'vitest'
import { STALLED_AFTER_MS, isStalled, workAgeMs } from './leadTime'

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

it('isStalled is true from 3 days on', () => {
  expect(STALLED_AFTER_MS).toBe(3 * 86_400_000)
  expect(isStalled(STALLED_AFTER_MS - 1)).toBe(false)
  expect(isStalled(STALLED_AFTER_MS)).toBe(true)
  expect(isStalled(null)).toBe(false)
})
