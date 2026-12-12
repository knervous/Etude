import { median, type PieceProgress } from '../progress/store'
import type { RecentPiece } from '../recent'
import { SOLO, scoringOf, type CatalogEntry, type Indexed } from './catalog'

/** A row of suggested pieces on the library's front page. */
export interface Shelf {
  id: string
  title: string
  note?: string
  items: Indexed[]
}

export type StartLevel = 'easy' | 'intermediate' | 'advanced'

/** Which pieces each starting level takes: levels 1-2, 3, and 4-5. Unrated concert pieces (Chopin's) count as advanced. */
const AT_LEVEL: Record<StartLevel, (p: CatalogEntry) => boolean> = {
  easy: (p) => p.difficulty !== null && p.difficulty <= 2,
  intermediate: (p) => p.difficulty === 3,
  advanced: (p) => (p.difficulty === null ? !p.id.startsWith('eltania/') : p.difficulty >= 4),
}

/**
 * A random solo piece at a level, for someone with no history yet: any solo piece when the level has none,
 * then anything at all.
 */
export function starterPiece<T extends CatalogEntry>(pieces: readonly T[], level: StartLevel = 'easy', random: () => number = Math.random): T | null {
  const solo = pieces.filter((p) => !p.id.startsWith('technique/') && scoringOf(p) === SOLO)
  const fits = solo.filter(AT_LEVEL[level])
  const pool = fits.length ? fits : solo.length ? solo : pieces
  return pool.length ? pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))] : null
}

/** A stable per-day shuffle: the same suggestions all day, new ones tomorrow. */
export function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

/**
 * Well-known pieces, as a composer's surname and words of the title (normalized). The first piece matching
 * each is shown to someone new; any the library lacks are skipped.
 */
const LOVED: Array<[string, RegExp]> = [
  ['Beethoven', /\bfur elise\b/],
  ['Bach', /\bprelude (no 1 )?in c( major)?\b|\bbwv 846\b/],
  ['Satie', /\bgymnopedie (no )?1\b/],
  ['Chopin', /\bop 9 no 2\b/],
  ['Chopin', /\bop 28 no 4\b/],
  ['Chopin', /\braindrop\b|\bop 28 no 15\b/],
  ['Chopin', /\bop 64 no 2\b/],
  ['Debussy', /\bclair de lune\b/],
  ['Debussy', /\barabesque (no )?1\b/],
  ['Mozart', /\bk 545\b|\bsonata facile\b/],
  ['Mozart', /\balla turca\b|\bk 331\b/],
  ['Beethoven', /\bmoonlight\b|\bop 27 no 2\b/],
  ['Schumann', /\btraumerei\b/],
  ['Joplin', /\bmaple leaf rag\b/],
  ['Joplin', /\bthe entertainer\b/],
  ['Bach', /\binvention no 1\b|\bbwv 772\b/],
  ['Petzold', /\bminuet in g( major)?\b/],
  ['Clementi', /\bop 36 no 1\b/],
  ['Tchaikovsky', /\balbum for the young\b|\bop 39\b/],
  ['Burgmuller', /\barabesque\b/],
  ['Liszt', /\bliebestraum\b/],
  ['Mendelssohn', /\bsongs? without words\b|\blieder? ohne worte\b/],
  ['Schubert', /\bimpromptu\b|\bmoment musical\b/],
  ['Grieg', /\barietta\b|\blyric pieces?\b/],
]

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')

export function lovedPieces(index: readonly Indexed[]): Indexed[] {
  const out: Indexed[] = []
  for (const [surname, title] of LOVED) {
    const hit = index.find((item) =>
      item.scoring === SOLO && fold(item.surname) === fold(surname) && title.test(`${item.fields.title} ${item.fields.collection}`) && !out.includes(item))
    if (hit) out.push(hit)
  }
  return out
}

/** The player's reading level: the median difficulty of pieces scored 80% or more, 1 to start. */
export function readingLevel(index: readonly Indexed[], progress: Record<string, PieceProgress>): number {
  const mastered = index.filter((item) => item.level && (progress[item.piece.id]?.best ?? 0) >= 80).map((item) => item.level!)
  return mastered.length ? Math.round(median(mastered)!) : 1
}

/** Shelves of suggestions from what the player has opened and played, best first. */
export function recommend(
  index: readonly Indexed[],
  progress: Record<string, PieceProgress>,
  recent: readonly RecentPiece[],
  today: string,
): Shelf[] {
  const byId = new Map(index.map((item) => [item.piece.id, item]))
  const played = new Set([...Object.keys(progress), ...recent.map((r) => r.id)])
  const fresh = index.filter((item) => !played.has(item.piece.id))
  const shuffle = (item: Indexed) => hash(today + item.piece.id)
  const shelves: Shelf[] = []

  // More like the last library piece opened.
  const anchor = recent.map((r) => byId.get(r.id)).find((item): item is Indexed => !!item)
  if (anchor) {
    const near = fresh
      .map((item) => {
        let s = 0
        if (item.composer === anchor.composer) s += 3
        if (anchor.piece.collection && item.piece.collection === anchor.piece.collection) s += 1.5
        if (item.form && item.form === anchor.form) s += 2
        if (item.era && item.era === anchor.era) s += 1
        s += item.scoring === anchor.scoring ? 2 : -2
        if (item.level && anchor.level) s -= Math.abs(item.level - anchor.level) * 0.75
        return [item, s] as const
      })
      .filter(([, s]) => s >= 4)
      .sort((a, b) => b[1] - a[1] || shuffle(a[0]) - shuffle(b[0]))
      .slice(0, 8)
      .map(([item]) => item)
    if (near.length >= 3) shelves.push({ id: 'because', title: `More like ${anchor.piece.title}`, items: near })
  }

  // More by the composer opened most often, unless the shelf above is already theirs.
  const tally = new Map<string, number>()
  for (const id of played) {
    const item = byId.get(id)
    if (item && item.era !== 'Traditional') tally.set(item.composer, (tally.get(item.composer) ?? 0) + 1)
  }
  const favourite = [...tally].sort((a, b) => b[1] - a[1]).find(([name, n]) => n >= 2 && name !== anchor?.composer)?.[0]
  if (favourite) {
    const theirs = fresh
      .filter((item) => item.composer === favourite)
      .sort((a, b) => Number(b.scoring === SOLO) - Number(a.scoring === SOLO) || (a.level ?? 9) - (b.level ?? 9) || shuffle(a) - shuffle(b))
      .slice(0, 8)
    if (theirs.length >= 3) shelves.push({ id: 'composer', title: `More by ${favourite}`, items: theirs })
  }

  // Unplayed solo pieces at the player's level and one above.
  const level = readingLevel(index, progress)
  const rated = fresh.filter((item) => item.scoring === SOLO && item.level !== null)
  let pool = rated.filter((item) => item.level! >= level && item.level! <= level + 1)
  if (pool.length < 3) pool = rated
  const atLevel = [...pool].sort((a, b) => shuffle(a) - shuffle(b)).slice(0, 8)
  if (atLevel.length >= 3) {
    shelves.push(played.size
      ? { id: 'level', title: 'For your next practice', note: `New to you`, items: atLevel }
      : { id: 'level', title: 'First pieces', note: 'New to you', items: atLevel })
  }

  const loved = lovedPieces(index).filter((item) => !played.has(item.piece.id)).slice(0, 12)
  if (loved.length >= 3) {
    const shelf = { id: 'loved', title: 'Familiar repertoire', items: loved }
    // Someone new sees the famous pieces first.
    if (played.size) shelves.push(shelf)
    else shelves.unshift(shelf)
  }
  return shelves
}
