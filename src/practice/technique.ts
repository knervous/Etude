import type { PieceEntry } from '../session'

/**
 * Technique: the pianist's standard rudiments, written out by Étude as scores (MEI) on demand, in every key and
 * with variations, so they open, play, finger and track like any piece in the library.
 *
 * - Five-finger patterns (1-2-3-4-5-4-3-2), fingered.
 * - Scales: major, natural, harmonic and melodic minor (melodic rising with raised 6th and 7th, falling natural),
 *   one or two octaves, hands in parallel octaves, in contrary motion, or a third or sixth apart; chromatic.
 * - Arpeggios (root-position triads) and broken chords through their inversions.
 * - Cadence: I–IV–I–V–I in close position over the roots.
 * - Hanon's first exercise (The Virtuoso Pianist, 1873), and trills between neighbouring fingers, fingered.
 * Rhythms: quarters, eighths, triplets, sixteenths, dotted (long–short) and Scotch snap (short–long).
 *
 * An exercise's id spells it out (`technique/scale-fs-harmonic-2-parallel-eighths`), so each variation keeps its
 * own progress. Keys are spelled as written music spells them (F♯ major has E♯; G♯ harmonic minor F𝄪).
 */

export type Kind = 'five' | 'scale' | 'chromatic' | 'arpeggio' | 'broken' | 'cadence' | 'hanon' | 'trills'
export type Variant = 'major' | 'minor' | 'natural' | 'harmonic' | 'melodic'
export type Motion = 'parallel' | 'contrary' | 'thirds' | 'sixths'
export type Rhythm = 'quarters' | 'eighths' | 'triplets' | 'sixteenths' | 'dotted' | 'snap'

export interface TechniqueSpec {
  kind: Kind
  /** Tonic, as in KEYS (e.g. 'fs', 'eb'). */
  key: string
  variant: Variant
  octaves: 1 | 2
  motion: Motion
  rhythm: Rhythm
}

export const KINDS: Array<{ kind: Kind; title: string; group: string; difficulty: number }> = [
  { kind: 'five', title: 'Five-finger pattern', group: 'Warm-ups', difficulty: 1 },
  { kind: 'trills', title: 'Trills between neighbouring fingers', group: 'Warm-ups', difficulty: 2 },
  { kind: 'hanon', title: 'Hanon No. 1', group: 'Warm-ups', difficulty: 2 },
  { kind: 'scale', title: 'Scale', group: 'Scales', difficulty: 2 },
  { kind: 'chromatic', title: 'Chromatic scale', group: 'Scales', difficulty: 3 },
  { kind: 'arpeggio', title: 'Arpeggio', group: 'Arpeggios and chords', difficulty: 3 },
  { kind: 'broken', title: 'Broken chords', group: 'Arpeggios and chords', difficulty: 2 },
  { kind: 'cadence', title: 'Cadence I–IV–I–V–I', group: 'Arpeggios and chords', difficulty: 1 },
]

/** Tonics: the twelve major keys round the circle of fifths, and the twelve minor ones, as usually written. */
export const MAJOR_KEYS = ['c', 'g', 'd', 'a', 'e', 'b', 'fs', 'db', 'ab', 'eb', 'bb', 'f']
export const MINOR_KEYS = ['a', 'e', 'b', 'fs', 'cs', 'gs', 'eb', 'bb', 'f', 'c', 'g', 'd']

export const RHYTHMS: Array<{ rhythm: Rhythm; title: string }> = [
  { rhythm: 'quarters', title: 'Quarters' },
  { rhythm: 'eighths', title: 'Eighths' },
  { rhythm: 'triplets', title: 'Triplets' },
  { rhythm: 'sixteenths', title: 'Sixteenths' },
  { rhythm: 'dotted', title: 'Dotted (long–short)' },
  { rhythm: 'snap', title: 'Snap (short–long)' },
]

const LETTERS = 'CDEFGAB'
const NATURAL = [0, 2, 4, 5, 7, 9, 11]

/** A written note: letter (0 = C), accidental in semitones, octave (4 = middle C's). */
interface Pitch {
  letter: number
  acc: number
  oct: number
}

const midi = (p: Pitch) => 12 * (p.oct + 1) + NATURAL[p.letter] + p.acc

function tonicOf(key: string, oct: number): Pitch {
  return { letter: LETTERS.indexOf(key[0].toUpperCase()), acc: key[1] === 's' ? 1 : key[1] === 'b' ? -1 : 0, oct }
}

