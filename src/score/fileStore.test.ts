import { describe, expect, it } from 'vitest'
import { overflow, type KeptFile } from './fileStore'

const file = (id: string, opened: number | null, size: number, kept = false, added = 0): KeptFile =>
  ({ id, name: `${id}.mid`, size, opened, added, from: null, path: `${id}.mid`, kept, also: [] })

describe('overflow', () => {
  it('keeps everything within the budget', () => {
    expect(overflow([file('a', 1, 400), file('b', 2, 400)], 1000)).toEqual([])
  })

  it('lets go of files only opened, the one opened longest ago first, until the rest fit', () => {
    const files = [file('old', 1, 400), file('mid', 5, 400), file('new', 9, 400), file('older', 0.5, 100)]
    expect(overflow(files, 700)).toEqual(['older', 'old', 'mid'])
    expect(overflow(files, 900)).toEqual(['older', 'old'])
  })

  it('never lets go of files added on purpose, or of the one opened last', () => {
    const files = [file('added', null, 800, true, 1), file('opened', 2, 400), file('last', 3, 400)]
    expect(overflow(files, 500)).toEqual(['opened'])
  })
})
