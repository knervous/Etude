// Chopin's solo piano works from the Fryderyk Chopin Institute's Humdrum encodings of his first editions
// (https://github.com/pl-wnifc/humdrum-chopin-first-editions, CC BY 4.0). Most works survive in two or more
// first editions: this picks one per work, keeping each opus with one publisher, and names each piece
// consistently from its genre, key, opus and number. Used by fetch-library.mjs.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** Publishers by preference: the German and French first editions Chopin's texts mostly descend from. */
const RANK = ['BH', 'Sm', 'KI', 'Sam', 'C', 'TR', 'BR', 'MEIf', 'MEIj', 'LE', 'ME', 'HAc', 'Hat', 'HO', 'PE', 'SCH', 'SCHU', 'ST', 'BB', 'G',
  'K', 'CY', 'BRZ', 'PL', 'PR', 'P', 'SC', 'GE', 'CH', 'COM', 'W', 'WS', 'LW', 'COC']

export const PUBLISHERS = {
  BH: 'Breitkopf & Härtel, Leipzig', Sm: 'Maurice Schlesinger, Paris', KI: 'Fr. Kistner, Leipzig', Sam: 'Ad. Mt. Schlesinger, Berlin',
  W: 'Wessel & Co., London', C: 'Ad. Catelin et Cie, Paris', BR: 'Brandus et Cie, Paris', TR: 'E. Troupenas & Cie, Paris',
  MEIf: 'J. Meissonnier fils, Paris', LW: 'Stanley Lucas, Weber & Co., London', G: 'Gebethner i Spółka, Warsaw', LE: 'Henry Lemoine, Paris',
  ME: 'Pietro Mechetti, Vienna', MEIj: 'J. Meissonnier, Paris', HAc: 'Carl Haslinger, Vienna', GE: 'E. Gérard et Cie, Paris',
  COC: 'Robert Cocks & Co., London', ST: 'Stern & Cie, Berlin', HO: 'Friedrich Hofmeister, Leipzig', WS: 'Wessel & Stapleton, London',
  SCHU: 'Schuberth & Comp., Hamburg', SCH: 'B. Schott’s Söhne, Mainz', SC: 'Schonenberger, Paris', PR: 'Prilipp et Cie, Paris',
  PL: 'Ignace Pleyel et Cie, Paris', PE: 'C. F. Peters, Leipzig', P: 'Pacini, Paris', K: 'Josef Kaufmann, Warsaw', Hat: 'Tobias Haslinger, Vienna',
  CY: 'J. Cybulski, Warsaw', COM: 'Compagnie Musicale, Paris', CH: 'Chabal, Paris', BRZ: 'A. Brzezina, Warsaw', BB: 'Ed. Bote & G. Bock, Berlin',
}

/** Works for piano with orchestra, chamber music, songs and the rondo for two pianos. */
const NOT_SOLO = new Set([2, 3, 8, 11, 13, 14, 21, 65, 73, 74])

/** Works without an opus number, by the code in their file names. */
const UNNUMBERED = {
  PolGm: { genre: 'Polonaise', key: 'G minor', label: 'B. 1' },
  PolGsharpm: { genre: 'Polonaise', key: 'G-sharp minor', label: 'B. 6' },
  VGNA: { genre: 'Variations', title: 'Variations on a German National Air in E major (B. 14)' },
  WaltzEm: { genre: 'Waltz', key: 'E minor', label: 'B. 56' },
  MEG: { genre: 'Mazurka', key: 'A minor', label: 'B. 140, “à Émile Gaillard”' },
}

const GENRES = {
  Etude: ['Étude', 'Études'], Prelude: ['Prelude', 'Preludes'], Nocturne: ['Nocturne', 'Nocturnes'], Waltz: ['Waltz', 'Waltzes'],
  Mazurka: ['Mazurka', 'Mazurkas'], Polonaise: ['Polonaise', 'Polonaises'], '2 Polonaise': ['Polonaise', 'Polonaises'],
  Ballade: ['Ballade', 'Ballades'], Scherzo: ['Scherzo', 'Scherzos'], Impromptu: ['Impromptu', 'Impromptus'], Rondo: ['Rondo', 'Rondos'],
  Variations: ['Variations', 'Variations'], Variation: ['Variations', 'Variations'], Sonata: ['Sonata', 'Sonata'],
  Fantasie: ['Fantaisie', 'Fantaisies'], 'Polonaise; Fantasie': ['Polonaise-Fantaisie', ''], 'Impromptu; Fantasie': ['Fantaisie-Impromptu', ''],
  'Fantaisie-Impromptu': ['Fantaisie-Impromptu', ''], Bolero: ['Bolero', ''], Tarantella: ['Tarantelle', ''], Berceuse: ['Berceuse', ''],
  Barcarolle: ['Barcarolle', ''], Allegro: ['Allegro de concert', ''], 'Allegro de Concert': ['Allegro de concert', ''],
  March: ['Funeral March', ''], Ecossaise: ['Écossaise', 'Écossaises'],
}

