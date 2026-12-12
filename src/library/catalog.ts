import type { PieceEntry } from '../session'

/**
 * The score library's search: what each piece is (era, form, scoring), ranked matching across its fields,
 * filters with counts, and sorting. Pure functions over the catalogue, so the page and tests share them.
 */

/** A catalogue entry with the optional details richer sources provide. */
export interface CatalogEntry extends PieceEntry {
  /** The composer's year of birth, when the source gives it. */
  born?: number | null
  /** The kind of piece, e.g. "Nocturne", when the source gives it; otherwise worked out from the title. */
  form?: string | null
  /** Who plays it, e.g. "Solo piano"; otherwise worked out from the source. */
  scoring?: string | null
  /** Extra words to search on, e.g. "Raindrop" or a set's other names. */
  tags?: string[]
}

export const ERAS = ['Renaissance', 'Baroque', 'Classical', 'Romantic', '20th century', 'Traditional'] as const
export type Era = (typeof ERAS)[number]

export const SOLO = 'Solo piano'
export const VOICE = 'Voice and piano'

/** Lowercase, without accents, for matching. */
export const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')

/**
 * Folded and split into plain words: punctuation becomes a space and catalogue numbers are separated from
 * their letters, so "Op.28", "op 28" and "op28" all read as "op 28".
 */