/** The pitch `semis` above a tonic, spelled on the letter `steps` above it. */
function above(t: Pitch, steps: number, semis: number): Pitch {
  const n = t.letter + steps
  const letter = ((n % 7) + 7) % 7
  const oct = t.oct + Math.floor(n / 7)
  const target = midi(t) + semis
  return { letter, oct, acc: target - (12 * (oct + 1) + NATURAL[letter]) }
}

const STEPS: Record<'major' | 'natural' | 'harmonic' | 'melodic', number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  natural: [0, 2, 3, 5, 7, 8, 10],
  harmonic: [0, 2, 3, 5, 7, 8, 11],
  melodic: [0, 2, 3, 5, 7, 9, 11],
}

/** Scale degree d (0 = tonic, may run past 6 or below 0) of a tonic in a scale. */
function degree(t: Pitch, scale: keyof typeof STEPS, d: number): Pitch {
  const o = Math.floor(d / 7)
  const i = d - 7 * o
  return above(t, d, STEPS[scale][i] + 12 * o)
}

/** Sharps (+) or flats (−) in the key signature of a major or minor tonic. */
function fifthsOf(key: string, mode: 'major' | 'minor'): number {
  const t = tonicOf(key, 4)
  const major = mode === 'major' ? t : above(t, 2, 3)
  const MAJOR: Record<string, number> = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7 }
  const name = LETTERS[major.letter] + (major.acc > 0 ? '#'.repeat(major.acc) : 'b'.repeat(-major.acc))
  return MAJOR[name] ?? 0
}

/** The accidental the key signature gives each letter. */
function signature(fifths: number): number[] {
  const acc = [0, 0, 0, 0, 0, 0, 0]
  const sharps = [3, 0, 4, 1, 5, 2, 6]
  const flats = [6, 2, 5, 1, 4, 0, 3]
  for (let i = 0; i < Math.abs(fifths); i++) acc[(fifths > 0 ? sharps : flats)[i]] = fifths > 0 ? 1 : -1
  return acc
}

// ── Exercises as two lines of notes ──────────────────────────────────────────────────────────────────────

/** One sounding moment of a hand: a note, a chord, or a rest; and an optional printed finger per note. */
type Slot = { notes: Pitch[]; fingers?: number[] } | null

interface Lines {
  right: Slot[]
  left: Slot[]
  /** The last chord or note of each hand, held a whole bar. */
  end: { right: Slot; left: Slot }
}

const one = (p: Pitch, finger?: number): Slot => ({ notes: [p], ...(finger ? { fingers: [finger] } : {}) })

function scaleKind(spec: TechniqueSpec): keyof typeof STEPS {
  if (spec.variant === 'major' || spec.variant === 'minor') return spec.variant === 'major' ? 'major' : 'natural'
  return spec.variant
}

