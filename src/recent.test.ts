import { describe, expect, it } from 'vitest'
import { RECENT_MAX, readRecent, timeAgo, withRecent } from './recent'

const piece = (id: string, at = 0) => ({ id, title: id, composer: '', at })

describe('recent pieces', () => {
  it('puts the newest first, once, and keeps the list short', () => {
    let list = [piece('a', 1), piece('b', 2)]
    list = withRecent(list, piece('b', 3))
    expect(list.map((p) => [p.id, p.at])).toEqual([['b', 3], ['a', 1]])
    for (let i = 0; i < 30; i++) list = withRecent(list, piece('p' + i, i))
    expect(list).toHaveLength(RECENT_MAX)
    expect(list[0].id).toBe('p29')
  })

  it('reads the history from the saved preferences and skips anything malformed', () => {
    const storage = (value: unknown) => ({ getItem: () => JSON.stringify(value) })
    expect(readRecent(storage({ recent: [piece('a', 5), { id: 3 }, null, { id: 'b', title: 'B', at: 'x' }] }))).toEqual([piece('a', 5)])
    expect(readRecent(storage({ recent: [{ id: 'c', title: 'C', at: 1 }] }))).toEqual([{ id: 'c', title: 'C', at: 1, composer: '' }])
    expect(readRecent(storage({}))).toEqual([])
    expect(readRecent({ getItem: () => 'not json' })).toEqual([])
    expect(readRecent({ getItem: () => null })).toEqual([])
  })

  it('says how long ago in words', () => {
    const now = Date.UTC(2026, 11, 10, 12)
    expect(timeAgo(now - 20_000, now)).toBe('just now')
    expect(timeAgo(now - 5 * 60_000, now)).toBe('5 minutes ago')
    expect(timeAgo(now - 60 * 60_000, now)).toBe('an hour ago')
    expect(timeAgo(now - 26 * 3600_000, now)).toBe('yesterday')
    expect(timeAgo(now - 3 * 86400_000, now)).toBe('3 days ago')
    expect(timeAgo(now - 30 * 86400_000, now)).toMatch(/\w/)
  })
})