export function normalize(s: string): string {
  return fold(s)
    .replace(/[’'`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/(\p{L})(\p{N})/gu, '$1 $2')
    .replace(/(\p{N})(\p{L})/gu, '$1 $2')
    .trim()
}

/** Years of birth, keyed by the folded name as the catalogue writes it. */
const BORN: Record<string, number> = {
  'william byrd': 1543, 'john dowland': 1563, 'orlando gibbons': 1583, 'girolamo frescobaldi': 1583, 'jan pieterszoon sweelinck': 1562,
  'johann pachelbel': 1653, 'henry purcell': 1659, 'francois couperin': 1668, 'christian petzold': 1677, 'antonio vivaldi': 1678,
  'georg philipp telemann': 1681, 'jean-philippe rameau': 1683, 'johann sebastian bach': 1685, 'george frideric handel': 1685,
  'domenico scarlatti': 1685, 'thomas arne': 1710, 'wilhelm friedemann bach': 1710, 'carl philipp emanuel bach': 1714,
  'joseph haydn': 1732, 'johann christian bach': 1735, 'william shield': 1748, 'corona schroter': 1751, 'muzio clementi': 1752,
  'wolfgang amadeus mozart': 1756, 'maria theresia von paradis': 1759, 'jan ladislav dussek': 1760, 'ludwig van beethoven': 1770,
  'johann nepomuk hummel': 1778, 'louise reichardt': 1779, 'anton diabelli': 1781, 'john field': 1782, 'friedrich kuhlau': 1786,
  'carl maria von weber': 1786, 'franz xaver gruber': 1787, 'carl czerny': 1791, 'gioachino rossini': 1792, 'lowell mason': 1792,
  'emilie zumsteeg': 1796, 'franz schubert': 1797, 'hector berlioz': 1803, 'louise farrenc': 1804, 'fanny hensel': 1805,
  'johann friedrich burgmuller': 1806, 'felix mendelssohn': 1809, 'frederic chopin': 1810, 'robert schumann': 1810,
  'johanna kinkel': 1810, 'franz liszt': 1811, 'emilie mayer': 1812, 'richard wagner': 1813, 'giuseppe verdi': 1813,
  'stephen heller': 1813, 'charles-valentin alkan': 1813, 'josephine lang': 1815, 'robert franz': 1815, 'niels gade': 1817,
  'charles gounod': 1818, 'clara schumann': 1819, 'cornelius gurlitt': 1820, 'pauline viardot': 1821, 'cesar franck': 1822,
  'joachim raff': 1822, 'james lord pierpont': 1822, 'peter cornelius': 1824, 'bedrich smetana': 1824, 'johann strauss ii': 1825,
  'clemence de grandval': 1828, 'louis moreau gottschalk': 1829, 'johannes brahms': 1833, 'alexander borodin': 1833,
  'camille saint-saens': 1835, 'leo delibes': 1836, 'georges bizet': 1838, 'modest mussorgsky': 1839, 'laura netzel': 1839,
  'pyotr ilyich tchaikovsky': 1840, 'antonin dvorak': 1841, 'emmanuel chabrier': 1841, 'jules massenet': 1842, 'arthur sullivan': 1842,
  'edvard grieg': 1843, 'nikolai rimsky-korsakov': 1844, 'gabriel faure': 1845, 'marie jaell': 1846, 'francesco paolo tosti': 1846,
  'augusta mary anne holmes': 1847, 'chiquinha gonzaga': 1847, 'alexander mackenzie': 1847, 'hubert parry': 1848, 'henri duparc': 1848,
  'luise adolpha le beau': 1850, 'helena munktell': 1852, 'charles villiers stanford': 1852, 'moritz moszkowski': 1854,
  'ernest chausson': 1855, 'anatoly lyadov': 1855, 'cecile chaminade': 1857, 'edward elgar': 1857, 'mathilde kralik': 1857,
  'mel bonis': 1858, 'ethel smyth': 1858, 'mildred j hill': 1859, 'hugo wolf': 1860, 'gustav mahler': 1860, 'isaac albeniz': 1860,
  'edward macdowell': 1860, 'ignacy jan paderewski': 1860, 'anton arensky': 1861, 'claude debussy': 1862, 'frederick delius': 1862,
  'liza lehmann': 1862, 'arthur somervell': 1863, 'richard strauss': 1864, 'alice tegner': 1864, 'jean sibelius': 1865,
  'carl nielsen': 1865, 'alexander glazunov': 1865, 'erik satie': 1866, 'ferruccio busoni': 1866, 'harry thacker burleigh': 1866,
  'amy beach': 1867, 'enrique granados': 1867, 'scott joplin': 1868, 'granville bantock': 1868, 'alexander von zemlinsky': 1871,
  'alexander scriabin': 1872, 'clara mathilda faisst': 1872, 'sergei rachmaninoff': 1873, 'max reger': 1873, 'arnold schoenberg': 1874,
  'charles ives': 1874, 'gustav holst': 1874, 'reynaldo hahn': 1874, 'maurice ravel': 1875, 'samuel coleridge-taylor': 1875,
  'manuel de falla': 1876, 'roger quilter': 1877, 'frank bridge': 1879, 'poldowski': 1879, 'stefano donaudy': 1879, 'bela bartok': 1881,
  'igor stravinsky': 1882, 'anton webern': 1883, 'alban berg': 1885, 'george butterworth': 1885, 'ivor gurney': 1890,
  'sergei prokofiev': 1891, 'lili boulanger': 1893, 'peter warlock': 1894, 'fernando obradors': 1897,
}

/** The era a composer belongs to, from their year of birth (or death, less exactly). */
export function eraOf(composer: string, born?: number | null, died?: number | null): Era | null {
  if (/^traditional\b|^anonymous\b|^anon\b/i.test(composer)) return 'Traditional'
  const year = born ?? BORN[fold(composer).replace(/\./g, '')] ?? (died ? died - 60 : null)
  if (year === null || year === undefined) return null
  if (year < 1600) return 'Renaissance'
  if (year < 1730) return 'Baroque'
  if (year < 1790) return 'Classical'
  if (year < 1861) return 'Romantic'
  return '20th century'
}

/** The composer as one name for filters: every "Traditional (Scottish)" is "Traditional". */
export function composerLabel(composer: string): string {
  if (/^traditional\b/i.test(composer)) return 'Traditional'
  return composer.split(' / ')[0].trim() || 'Unknown'
}

/** The name to sort and shelve a composer by: "Beethoven", "Le Beau", "Traditional". */
export function surnameOf(composer: string): string {
  const name = composerLabel(composer).replace(/\(.*\)/, '').trim()
  const words = name.split(/\s+/)
  if (words.length < 2) return name
  const last = words[words.length - 1]
  const before = words[words.length - 2]
  return /^(Le|La|De|Du|Van|Von|Di|Da)$/.test(before) ? `${before} ${last}` : last
}

/** The kind of piece, matched on its title and set. The first match wins, so the specific come first. */
const FORMS: Array<[string, RegExp]> = [
  ['Song without Words', /lieder? ohne worte|songs? without words/],
  ['Prelude', /\bpr(e|ae)lud(e|es|io|ium)\b/],
  ['Fugue', /\bfug(ue|a|e|hetta)\b/],
  ['Invention', /\binvention\b/],
  ['Nocturne', /\bnocturne|\bnotturno\b/],
  ['Waltz', /\bwaltz|\bvalse|\bwalzer/],
  ['Mazurka', /\bmazurka/],
  ['Polonaise', /\bpolonaise|\bpolacca\b/],
  ['Étude', /\b(etude|study|studie|exercise|exercice)s?\b|\betuden\b/],
  ['Ballade', /\bballade\b/],
  ['Impromptu', /\bimpromptu/],
  ['Scherzo', /\bscherzo/],
  ['Sonatina', /\bsonatin(a|e)\b/],
  ['Sonata', /\bsonat(a|e)\b/],
  ['Rondo', /\brondo\b/],
  ['Variations', /\bvariations?\b|\bvariationen\b/],
  ['Fantasia', /\bfantas(ia|ie|y)\b/],
  ['Bagatelle', /\bbagatelle/],
  ['Minuet', /\bminuet|\bmenuet|\bminuetto|\bmenuetto/],
  ['Rag', /\brag\b|\bragtime|\bcakewalk|\btwo-step\b/],
  ['March', /\bmarch\b|\bmarche\b|\bmarsch\b/],
  ['Lullaby', /\blullaby|\bberceuse|\bwiegenlied|\bcradle song/],
  ['Romance', /\bromance\b|\bromanze\b/],
  ['Canon', /\bcanon\b/],
  ['Arabesque', /\barabesque/],
  ['Album leaf', /album ?leaf|albumblatt|feuillet d album/],
  ['Dance', /\bdances?\b|\btanz|\becossaise|\blandler|\bgavotte|\bbourree|\bsarabande|\bgigue|\ballemande|\bcourante|\bmusette|\bpolka|\btarantell|\bgalop|\bpassepied|\btango|\bhabanera|\bsiciliana|\bhornpipe|\bjig\b|\breel\b/],
  ['Hymn and carol', /\bcarol\b|\bhymn|\bchorale?\b|\bnoel\b/],
]

/** The kind of piece: the source's own word, a match on the title, or what its source and composer say. */
export function formOf(piece: CatalogEntry, scoring: string): string | null {
  if (piece.form) return piece.form
  const text = normalize(`${piece.title} ${piece.collection ?? ''}`)
  for (const [form, re] of FORMS) if (re.test(text)) return form
  if (scoring === VOICE) return 'Song'
  if (/^traditional\b/i.test(piece.composer)) return 'Folk and traditional'
  return null
}

export function scoringOf(piece: CatalogEntry): string {
  if (piece.scoring) return piece.scoring
  return /lieder|song/i.test(piece.source) ? VOICE : SOLO
}

/** A piece with everything search needs worked out once. */
export interface Indexed {
  piece: CatalogEntry
  composer: string
  surname: string
  era: Era | null
  /** For sorting by period: the composer's year of birth, or an estimate. */
  year: number
  form: string | null
  scoring: string
  /** Normalized text of each field, for matching. */
  fields: { title: string; composer: string; collection: string; form: string; tags: string }
  level: number | null
}

export function indexCatalog(pieces: readonly CatalogEntry[]): Indexed[] {
  return pieces.map((piece) => {
    const scoring = scoringOf(piece)
    const form = formOf(piece, scoring)
    const composer = composerLabel(piece.composer)
    const era = eraOf(piece.composer, piece.born, piece.died)
    const born = piece.born ?? BORN[fold(piece.composer).replace(/\./g, '')] ?? (piece.died ? piece.died - 60 : null)
    return {
      piece,
      composer,
      surname: surnameOf(piece.composer),
      era,
      year: born ?? (era === 'Traditional' ? 9998 : 9999),
      form,
      scoring,
      fields: {
        title: normalize(piece.title),
        composer: normalize(piece.composer),
        collection: normalize(piece.collection ?? ''),
        form: normalize([form, era, scoring].filter(Boolean).join(' ')),
        tags: normalize((piece.tags ?? []).join(' ')),
      },
      level: piece.difficulty ?? null,
    }
  })
}

const WEIGHTS: Record<keyof Indexed['fields'], number> = { title: 3, composer: 3, tags: 2.5, collection: 1.5, form: 1.5 }

/**
 * How well one query word matches one field: 3 for a whole word, 2 for the start of a word, 1 inside a word.
 * Numbers must match whole, so "4" finds "No. 4" and not "No. 14".
 */
function wordScore(field: string, word: string): number {
  if (!field) return 0
  const at = ` ${field} `
  if (at.includes(` ${word} `)) return 3
  if (/^\p{N}+$/u.test(word)) return 0
  if (at.includes(` ${word}`)) return 2
  return word.length >= 3 && field.includes(word) ? 1 : 0
}

/** A piece's score for the query's words, or 0 when any word matches nowhere. */
export function matchScore(item: Indexed, words: readonly string[], phrase: string): number {
  let total = 0
  for (const word of words) {
    let best = 0
    for (const key of Object.keys(WEIGHTS) as Array<keyof Indexed['fields']>) {
      const s = wordScore(item.fields[key], word) * WEIGHTS[key]
      if (s > best) best = s
    }
    if (!best) return 0
    total += best
  }
  if (words.length > 1) {
    if (` ${item.fields.title} `.includes(` ${phrase} `)) total += 6
    else if (` ${item.fields.title} ${item.fields.collection} `.includes(` ${phrase}`)) total += 3
  }
  // Solo piano is what most people come for; songs follow when the match is equal.
  if (item.scoring === SOLO) total += 0.5
  return total
}

export interface Filters {
  composer: string[]
  era: string[]
  form: string[]
  scoring: string[]
  /** Difficulty 1 to 5, and 0 for not rated. */
  level: number[]
  source: string[]
}

export const NO_FILTERS: Filters = { composer: [], era: [], form: [], scoring: [], level: [], source: [] }
export const FACETS = ['scoring', 'composer', 'era', 'form', 'level', 'source'] as const
export type Facet = (typeof FACETS)[number]

function valueOf(item: Indexed, facet: Facet): string | number | null {
  switch (facet) {
    case 'composer': return item.composer
    case 'era': return item.era
    case 'form': return item.form ?? 'Other'
    case 'scoring': return item.scoring
    case 'level': return item.level ?? 0
    case 'source': return item.piece.source
  }
}

function passes(item: Indexed, filters: Filters, skip?: Facet): boolean {
  for (const facet of FACETS) {
    if (facet === skip) continue
    const chosen = filters[facet] as Array<string | number>
    if (chosen.length && !chosen.includes(valueOf(item, facet) as string | number)) return false
  }
  return true
}

export const hasFilters = (filters: Filters) => FACETS.some((f) => filters[f].length > 0)

export type Sort = 'relevance' | 'composer' | 'title' | 'level' | 'period' | 'recent'

export interface SearchResult {
  items: Indexed[]
  /** For each filter, every value and how many pieces it would show with the other filters as they are. */
  counts: Record<Facet, Map<string | number, number>>
  /** When nothing matches, a spelling that would. */
  suggestion: string | null
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

/** Pieces matching the query and filters, sorted, with counts for every filter value. */
export function search(
  index: readonly Indexed[],
  query: string,
  filters: Filters,
  sort: Sort,
  lastPlayed: (id: string) => number = () => 0,
): SearchResult {
  const phrase = normalize(query)
  const words = phrase ? phrase.split(' ') : []
  const scores = new Map<Indexed, number>()
  const matched = words.length
    ? index.filter((item) => {
      const s = matchScore(item, words, phrase)
      if (s) scores.set(item, s)
      return s > 0
    })
    : [...index]

  const counts = Object.fromEntries(FACETS.map((f) => [f, new Map<string | number, number>()])) as SearchResult['counts']
  for (const item of matched) {
    for (const facet of FACETS) {
      if (!passes(item, filters, facet)) continue
      const v = valueOf(item, facet)
      if (v === null) continue
      counts[facet].set(v, (counts[facet].get(v) ?? 0) + 1)
    }
  }

  const items = matched.filter((item) => passes(item, filters))
  const title = (a: Indexed, b: Indexed) => collator.compare(a.piece.title, b.piece.title)
  const composer = (a: Indexed, b: Indexed) => collator.compare(a.surname, b.surname) || collator.compare(a.composer, b.composer)
  const by: Record<Sort, (a: Indexed, b: Indexed) => number> = {
    relevance: (a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0) || composer(a, b) || title(a, b),
    composer: (a, b) => composer(a, b) || title(a, b),
    title,
    level: (a, b) => (a.level ?? 9) - (b.level ?? 9) || composer(a, b) || title(a, b),
    period: (a, b) => a.year - b.year || composer(a, b) || title(a, b),
    recent: (a, b) => lastPlayed(b.piece.id) - lastPlayed(a.piece.id) || title(a, b),
  }
  items.sort(by[sort === 'relevance' && !words.length ? 'composer' : sort])

  return { items, counts, suggestion: items.length || !words.length ? null : suggest(index, words) }
}

/** Edits between two words, stopping early past `max`. */
export function distance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let low = i
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      low = Math.min(low, row[j])
    }
    if (low > max) return max + 1
    prev = row
  }
  return prev[b.length]
}

/** The query with each word that matches nothing replaced by the closest word the catalogue has. */
function suggest(index: readonly Indexed[], words: readonly string[]): string | null {
  const vocabulary = new Map<string, number>()
  for (const item of index) {
    for (const field of [item.fields.title, item.fields.composer, item.fields.form, item.fields.collection, item.fields.tags]) {
      for (const w of field.split(' ')) if (w.length > 2 && !/^\p{N}+$/u.test(w)) vocabulary.set(w, (vocabulary.get(w) ?? 0) + 1)
    }
  }
  let changed = false
  const fixed = words.map((word) => {
    if (vocabulary.has(word) || /^\p{N}+$/u.test(word) || word.length < 4) return word
    const max = word.length >= 7 ? 2 : 1
    let best: [string, number, number] | null = null
    for (const [w, n] of vocabulary) {
      const d = distance(word, w, max)
      if (d <= max && (!best || d < best[1] || (d === best[1] && n > best[2]))) best = [w, d, n]
    }
    if (!best) return word
    changed = true
    return best[0]
  })
  if (!changed) return null
  const query = fixed.join(' ')
  const phrase = normalize(query)
  return index.some((item) => matchScore(item, fixed, phrase) > 0) ? query : null
}
