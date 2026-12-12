import { describe, expect, it } from 'vitest'
import { HISTORY_MAX, SEARCH_KEY, mergeHistory, readSearch, withSearch, writeSearch } from './searchStore'

const memoryStorage = (initial: Record<string, string> = {}) => {
  const data = { ...initial }
  return { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v }, data }
}

describe('remembered searches', () => {
  it('keeps the newest search first, once, ignoring case and spacing', () => {
    let h = withSearch([], 'chopin')
    h = withSearch(h, 'bach  invention')
    h = withSearch(h, 'Chopin')
    expect(h).toEqual(['Chopin', 'bach invention'])
    expect(withSearch(h, '   ')).toEqual(h)
    for (let i = 0; i < 30; i++) h = withSearch(h, `q${i}`)
    expect(h).toHaveLength(HISTORY_MAX)
  })

  it('saves and reads back history, filters and sort', () => {
    const storage = memoryStorage()
    writeSearch({ history: ['satie'], filters: { composer: ['Erik Satie'], era: [], form: [], scoring: [], level: [2], source: [] }, sort: 'level' }, storage)
    const read = readSearch(storage)
    expect(read.history).toEqual(['satie'])
    expect(read.filters.composer).toEqual(['Erik Satie'])
    expect(read.filters.level).toEqual([2])
    expect(read.sort).toBe('level')
  })

  it('leaves out anything malformed', () => {
    const storage = memoryStorage({ [SEARCH_KEY]: JSON.stringify({ history: ['ok', 3, ''], filters: { level: [9, 'x', 1], composer: [1, 'Bach'] }, sort: 'nope' }) })
    const read = readSearch(storage)
    expect(read.history).toEqual(['ok'])
    expect(read.filters.level).toEqual([1])
    expect(read.filters.composer).toEqual(['Bach'])
    expect(read.sort).toBe('relevance')
    expect(readSearch(memoryStorage({ [SEARCH_KEY]: '{not json' })).history).toEqual([])
  })

  it('merges two computers’ histories, this one first', () => {
    expect(mergeHistory(['a', 'b'], ['B', 'c'])).toEqual(['a', 'b', 'c'])
  })
})
