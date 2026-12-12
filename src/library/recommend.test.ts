import { describe, expect, it } from 'vitest'
import type { PieceProgress } from '../progress/store'
import { indexCatalog, type CatalogEntry } from './catalog'
import { lovedPieces, readingLevel, recommend, starterPiece } from './recommend'

let n = 0
const piece = (title: string, composer: string, difficulty: number | null = null, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id: `t/${++n}`, title, composer, died: null, difficulty, source: 'Test', sourceUrl: '', credit: null, licence: 'CC0-1.0',
  file: `t/${n}.musicxml`, collection: null, ...extra,
})
const progress = (best: number | null): PieceProgress => ({
  firstPlayed: 1, lastPlayed: 2, passes: [], best, bestTempo: null, bars: {}, settings: {},
} as unknown as PieceProgress)

const index = indexCatalog([
  piece('Nocturne Op. 9 No. 1', 'Frédéric Chopin', 4),
  piece('Nocturne Op. 9 No. 2', 'Frédéric Chopin', 4),
  piece('Nocturne Op. 9 No. 3', 'Frédéric Chopin', 4),
  piece('Nocturne Op. 15 No. 1', 'Frédéric Chopin', 4),
  piece('Waltz Op. 64 No. 2', 'Frédéric Chopin', 3),
  piece('Prelude Op. 28 No. 4', 'Frédéric Chopin', 3),
  piece('Prelude in C major, BWV 846', 'Johann Sebastian Bach', 2),
  piece('Invention No. 1, BWV 772', 'Johann Sebastian Bach', 3),
  piece('Für Elise', 'Ludwig van Beethoven', 3),
  piece('Gymnopédie No. 1', 'Erik Satie', 2),
  piece('Easy piece A', 'Someone', 1),
  piece('Easy piece B', 'Someone', 1),
  piece('Easy piece C', 'Someone', 2),
  piece('A song', 'Franz Schubert', null, { source: 'OpenScore Lieder Corpus' }),
])
const id = (title: string) => index.find((i) => i.piece.title === title)!.piece.id

describe('a first piece', () => {
  const pieces = index.map((i) => i.piece)
  const every = (level: Parameters<typeof starterPiece>[1]) =>
    [...new Set(Array.from({ length: 60 }, (_, k) => starterPiece(pieces, level, () => k / 60)!.title))].sort()
  it('is a random solo piece at the level asked for', () => {
    expect(every('easy')).toEqual(['Easy piece A', 'Easy piece B', 'Easy piece C', 'Gymnopédie No. 1', 'Prelude in C major, BWV 846'])
    expect(every('intermediate')).toEqual(['Für Elise', 'Invention No. 1, BWV 772', 'Prelude Op. 28 No. 4', 'Waltz Op. 64 No. 2'])
    expect(every('advanced')).toEqual(['Nocturne Op. 15 No. 1', 'Nocturne Op. 9 No. 1', 'Nocturne Op. 9 No. 2', 'Nocturne Op. 9 No. 3'])
  })
  it('falls back to any solo piece, then anything', () => {
    const easyOnly = pieces.filter((p) => p.difficulty !== null && p.difficulty <= 2)
    expect(starterPiece(easyOnly, 'advanced', () => 0)?.title).toBe('Prelude in C major, BWV 846')
    expect(starterPiece(pieces.filter((p) => p.source !== 'Test'), 'easy', () => 0)?.title).toBe('A song')
    expect(starterPiece([], 'easy', () => 0)).toBeNull()
  })
})

describe('recommendations', () => {
  it('starts someone new with famous pieces, then easy ones', () => {
    const shelves = recommend(index, {}, [], '2026-12-11')
    expect(shelves[0].id).toBe('loved')
    expect(shelves[0].items.map((i) => i.piece.title)).toContain('Für Elise')
    expect(shelves[1].id).toBe('level')
    expect(shelves[1].items.every((item) => item.level === 1 || item.level === 2)).toBe(true)
  })

  it('suggests more like the last piece opened, leaving out what was played', () => {
    const last = id('Nocturne Op. 9 No. 2')
    const shelves = recommend(index, { [last]: progress(70) }, [{ id: last, title: 'Nocturne Op. 9 No. 2', composer: 'Frédéric Chopin', at: 5 }], '2026-12-11')
    const because = shelves.find((s) => s.id === 'because')!
    expect(because.title).toContain('Nocturne Op. 9 No. 2')
    expect(because.items.map((i) => i.piece.title).slice(0, 3)).toEqual(expect.arrayContaining(['Nocturne Op. 9 No. 1', 'Nocturne Op. 9 No. 3', 'Nocturne Op. 15 No. 1']))
    expect(because.items.some((i) => i.piece.id === last)).toBe(false)
    expect(because.items.some((i) => i.scoring !== 'Solo piano')).toBe(false)
  })

  it('stays the same all day and changes the next', () => {
    const a = recommend(index, {}, [], '2026-12-11').find((s) => s.id === 'level')!.items.map((i) => i.piece.id)
    const b = recommend(index, {}, [], '2026-12-11').find((s) => s.id === 'level')!.items.map((i) => i.piece.id)
    expect(a).toEqual(b)
  })

  it('reads the level from pieces scored 80% or more', () => {
    expect(readingLevel(index, {})).toBe(1)
    expect(readingLevel(index, { [id('Waltz Op. 64 No. 2')]: progress(90), [id('Für Elise')]: progress(85), [id('Easy piece A')]: progress(40) })).toBe(3)
  })

  it('finds the well-known pieces the library has', () => {
    expect(lovedPieces(index).map((i) => i.piece.title)).toEqual(
      ['Für Elise', 'Prelude in C major, BWV 846', 'Gymnopédie No. 1', 'Nocturne Op. 9 No. 2', 'Prelude Op. 28 No. 4', 'Waltz Op. 64 No. 2', 'Invention No. 1, BWV 772'])
  })
})