function linesOf(spec: TechniqueSpec): Lines {
  const mode = spec.variant === 'major' ? 'major' : 'minor'
  const rt = tonicOf(spec.key, 4)
  const lt = tonicOf(spec.key, spec.octaves === 2 ? 2 : 3)
  // Tonics above B4 or the like stay in their octave; a tonic from A or B starts an octave lower to stay central.
  if (rt.letter >= 5) rt.oct = 3
  if (lt.letter >= 5) lt.oct -= 1
  const span = 7 * spec.octaves
  switch (spec.kind) {
    case 'five': {
      const scale = mode === 'major' ? 'major' : 'natural'
      const up = [0, 1, 2, 3, 4, 3, 2, 1]
      const r = [...up, ...up].map((d) => one(degree(rt, scale, d), d + 1))
      const l = [...up, ...up].map((d) => one(degree(lt, scale, d), 5 - d))
      return { right: r, left: l, end: { right: one(rt, 1), left: one(lt, 5) } }
    }
    case 'trills': {
      // In five-finger position on the tonic: 1–2, 2–3, 3–4 and 4–5, a bar each.
      const scale = mode === 'major' ? 'major' : 'natural'
      const r: Slot[] = []
      const l: Slot[] = []
      for (let a = 0; a < 4; a++) {
        for (let k = 0; k < 16; k++) {
          const d = a + (k % 2)
          r.push(one(degree(rt, scale, d), d + 1))
          // The left hand trills the same fingers: finger f sits on degree 5 − f.
          const ld = 4 - d
          l.push(one(degree(lt, scale, ld), 5 - ld))
        }
      }
      return { right: r, left: l, end: { right: one(rt, 1), left: one(lt, 5) } }
    }
    case 'hanon': {
      const up = [0, 2, 3, 4, 5, 4, 3, 2]
      const down = [0, -2, -3, -4, -5, -4, -3, -2]
      const pattern = (t: Pitch) => {
        const out: Slot[] = []
        for (let s = 0; s < 14; s++) for (const d of up) out.push(one(degree(t, 'major', s + d)))
        for (let s = 18; s > 4; s--) for (const d of down) out.push(one(degree(t, 'major', s + d)))
        return out
      }
      return { right: pattern(rt), left: pattern({ ...rt, oct: rt.oct - 1 }), end: { right: one(rt), left: one({ ...rt, oct: rt.oct - 1 }) } }
    }
    case 'chromatic': {
      const line = (t: Pitch) => {
        const out: Slot[] = []
        const top = midi(t) + 12 * spec.octaves
        for (let m = midi(t); m < top; m++) out.push(one(spell(m, 1)))
        for (let m = top; m > midi(t); m--) out.push(one(spell(m, -1)))
        return out
      }
      const lt2 = { ...rt, oct: rt.oct - 1 }
      return { right: line(rt), left: line(lt2), end: { right: one(rt), left: one(lt2) } }
    }
    case 'scale': {
      const kind = scaleKind(spec)
      const fall = kind === 'melodic' ? 'natural' : kind
      // Up and back: the top note once; melodic minor rises with its 6th and 7th raised and falls natural.
      // Each half in the form for its direction (a hand going down first falls first).
      const run = (t: Pitch, sign: number, shift = 0) => {
        const out: Slot[] = []
        for (let d = 0; d <= span; d++) out.push(one(degree(t, sign > 0 ? kind : fall, sign * d + shift)))
        // Back down to the note after the tonic: the tonic ends it, held (`end`).
        for (let d = span - 1; d >= 1; d--) out.push(one(degree(t, sign > 0 ? fall : kind, sign * d + shift)))
        return out
      }
      if (spec.motion === 'contrary') {
        const l = run({ ...rt, oct: rt.oct - 1 }, -1)
        return { right: run(rt, 1), left: l, end: { right: one(rt), left: one({ ...rt, oct: rt.oct - 1 }) } }
      }
      // A third or sixth: the left hand that far below the right, in the scale (two octaves and a third or sixth).
      const below = spec.motion === 'thirds' ? -2 : spec.motion === 'sixths' ? -5 : 0
      const lbase = below ? { ...rt, oct: rt.oct - 1 } : lt
      return { right: run(rt, 1), left: run(lbase, 1, below ? below + 7 : 0), end: { right: one(rt), left: one(degree(lbase, kind, below ? below + 7 : 0)) } }
    }
    case 'arpeggio': {
      const triad = [0, 2, 4]
      const scale = mode === 'major' ? 'major' : 'natural'
      const run = (t: Pitch) => {
        const ds: number[] = []
        for (let o = 0; o < spec.octaves; o++) for (const d of triad) ds.push(7 * o + d)
        ds.push(7 * spec.octaves)
        for (let i = ds.length - 2; i >= 1; i--) ds.push(ds[i])
        return ds.map((d) => one(degree(t, scale, d)))
      }
      return { right: run(rt), left: run(lt), end: { right: one(rt), left: one(lt) } }
    }
    case 'broken': {
      const scale = mode === 'major' ? 'major' : 'natural'
      const shapes = [[0, 2, 4, 2], [2, 4, 7, 4], [4, 7, 9, 7], [7, 9, 11, 9]]
      const run = (t: Pitch) => {
        const out: Slot[] = []
        for (const s of shapes) for (const d of s) out.push(one(degree(t, scale, d)))
        for (const s of [...shapes].reverse()) for (const d of [...s].reverse()) out.push(one(degree(t, scale, d)))
        // The last tonic is the held one (`end`).
        out.pop()
        return out
      }
      return { right: run(rt), left: run(lt), end: { right: one(rt), left: one(lt) } }
    }
    case 'cadence': {
      const scale = mode === 'major' ? 'major' : 'harmonic'
      // Close position: I (1 3 5), IV (1 4 6), I, V (7 2 5), I, the right hand round the tonic; roots below.
      const chords = [[0, 2, 4], [0, 3, 5], [0, 2, 4], [-1, 1, 4], [0, 2, 4]]
      const roots = [0, 3, 0, 4, 0]
      const bass = { ...rt, oct: rt.oct - 1 }
      const r = chords.slice(0, 4).map((c) => ({ notes: c.map((d) => degree(rt, scale, d)) }))
      const l = roots.slice(0, 4).map((d) => one(degree(bass, scale, d > 3 ? d - 7 : d)))
      return { right: r, left: l, end: { right: { notes: chords[4].map((d) => degree(rt, scale, d)) }, left: one(bass) } }
    }
  }
}