const SONATAS = {
  4: { no: 1, key: 'C minor', movements: ['Allegro maestoso', 'Menuetto', 'Larghetto', 'Finale: Presto'] },
  35: { no: 2, key: 'B-flat minor', movements: ['Grave – Doppio movimento', 'Scherzo', 'Marche funèbre: Lento', 'Finale: Presto'] },
  58: { no: 3, key: 'B minor', movements: ['Allegro maestoso', 'Scherzo: Molto vivace', 'Largo', 'Finale: Presto non tanto'] },
}
const ROMAN = ['I', 'II', 'III', 'IV']

/** Keys the files do not state, by opus and number. */
const KEYS = {
  '28-1': 'C major', '28-9': 'E major', 5: 'F major', 46: 'A major', 49: 'F minor', '67-1': 'G major', '67-2': 'G minor', '67-3': 'C major',
  '67-4': 'A minor', '68-1': 'C major', '68-2': 'A minor', '68-3': 'F major', '68-4': 'F minor', '69-1': 'A-flat major', '69-2': 'B minor',
  '70-1': 'G-flat major', '70-2': 'F minor', '70-3': 'D-flat major', '72-2': 'C minor', '72-3-1': 'D major', '72-3-2': 'G major',
  '72-3-3': 'D-flat major',
}

/** Names the genre alone does not give. */
const NAMES = {
  5: 'Rondo à la mazur', 12: 'Variations brillantes', 16: 'Introduction and Rondo', 22: 'Andante spianato and Grande Polonaise brillante',
  61: 'Polonaise-Fantaisie',
}

/** The editions to use where the usual choice is the wrong version: Op. 22 for piano alone, not with orchestra. */
const PREFER = { 22: 'Sm' }

/** Forms as the library names them. */
const FORMS = {
  Fantaisie: 'Fantasia', 'Fantaisie-Impromptu': 'Impromptu', 'Polonaise-Fantaisie': 'Polonaise', Bolero: 'Dance', Tarantelle: 'Dance',
  Berceuse: 'Lullaby', Écossaise: 'Dance', 'Allegro de concert': null, 'Funeral March': 'March',
}

/** Nicknames people search for. */
const NICKNAMES = {
  '10-3': ['Tristesse'], '10-4': ['Torrent'], '10-5': ['Black Key'], '10-12': ['Revolutionary'], '25-1': ['Aeolian Harp', 'Shepherd Boy'],
  '25-6': ['Thirds'], '25-9': ['Butterfly'], '25-11': ['Winter Wind'], '25-12': ['Ocean'], '28-15': ['Raindrop'], '28-20': ['Chord'],
  '35-3': ['Marche funèbre', 'Funeral March'], '40-1': ['Military'], '53': ['Heroic', 'Héroïque'], '64-1': ['Minute Waltz', 'Valse du petit chien'],
  '69-1': ['Farewell', 'L’adieu'], '18': ['Grande valse brillante'], '34-1': ['Valse brillante'], '9-2': [], '57': ['Lullaby'],
}

function references(text) {
  const ref = {}
  for (const line of text.split('\n')) {
    const m = /^!!!([^:]+):\s*(.*)$/.exec(line.trim())
    if (m && !(m[1] in ref)) ref[m[1]] = m[2].trim()
  }
  return ref
}

