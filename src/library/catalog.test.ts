import { describe, expect, it } from 'vitest'
import {
  NO_FILTERS, SOLO, VOICE, composerLabel, distance, eraOf, formOf, indexCatalog, normalize, search, surnameOf,
  type CatalogEntry,
} from './catalog'

let n = 0
const piece = (title: string, composer: string, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id: `test/${++n}`, title, composer, died: null, difficulty: null, source: 'Test scores', sourceUrl: '', credit: null,
  licence: 'CC0-1.0', file: `test/${n}.musicxml`, collection: null, ...extra,
})

const pieces = [
  piece('Nocturne in E-flat major, Op. 9 No. 2', 'Frédéric Chopin', { difficulty: 4 }),
  piece('Prelude in E minor (Op. 28 No. 4)', 'Frédéric Chopin', { difficulty: 3 }),
  piece('Prelude in D-flat major, Op. 28 No. 15', 'Frédéric Chopin', { tags: ['Raindrop'] }),
  piece('Waltz in B minor (Op. 69 No. 2)', 'Frédéric Chopin', { difficulty: 3 }),
  piece('Prelude in C major, BWV 846', 'Johann Sebastian Bach', { difficulty: 2 }),
  piece('Für Elise (complete)', 'Ludwig van Beethoven', { difficulty: 3 }),
  piece('Gymnopédie No. 1', 'Erik Satie', { difficulty: 2 }),
  piece('Auld Lang Syne (verse)', 'Traditional (Scottish)', { difficulty: 1 }),
  piece('Im Frühling, D.882', 'Franz Schubert', { source: 'OpenScore Lieder Corpus' }),
  piece('Prelude No. 14', 'Some Composer', { difficulty: 1 }),
]
const index = indexCatalog(pieces)
const titles = (q: string, filters = NO_FILTERS, sort: Parameters<typeof search>[3] = 'relevance') =>
  search(index, q, filters, sort).items.map((i) => i.piece.title)

describe('reading the catalogue', () => {
  it('normalizes catalogue numbers, accents and punctuation the same way', () => {
    expect(normalize('Op.28 No.4')).toBe('op 28 no 4')
    expect(normalize('op28')).toBe('op 28')
    expect(normalize('BWV846')).toBe('bwv 846')
    expect(normalize('Für Élise!')).toBe('fur elise')
  })

  it('works out the era from the composer', () => {
    expect(eraOf('Johann Sebastian Bach')).toBe('Baroque')
    expect(eraOf('Wolfgang Amadeus Mozart')).toBe('Classical')
    expect(eraOf('Frédéric Chopin')).toBe('Romantic')
    expect(eraOf('Claude Debussy')).toBe('20th century')
    expect(eraOf('Traditional (Scottish)')).toBe('Traditional')
    expect(eraOf('Someone Unknown', null, 1900)).toBe('Romantic')
    expect(eraOf('Someone Unknown')).toBeNull()
  })

  it('names and sorts composers the way people look for them', () => {
    expect(composerLabel('Traditional (Scottish)')).toBe('Traditional')
    expect(composerLabel('Paul Johnson / knervous')).toBe('Paul Johnson')
    expect(surnameOf('Ludwig van Beethoven')).toBe('Beethoven')
    expect(surnameOf('Luise Adolpha Le Beau')).toBe('Le Beau')
  })

  it('reads the form from the title, the source or the composer', () => {
    const [nocturne, prelude, , waltz, , elise, gym, auld, song] = index
    expect([nocturne.form, prelude.form, waltz.form]).toEqual(['Nocturne', 'Prelude', 'Waltz'])
    expect(elise.form).toBeNull()
    expect(gym.form).toBeNull()
    expect(auld.form).toBe('Folk and traditional')
    expect(song.form).toBe('Song')
    expect(song.scoring).toBe(VOICE)
    expect(nocturne.scoring).toBe(SOLO)
    expect(formOf(piece('Anything', 'X', { form: 'Ballade' }), SOLO)).toBe('Ballade')
  })
})

describe('searching', () => {
  it('finds pieces by composer and form together', () => {
    expect(titles('chopin prelude')).toEqual(['Prelude in D-flat major, Op. 28 No. 15', 'Prelude in E minor (Op. 28 No. 4)'])
  })

  it('matches catalogue numbers however they are typed, and whole numbers only', () => {
    expect(titles('op28 no4')).toEqual(['Prelude in E minor (Op. 28 No. 4)'])
    expect(titles('Op. 28, No. 4')).toEqual(['Prelude in E minor (Op. 28 No. 4)'])
    expect(titles('bwv 846')).toEqual(['Prelude in C major, BWV 846'])
    expect(titles('prelude 4')).toEqual(['Prelude in E minor (Op. 28 No. 4)'])
  })

  it('searches nicknames and ignores accents', () => {
    expect(titles('raindrop')).toEqual(['Prelude in D-flat major, Op. 28 No. 15'])
    expect(titles('fur elise')).toEqual(['Für Elise (complete)'])
    expect(titles('gymnopedie')).toEqual(['Gymnopédie No. 1'])
  })

  it('ranks a match in the title above a match elsewhere', () => {
    const items = titles('prelude')
    expect(items).toHaveLength(4)
    expect(titles('e minor prelude')[0]).toBe('Prelude in E minor (Op. 28 No. 4)')
  })

  it('suggests a spelling when nothing matches', () => {
    const r = search(index, 'chopan nocturne', NO_FILTERS, 'relevance')
    expect(r.items).toHaveLength(0)
    expect(r.suggestion).toBe('chopin nocturne')
    expect(search(index, 'zzzzzz', NO_FILTERS, 'relevance').suggestion).toBeNull()
    expect(distance('chopan', 'chopin')).toBe(1)
  })
})

describe('filters and sorting', () => {
  it('filters across facets with AND and within one with OR', () => {
    const chopin = { ...NO_FILTERS, composer: ['Frédéric Chopin'] }
    expect(titles('', chopin)).toHaveLength(4)
    expect(titles('', { ...chopin, form: ['Prelude', 'Waltz'] })).toHaveLength(3)
    expect(titles('', { ...NO_FILTERS, era: ['Baroque'] })).toEqual(['Prelude in C major, BWV 846'])
    expect(titles('', { ...NO_FILTERS, scoring: [VOICE] })).toEqual(['Im Frühling, D.882'])
    expect(titles('', { ...NO_FILTERS, level: [0] })).toEqual(['Prelude in D-flat major, Op. 28 No. 15', 'Im Frühling, D.882'])
  })

  it('counts each filter value as if only the other filters applied', () => {
    const r = search(index, '', { ...NO_FILTERS, composer: ['Frédéric Chopin'] }, 'composer')
    expect(r.counts.composer.get('Frédéric Chopin')).toBe(4)
    expect(r.counts.composer.get('Erik Satie')).toBe(1)
    expect(r.counts.form.get('Prelude')).toBe(2)
    expect(r.counts.form.get('Dance')).toBeUndefined()
  })

  it('sorts by surname, level and period', () => {
    expect(titles('', NO_FILTERS, 'composer').slice(0, 2)).toEqual(['Prelude in C major, BWV 846', 'Für Elise (complete)'])
    const byLevel = search(index, '', NO_FILTERS, 'level').items.map((i) => i.level)
    expect(byLevel.slice(0, 2)).toEqual([1, 1])
    expect(byLevel.at(-1)).toBeNull()
    const byPeriod = search(index, '', NO_FILTERS, 'period').items.map((i) => i.era)
    expect(byPeriod[0]).toBe('Baroque')
  })
})