/** A chromatic pitch spelled with sharps (rising) or flats (falling). */
function spell(m: number, dir: number): Pitch {
  const pc = ((m % 12) + 12) % 12
  const oct = Math.floor(m / 12) - 1
  const natural = NATURAL.indexOf(pc)
  if (natural >= 0) return { letter: natural, acc: 0, oct }
  if (dir > 0) return { letter: NATURAL.indexOf(pc - 1), acc: 1, oct }
  return { letter: NATURAL.indexOf((pc + 1) % 12), acc: -1, oct: pc === 11 ? oct + 1 : oct }
}

// ── MEI ───────────────────────────────────────────────────────────────────────────────────────────────────

const RHYTHM: Record<Rhythm, { perBar: number; group: number; dur: number[]; dots: number[]; tuplet: boolean }> = {
  quarters: { perBar: 4, group: 1, dur: [4], dots: [0], tuplet: false },
  eighths: { perBar: 8, group: 2, dur: [8, 8], dots: [0, 0], tuplet: false },
  triplets: { perBar: 12, group: 3, dur: [8, 8, 8], dots: [0, 0, 0], tuplet: true },
  sixteenths: { perBar: 16, group: 4, dur: [16, 16, 16, 16], dots: [0, 0, 0, 0], tuplet: false },
  dotted: { perBar: 8, group: 2, dur: [8, 16], dots: [1, 0], tuplet: false },
  snap: { perBar: 8, group: 2, dur: [16, 8], dots: [0, 1], tuplet: false },
}

const ACCID: Record<number, string> = { [-2]: 'ff', [-1]: 'f', 0: 'n', 1: 's', 2: 'x' }
const GESTURAL: Record<number, string> = { [-2]: 'ff', [-1]: 'f', 0: 'n', 1: 's', 2: 'ss' }