/** "E minor", "A-flat major": the RISM key, or the first key interpretation (lowercase is minor). */
function keyOf(text, ref) {
  if (ref['rism-key'] && /^[A-G](-(flat|sharp))? (major|minor)$/.test(ref['rism-key'])) return ref['rism-key']
  const m = /^\*([A-Ga-g])([#-]?):/m.exec(text.replace(/\t/g, '\n'))
  if (!m) return null
  const accidental = m[2] === '#' ? '-sharp' : m[2] === '-' ? '-flat' : ''
  return `${m[1].toUpperCase()}${accidental} ${m[1] === m[1].toUpperCase() ? 'major' : 'minor'}`
}

const NAME = /^(?<code>\d{3}|[A-Za-z]+?)(?<sep>sep)?(?:_(?<sub>\d+(?:-\d+|et\d+)?))?-(?<ed>1[a-z]*)-(?<pub>[A-Za-z]+)(?:-(?<num>\d{3}))?(?:-(?<rest>[A-Za-z-]+))?\.krn$/

/** Every solo piano file, read and keyed by the work it is. */
function candidates(dir) {
  const out = []
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.krn')).sort()) {
    const m = NAME.exec(file)
    if (!m) continue
    const { code, sub, ed, pub, num, rest } = m.groups
    if (rest && /piano|violino|violoncello|secondo|primo/i.test(rest)) continue
    const text = readFileSync(join(dir, file), 'utf8')
    const exclusive = text.split('\n').find((l) => l.startsWith('**'))?.split('\t') ?? []
    if (exclusive.filter((s) => s === '**kern').length !== 2) continue
    const ref = references(text)
    const opus = /^\d{3}$/.test(code) ? Number(code) : null
    if (opus !== null && NOT_SOLO.has(opus)) continue
    if (opus === null && !UNNUMBERED[code]) continue
    if (code === 'MEG' && pub !== 'BB') continue
    // The work's number within its opus: RISM's, then the file's own.
    let no = Number(/no\.?\s*(\d+)/i.exec(ref['rism-opus'] ?? '')?.[1] ?? NaN)
    const stated = !Number.isNaN(no)
    if (opus === 72) {
      if (/nocturne/i.test(rest ?? ref.OTL ?? '')) no = '1'
      else if (/marche/i.test(rest ?? ref.OTL ?? '')) no = '2'
      else no = `3-${/(\d)\D*$/.exec(ref.OTL ?? '')?.[1] ?? Number(num) - 2}`
    } else if (Number.isNaN(no)) {
      if (sub && /^\d+$/.test(sub) && !num) no = Number(sub)
      else if (num) no = Number(num)
      else if (sub && /^\d+$/.test(sub)) no = Number(sub)
      else no = null
    }
    out.push({ file, code, opus, no: no === null ? null : String(no), stated, ed, pub, ref, text })
  }
  return out
}

/** The works, one file each: the publisher covering most of the opus, then the earliest impression. */
export function chooseWorks(dir) {
  const all = candidates(dir)
  const byOpus = new Map()
  for (const c of all) byOpus.set(c.code, [...(byOpus.get(c.code) ?? []), c])
  const chosen = []
  for (const [, files] of byOpus) {
    // One work numbered by some publishers and not others (Op. 18, Op. 60) is still one work.
    if (files.every((c) => c.no === null || (c.no === '1' && !c.stated))) for (const c of files) c.no = null
    const works = new Map()
    for (const c of files) works.set(c.no, [...(works.get(c.no) ?? []), c])
    const coverage = new Map()
    for (const [, list] of works) for (const pub of new Set(list.map((c) => c.pub))) coverage.set(pub, (coverage.get(pub) ?? 0) + 1)
    const rank = (pub) => (RANK.includes(pub) ? RANK.indexOf(pub) : RANK.length)
    for (const [, list] of works) {
      const preferred = (c) => (PREFER[c.opus] === c.pub ? 0 : 1)
      list.sort((a, b) => preferred(a) - preferred(b) || (coverage.get(b.pub) - coverage.get(a.pub)) || rank(a.pub) - rank(b.pub) ||
        a.ed.length - b.ed.length || a.ed.localeCompare(b.ed))
      chosen.push(list[0])
    }
  }
  const multi = new Map()
  for (const c of chosen) multi.set(c.code, (multi.get(c.code) ?? 0) + 1)
  return chosen.map((c) => describe(c, multi.get(c.code) > 1)).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
}

const clean = (s) => s.replace(/\|/g, '').replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim()

function describe(c, inSet) {
  const { ref, opus, no, code } = c
  const genreKey = ref['rism-genre'] || ref.AGN || ''
  const [genreName, plural] = GENRES[genreKey] ?? [clean(genreKey) || 'Piece', '']
  const genre = NAMES[opus] ?? genreName
  const work = [opus, no].filter((x) => x !== null).join('-')
  const key = KEYS[work] ?? keyOf(c.text, ref)
  let title
  let collection = null
  let form = genreName
  const nick = NICKNAMES[work] ?? []
  if (opus === null) {
    const u = UNNUMBERED[code]
    title = u.title ?? `${u.genre} in ${u.key} (${u.label})`
    form = u.genre
  } else if (SONATAS[opus]) {
    const s = SONATAS[opus]
    title = `Sonata No. ${s.no} in ${s.key}, Op. ${opus}: ${ROMAN[Number(no) - 1]}. ${s.movements[Number(no) - 1]}`
    collection = `Sonata No. ${s.no}, Op. ${opus}`
    form = 'Sonata'
  } else if (opus === 72) {
    const which = no.startsWith('3') ? `Écossaise No. ${no.split('-')[1]}` : no === '1' ? 'Nocturne' : 'Funeral March'
    form = no.startsWith('3') ? 'Écossaise' : no === '1' ? 'Nocturne' : 'March'
    title = no.startsWith('3')
      ? `${which} in ${key}, Op. 72 No. 3`
      : `${which} in ${key}, Op. 72 No. ${no}`
    collection = no.startsWith('3') ? 'Three Écossaises, Op. 72 No. 3' : null
  } else {
    const number = no ? ` No. ${no}` : ''
    title = `${genre}${key ? ` in ${key}` : ''}, Op. ${opus}${number}`
    if (inSet && plural) collection = `${plural}, Op. ${opus}`
  }
  if (form in FORMS) form = FORMS[form]
  const slug = opus === null ? code.toLowerCase() : `op${opus}${no ? `-${no}` : ''}`
  const editors = [ref.ENC, ref.EED, ref.EED2, ref.EED3].filter(Boolean)
  return {
    slug: slug.replace(/[^a-z0-9-]/g, ''),
    id: `chopin/${slug.replace(/[^a-z0-9-]/g, '')}`,
    file: c.file,
    title,
    collection,
    form,
    tags: nick,
    publisher: PUBLISHERS[c.pub] ?? c.pub,
    editors,
    rism: ref['NIFC-rismID'] ?? null,
  }
}
