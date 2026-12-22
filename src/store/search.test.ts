import { describe, expect, it } from 'vitest'
import { matchesQuery } from './search'

const task = { title: 'API の設計', description: 'ログイン画面\n期限は金曜' }

describe('matchesQuery', () => {
  it.each(['', '  ', 'API', '設計', 'ログイン', '金曜'])('matches "%s" in title or description', (q) =>
    expect(matchesQuery(task, q)).toBe(true),
  )

  it('ignores case and full-width/half-width differences', () => {
    expect(matchesQuery(task, 'api')).toBe(true)
    expect(matchesQuery(task, 'ＡＰＩ')).toBe(true)
    expect(matchesQuery(task, 'ﾛｸﾞｲﾝ')).toBe(true)
  })

  it('needs every word, separated by half-width or full-width spaces', () => {
    expect(matchesQuery(task, '金曜 api')).toBe(true)
    expect(matchesQuery(task, '金曜　api ')).toBe(true)
    expect(matchesQuery(task, '金曜 テスト')).toBe(false)
  })
})