/** An exercise as an MEI score: two staves (right hand treble, left hand bass), the key's signature, 4/4. */
export function techniqueMei(spec: TechniqueSpec): string {
  const lines = linesOf(spec)
  const mode = spec.variant === 'major' ? 'major' : 'minor'
  const fifths = spec.kind === 'chromatic' || spec.kind === 'hanon' ? 0 : fifthsOf(spec.key, mode)
  const sig = signature(fifths)
  const rhythm = RHYTHM[spec.kind === 'cadence' ? 'quarters' : spec.kind === 'trills' ? 'sixteenths' : spec.kind === 'hanon' ? 'sixteenths' : spec.rhythm]
  let id = 0
  const fings: string[] = []
  const xmlId = () => `t${++id}`

  /** One bar of one hand: its slots in beat groups, beamed (tripled) where they are all notes. */
  const bar = (slots: Slot[], staff: number, whole = false): string => {
    // Accidentals as written music shows them: once per letter and octave within the bar.
    const shown = new Map<string, number>()
    const note = (p: Pitch, dur: number, dots: number, finger?: number) => {
      const key = `${p.letter}${p.oct}`
      const current = shown.has(key) ? shown.get(key)! : sig[p.letter]
      const n = xmlId()
      let accid = ''
      if (p.acc !== current) {
        accid = ` accid="${ACCID[p.acc]}"`
        shown.set(key, p.acc)
      } else if (p.acc !== 0) accid = ` accid.ges="${GESTURAL[p.acc]}"`
      if (finger) fings.push(`<fing staff="${staff}" startid="#${n}" place="${staff === 1 ? 'above' : 'below'}">${finger}</fing>`)
      return `<note xml:id="${n}" pname="${LETTERS[p.letter].toLowerCase()}" oct="${p.oct}" dur="${dur}"${dots ? ` dots="${dots}"` : ''}${accid}/>`
    }
    const event = (s: Slot, dur: number, dots: number) => {
      if (!s) return `<rest dur="${dur}"${dots ? ` dots="${dots}"` : ''}/>`
      if (s.notes.length === 1) return note(s.notes[0], dur, dots, s.fingers?.[0])
      return `<chord dur="${dur}"${dots ? ` dots="${dots}"` : ''}>${s.notes.map((p, i) => note(p, dur, 0, s.fingers?.[i]).replace(/ dur="\d+"( dots="\d")?/, '')).join('')}</chord>`
    }
    if (whole) return event(slots[0], 1, 0)
    let out = ''
    for (let g = 0; g < slots.length; g += rhythm.group) {
      const group = slots.slice(g, g + rhythm.group)
      const events = group.map((s, i) => event(s, rhythm.dur[i], rhythm.dots[i])).join('')
      const beamed = rhythm.group > 1 && group.every(Boolean) ? `<beam>${events}</beam>` : events
      out += rhythm.tuplet ? `<tuplet num="3" numbase="2">${beamed}</tuplet>` : beamed
    }
    return out
  }

  const bars = Math.ceil(Math.max(lines.right.length, lines.left.length) / rhythm.perBar)
  const pad = (list: Slot[]) => [...list, ...new Array<Slot>(bars * rhythm.perBar - list.length).fill(null)]
  const right = pad(lines.right)
  const left = pad(lines.left)
  let measures = ''
  for (let b = 0; b < bars; b++) {
    fings.length = 0
    const r = bar(right.slice(b * rhythm.perBar, (b + 1) * rhythm.perBar), 1)
    const l = bar(left.slice(b * rhythm.perBar, (b + 1) * rhythm.perBar), 2)
    measures += `<measure n="${b + 1}"><staff n="1"><layer n="1">${r}</layer></staff><staff n="2"><layer n="1">${l}</layer></staff>${fings.join('')}</measure>`
  }
  fings.length = 0
  const r = bar([lines.end.right], 1, true)
  const l = bar([lines.end.left], 2, true)
  measures += `<measure n="${bars + 1}" right="end"><staff n="1"><layer n="1">${r}</layer></staff><staff n="2"><layer n="1">${l}</layer></staff>${fings.join('')}</measure>`

  const keySig = fifths === 0 ? '0' : `${Math.abs(fifths)}${fifths > 0 ? 's' : 'f'}`
  const bpm = rhythm.perBar >= 12 ? 72 : rhythm.perBar >= 8 ? 92 : 100
  return `<?xml version="1.0" encoding="UTF-8"?>
<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.0">
<meiHead><fileDesc><titleStmt><title>${escape(titleOf(spec))}</title><respStmt><persName role="composer">Technique</persName></respStmt></titleStmt><pubStmt/></fileDesc></meiHead>
<music><body><mdiv><score>
<scoreDef midi.bpm="${bpm}"><keySig sig="${keySig}"/><meterSig count="4" unit="4"/>
<staffGrp symbol="brace" bar.thru="true"><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/><staffDef n="2" lines="5" clef.shape="F" clef.line="4"/></staffGrp>
</scoreDef>
<section>${measures}</section>
</score></mdiv></body></music>
</mei>
`
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

// ── Names and ids ─────────────────────────────────────────────────────────────────────────────────────────

export function keyName(key: string): string {
  return key[0].toUpperCase() + (key[1] === 's' ? '♯' : key[1] === 'b' ? '♭' : '')
}

const VARIANT: Record<Variant, string> = { major: 'major', minor: 'minor', natural: 'natural minor', harmonic: 'harmonic minor', melodic: 'melodic minor' }

export function titleOf(spec: TechniqueSpec): string {
  const k = KINDS.find((x) => x.kind === spec.kind)!
  const key = `${keyName(spec.key)} ${VARIANT[spec.variant]}`
  const rhythm = RHYTHMS.find((r) => r.rhythm === spec.rhythm)!.title.toLowerCase()
  const octaves = spec.octaves === 2 ? ', two octaves' : ', one octave'
  switch (spec.kind) {
    case 'scale': {
      const motion = spec.motion === 'parallel' ? '' : spec.motion === 'contrary' ? ', contrary motion' : spec.motion === 'thirds' ? ', hands a third apart' : ', hands a sixth apart'
      return `${key} scale${octaves}${motion}, ${rhythm}`
    }
    case 'chromatic':
      return `Chromatic scale from ${keyName(spec.key)}${octaves}, ${rhythm}`
    case 'arpeggio':
      return `${key} arpeggio${octaves}, ${rhythm}`
    case 'broken':
      return `${key} broken chords, ${rhythm}`
    case 'five':
      return `${key} five-finger pattern, ${rhythm}`
    case 'cadence':
      return `${key} cadence I–IV–I–V–I`
    case 'hanon':
      return 'Hanon No. 1 (C major)'
    case 'trills':
      return `${key} trills: 1–2, 2–3, 3–4, 4–5`
  }
  return k.title
}

export function techniqueId(spec: TechniqueSpec): string {
  return `technique/${spec.kind}-${spec.key}-${spec.variant}-${spec.octaves}-${spec.motion}-${spec.rhythm}`
}

export function specOf(id: string): TechniqueSpec | null {
  const m = /^technique\/(\w+)-(\w+)-(\w+)-([12])-(\w+)-(\w+)$/.exec(id)
  if (!m) return null
  const [, kind, key, variant, octaves, motion, rhythm] = m
  if (!KINDS.some((k) => k.kind === kind) || ![...MAJOR_KEYS, ...MINOR_KEYS, 'gb', 'cs'].includes(key)) return null
  return { kind: kind as Kind, key, variant: variant as Variant, octaves: Number(octaves) as 1 | 2, motion: motion as Motion, rhythm: rhythm as Rhythm }
}

export const isTechnique = (id: string) => id.startsWith('technique/')

/** The library entry for an exercise. */
export function techniqueEntry(spec: TechniqueSpec): PieceEntry {
  const k = KINDS.find((x) => x.kind === spec.kind)!
  const id = techniqueId(spec)
  return {
    id,
    title: titleOf(spec),
    composer: 'Technique',
    collection: k.group,
    died: null,
    difficulty: Math.min(5, k.difficulty + (spec.octaves === 2 ? 1 : 0) + (spec.rhythm === 'sixteenths' || spec.motion === 'thirds' || spec.motion === 'sixths' ? 1 : 0)),
    source: 'Étude technique',
    sourceUrl: '',
    credit: null,
    licence: 'Written by Étude',
    file: `${id.replace('/', '-')}.mei`,
  }
}

/** The library entry for an exercise's id, listed or not. */
export function techniqueFor(id: string): PieceEntry | undefined {
  const spec = specOf(id)
  return spec ? techniqueEntry(spec) : undefined
}

/** An exercise's score as bytes, for the session to load as it would a library file. */
export function techniqueBytes(id: string): ArrayBuffer | null {
  const spec = specOf(id)
  if (!spec) return null
  return new TextEncoder().encode(techniqueMei(spec)).buffer as ArrayBuffer
}

const base = (kind: Kind, key: string, variant: Variant, extra: Partial<TechniqueSpec> = {}): TechniqueSpec => ({
  kind, key, variant, octaves: 1, motion: 'parallel', rhythm: 'eighths', ...extra,
})

/**
 * The exercises listed in the library: every major and harmonic minor scale (two octaves), arpeggios and
 * five-finger patterns round the circle of fifths, and the rest in C. Any other variation opens from the builder.
 */
export function techniqueCatalogue(): PieceEntry[] {
  const specs: TechniqueSpec[] = []
  for (const k of MAJOR_KEYS) specs.push(base('five', k, 'major', { rhythm: 'quarters' }), base('scale', k, 'major', { octaves: 2 }), base('arpeggio', k, 'major', { octaves: 2, rhythm: 'triplets' }), base('cadence', k, 'major', { rhythm: 'quarters' }))
  for (const k of MINOR_KEYS) specs.push(base('five', k, 'minor', { rhythm: 'quarters' }), base('scale', k, 'harmonic', { octaves: 2 }), base('arpeggio', k, 'minor', { octaves: 2, rhythm: 'triplets' }), base('cadence', k, 'minor', { rhythm: 'quarters' }))
  specs.push(
    base('scale', 'a', 'natural', { octaves: 2 }),
    base('scale', 'a', 'melodic', { octaves: 2 }),
    base('scale', 'c', 'major', { octaves: 2, motion: 'contrary' }),
    base('scale', 'c', 'major', { octaves: 2, motion: 'thirds' }),
    base('scale', 'c', 'major', { octaves: 2, motion: 'sixths' }),
    base('chromatic', 'c', 'major', { octaves: 2, rhythm: 'sixteenths' }),
    base('broken', 'c', 'major'),
    base('hanon', 'c', 'major', { rhythm: 'sixteenths' }),
    base('trills', 'c', 'major', { rhythm: 'sixteenths' }),
  )
  return specs.map(techniqueEntry)
}

/** Today's scale: the next major key round the circle of fifths each day, so a fortnight covers them all. */
export function scaleOfTheDay(dayNumber: number): TechniqueSpec {
  return base('scale', MAJOR_KEYS[((dayNumber % 12) + 12) % 12], 'major', { octaves: 2 })
}
