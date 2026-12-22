import { describe, expect, it } from 'vitest'
import { dropBeforeId } from './dnd'

describe('dropBeforeId', () => {
  const cards = [
    { id: 'a', top: 0, height: 40 },
    { id: 'b', top: 50, height: 40 },
  ]

  it('picks the card whose upper half is below the pointer', () => {
    expect(dropBeforeId(cards, 10)).toBe('a')
    expect(dropBeforeId(cards, 30)).toBe('b')
    expect(dropBeforeId(cards, 60)).toBe('b')
  })

  it('returns null below the last card or in an empty column', () => {
    expect(dropBeforeId(cards, 80)).toBeNull()
    expect(dropBeforeId([], 10)).toBeNull()
  })
})
