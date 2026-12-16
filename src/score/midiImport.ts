import { MidiError, parseMidi, type MidiFile } from './midi'
import { fileTitle } from './scoreFile'

// MIDI says only when keys go down and up. This turns that into a score for reading at sight: the pianos as one part
// on a grand staff and every other instrument as a part of its own, on a grid chosen from the file, with note values,
// ties, rests, beams, a key signature and accidentals spelled to suit it, the tempo and sustain pedal marks. All of it
// is an estimate, kept simple so it always reads.

export type Feel = 'straight' | 'triplet'
export type Staff = 1 | 2

export interface Key {
  /** Sharps (positive) or flats (negative). */
  fifths: number
  minor: boolean
}

/** A note on the grid. Times are in divisions (`divisions` to a quarter note) from the first bar. */
export interface PlacedNote {
  pitch: number
  start: number
  end: number
  /** Track and channel it came from. */
  stream: number
  staff: Staff
  voice: 1 | 2
}

export interface PlacedBar {
  start: number
  length: number
  count: number
  unit: number
  /** Quarter notes a minute, averaged over the bar so its length in time is as the file plays it. */
  tempo: number
  key: Key
  /** A short first bar that leads into the first full one. */
  pickup?: boolean
}

/**
 * A beat unit of the score (a quarter, or an eighth in x/8) and the grid its notes sit on, in steps a quarter: 2, 4
 * or 8 straight, or 3 or 6 for triplets (in an eighth, 6: triplet sixteenths).
 */
export interface Slot {
  start: number
  length: number
  grid: number
}

export interface PedalMark {
  at: number
  type: 'start' | 'stop' | 'change'
}

/** One instrument of the score: a grand staff for a keyboard, else one staff. */
export interface ArrangedPart {
  name: string
  /** General MIDI program, 0 to 127. */
  program: number
  staves: 1 | 2
  /** Each staff's quarters and their grids. */
  slots: Record<Staff, Slot[]>
  /** Sorted by start, then pitch. Notes of one chord on one voice share their start and end. */
  notes: PlacedNote[]
  /** Where each staff's second voice is in use. */
  spans: Record<Staff, Array<[number, number]>>
  pedal: PedalMark[]
  clefs: Record<Staff, 'G' | 'F'>
}

export interface Arrangement {
  title: string
  divisions: number
  bars: PlacedBar[]
  /** In the file's track order. Every part has the same bars. */
  parts: ArrangedPart[]
}

const MAX_BARS = 2000
/** Longest a note may last, in quarters: a key with no release would otherwise hold to the end of the file. */
const LONGEST = 32
const isTriplet = (grid: number) => grid % 3 === 0

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
const median = (xs: number[]) => {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  return s[s.length >> 1]
}

/** Index of the last item starting at or before `at` (or 0). */
function lastAtOrBefore(items: Array<{ start: number }>, at: number): number {
  let lo = 0
  let hi = items.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (items[mid].start <= at) lo = mid
    else hi = mid - 1
  }
  return lo
}

// --- Bars and grid ------------------------------------------------------------------------------------------------

export interface MeterChange {
  /** Position in quarters. */
  q: number
  count: number
  unit: number
}

/**
 * Bars in quarters from 0 until `end`, following the meter changes (4/4 until the first). A change a little off a
 * barline is moved onto it; one well inside a bar ends that bar there.
 */
export function barsFrom(meters: MeterChange[], end: number, limit = 20 * MAX_BARS): Array<{ start: number; length: number; count: number; unit: number }> {
  let current = { count: 4, unit: 4 }
  let i = 0
  const bars: Array<{ start: number; length: number; count: number; unit: number }> = []
  let pos = 0
  while ((pos < end - 1e-6 || !bars.length) && bars.length < limit) {
    while (i < meters.length && meters[i].q <= pos + 0.125) current = meters[i++]
    let length = (current.count * 4) / current.unit
    if (i < meters.length && meters[i].q < pos + length - 0.125) length = Math.max(0.25, Math.round((meters[i].q - pos) * 4) / 4)
    bars.push({ start: pos, length, count: current.count, unit: current.unit })
    pos += length
  }
  return bars
}

/**
 * The pickup a file seems to start straight into, in quarters (0 for none), given its onsets in quarters from the
 * first bar and its one meter. Pieces end on a downbeat, so a last note that starts part way into a bar suggests
 * the bars are out by that much. The shift is taken only if notes then land on downbeats clearly more, counting
 * each chord's notes and its length in beats.
 */
export function pickupOf(onsets: Array<{ q: number; length: number }>, bar: number, beat: number): number {
  const last = onsets.reduce((m, o) => Math.max(m, o.q), 0)
  const into = ((last % bar) + bar) % bar
  const p = Math.round(into / (beat / 2)) * (beat / 2)
  if (Math.abs(into - p) > 0.08 || p < 1e-6 || p > bar - 1e-6) return 0
  const chords = new Map<number, { count: number; length: number }>()
  for (const o of onsets) {
    const k = Math.round(o.q * 12)
    const c = chords.get(k) ?? { count: 0, length: 0 }
    c.count++
    c.length = Math.max(c.length, o.length)
    chords.set(k, c)
  }
  const downbeats = (shift: number) => {
    let w = 0
    for (const [k, c] of chords) {
      const pos = ((((k / 12 - shift) % bar) + bar) % bar)
      if (pos < 0.06 || bar - pos < 0.06) w += c.count + Math.min(c.length, bar) / beat
    }
    return w
  }
  return downbeats(p) >= 1.3 * downbeats(0) ? p : 0
}

/** Triplet feel when at least half of the onsets off the beat sit on triplet eighths. */
export function feelOf(positions: number[]): Feel {
  let off = 0
  let triplets = 0
  for (const x of positions) {
    if (Math.min(x, 1 - x) <= 0.06) continue
    off++
    if (Math.abs(x - 1 / 3) < 0.05 || Math.abs(x - 2 / 3) < 0.05) triplets++
  }
  return off >= 8 && triplets >= off / 2 ? 'triplet' : 'straight'
}

// What a grid costs on top of how far it moves the notes (in quarters): finer and triplet grids must earn their place.
const GRID_COST: Record<Feel, Record<number, number>> = {
  straight: { 2: 0, 4: 0.012, 8: 0.035, 3: 0.03, 6: 0.05 },
  triplet: { 3: 0, 2: 0.02, 6: 0.03, 4: 0.035, 8: 0.06 },
}

/**
 * The grid for one slot, from where its onsets fall (in quarters from its start): the one that moves them least, once
 * each grid's cost is added. Never finer than 32nds; triplet grids only those the meter allows here.
 */
export function chooseGrid(onsets: number[], triplets: number[], feel: Feel): number {
  if (!onsets.length) return triplets.includes(3) && feel === 'triplet' ? 3 : 4
  let best = 4
  let bestCost = Infinity
  for (const grid of [2, 4, 8, ...triplets]) {
    let error = 0
    for (const x of onsets) error += Math.abs(x - Math.round(x * grid) / grid)
    const cost = error / onsets.length + GRID_COST[feel][grid]
    if (cost < bestCost - 1e-9) {
      best = grid
      bestCost = cost
    }
  }
  return best
}

/** Ends of notes and pedal moves land on the slot's grid, but never coarser than sixteenths (or triplet eighths). */
const endGrid = (grid: number) => (isTriplet(grid) ? Math.max(grid, 3) : Math.max(grid, 4))

// --- Staves -------------------------------------------------------------------------------------------------------

const RIGHT = /\b(right|rh|r\.h|treble|upper)\b/i
const LEFT = /\b(left|lh|l\.h|bass|lower)\b/i

interface StreamNote {
  pitch: number
  start: number
  stream: number
}

/** Share of a stream's chords wider than a hand can reach. */
function wideShare(notes: StreamNote[]): number {
  const chords = new Map<number, number[]>()
  for (const n of notes) chords.set(n.start, [...(chords.get(n.start) ?? []), n.pitch])
  let wide = 0
  for (const c of chords.values()) if (Math.max(...c) - Math.min(...c) > 16) wide++
  return chords.size ? wide / chords.size : 0
}

/**
 * When the notes come from exactly two streams that look like the two hands (named so, or one clearly above the
 * other, each within a hand's reach, seldom crossing), the staff for each stream. Otherwise null.
 */
export function handStreams(notes: StreamNote[], names: ReadonlyMap<number, string> = new Map()): Map<number, Staff> | null {
  const streams = [...new Set(notes.map((n) => n.stream))]
  if (streams.length !== 2) return null
  const [a, b] = streams
  const name = (s: number) => names.get(s) ?? ''
  const hands = (right: number, left: number) => new Map<number, Staff>([[right, 1], [left, 2]])
  if (RIGHT.test(name(a)) && LEFT.test(name(b)) && !LEFT.test(name(a))) return hands(a, b)
  if (RIGHT.test(name(b)) && LEFT.test(name(a)) && !LEFT.test(name(b))) return hands(b, a)
  const of = (s: number) => notes.filter((n) => n.stream === s)
  const [ma, mb] = [median(of(a).map((n) => n.pitch)), median(of(b).map((n) => n.pitch))]
  const [upper, lower] = ma >= mb ? [a, b] : [b, a]
  const [mu, ml] = [Math.max(ma, mb), Math.min(ma, mb)]
  if (mu - ml < 5) return null
  if (wideShare(of(upper)) > 0.1 || wideShare(of(lower)) > 0.1) return null
  const crossing = of(upper).filter((n) => n.pitch < ml).length + of(lower).filter((n) => n.pitch > mu).length
  if (crossing > notes.length * 0.1) return null
  return hands(upper, lower)
}

const HOME: Record<Staff, number> = { 1: 67, 2: 48 }

/**
 * Splits notes between the hands, chord by chord: each note goes to the hand that last played nearest to it (a
 * resting hand drifts home, to G4 or C3), keeping each hand within an octave or so and rarely crossing the other,
 * with middle C as a gentle border. So a run that dips across middle C stays in its hand, and hands in octaves stay
 * apart. Notes must be sorted by start, then pitch.
 */
export function splitHands(notes: Array<{ pitch: number; start: number; end: number }>, divisions: number): Staff[] {
  const staff: Staff[] = new Array(notes.length).fill(1)
  const last: Record<Staff, number[]> = { 1: [HOME[1]], 2: [HOME[2]] }
  const free: Record<Staff, number> = { 1: -Infinity, 2: -Infinity }
  let sounding: Array<{ pitch: number; end: number; staff: Staff }> = []

  const cost = (xs: number[], hand: Staff, at: number, held: number[], other: number) => {
    if (!xs.length) return 0
    const lo = xs[0]
    const hi = xs[xs.length - 1]
    const stay = free[hand] === -Infinity ? 0 : Math.exp(-Math.max(0, at - free[hand]) / (4 * divisions))
    const near = last[hand].map((p) => HOME[hand] + (p - HOME[hand]) * stay)
    let c = 0
    for (const x of xs) c += Math.min(...near.map((p) => Math.abs(x - p)))
    if (hi - lo > 12) c += (hi - lo - 12) * 3
    if (xs.length > 5) c += (xs.length - 5) * 8
    c += hand === 1 ? Math.max(0, 60 - lo) * 0.5 : Math.max(0, hi - 60) * 0.5
    c += 4 * xs.filter((x) => (hand === 1 ? x < other : x > other)).length
    if (held.length) {
      const reach = Math.max(hi, ...held) - Math.min(lo, ...held)
      if (reach > 15) c += reach - 15
    }
    return c
  }

  for (let i = 0; i < notes.length; ) {
    const at = notes[i].start
    let j = i
    while (j < notes.length && notes[j].start === at) j++
    sounding = sounding.filter((s) => s.end > at)
    const heldR = sounding.filter((s) => s.staff === 1).map((s) => s.pitch)
    const heldL = sounding.filter((s) => s.staff === 2).map((s) => s.pitch)
    const pitches = notes.slice(i, j).map((n) => n.pitch)
    let best = 0
    let bestCost = Infinity
    for (let s = 0; s <= pitches.length; s++) {
      const c = cost(pitches.slice(s), 1, at, heldR, heldL.length ? Math.max(...heldL) : -Infinity) +
        cost(pitches.slice(0, s), 2, at, heldL, heldR.length ? Math.min(...heldR) : Infinity)
      if (c < bestCost - 1e-9) {
        best = s
        bestCost = c
      }
    }
    for (const hand of [1, 2] as const) {
      const idx = hand === 1 ? [...Array(j - i - best).keys()].map((k) => i + best + k) : [...Array(best).keys()].map((k) => i + k)
      if (!idx.length) continue
      last[hand] = idx.map((k) => notes[k].pitch)
      free[hand] = Math.max(...idx.map((k) => notes[k].end))
      for (const k of idx) {
        staff[k] = hand
        sounding.push({ pitch: notes[k].pitch, end: notes[k].end, staff: hand })
      }
    }
    i = j
  }
  return staff
}

// --- Voices -------------------------------------------------------------------------------------------------------

/**
 * One staff's notes in one or two voices, with lengths that read well. A chord held well past the notes that follow
 * it, all of them above it or all below, becomes its own voice for as long as it is held (the lower voice when it is
 * underneath); anything else is a single voice whose notes end where the next begins. Small gaps before the next
 * note are closed. Notes must be sorted by start, then pitch; returns each note's voice and end, and the stretches
 * where the second voice is in use.
 */
export function voicesFor(notes: Array<{ pitch: number; start: number; end: number }>, divisions: number): { voice: Array<1 | 2>; end: number[]; spans: Array<[number, number]> } {
  const voice: Array<1 | 2> = new Array(notes.length).fill(1)
  const end = notes.map((n) => n.end)
  const spans: Array<[number, number]> = []
  const groups: number[][] = []
  notes.forEach((n, i) => {
    if (groups.length && notes[groups[groups.length - 1][0]].start === n.start) groups[groups.length - 1].push(i)
    else groups.push([i])
  })
  const startOf = (g: number) => notes[groups[g][0]].start

  for (let g = 0; g < groups.length - 1; ) {
    const at = startOf(g)
    const next = startOf(g + 1)
    const held = groups[g].filter((i) => end[i] - next >= Math.max(divisions / 2, next - at))
    if (held.length) {
      const until = Math.min(...held.map((i) => end[i]))
      const movers = groups[g].filter((i) => !held.includes(i))
      let h = g + 1
      for (; h < groups.length && startOf(h) < until; h++) movers.push(...groups[h])
      const heldPitches = held.map((i) => notes[i].pitch)
      const moving = movers.map((i) => notes[i].pitch)
      const heldVoice = Math.min(...moving) > Math.max(...heldPitches) ? 2 : Math.max(...moving) < Math.min(...heldPitches) ? 1 : 0
      if (heldVoice) {
        for (const i of held) {
          voice[i] = heldVoice
          end[i] = until
        }
        for (const i of movers) {
          voice[i] = heldVoice === 1 ? 2 : 1
          if (heldVoice === 1) end[i] = Math.min(end[i], until)
        }
        spans.push([at, until])
        g = h
        continue
      }
    }
    g++
  }

  for (const v of [1, 2] as const) {
    const chords: number[][] = []
    notes.forEach((n, i) => {
      if (voice[i] !== v) return
      if (chords.length && notes[chords[chords.length - 1][0]].start === n.start) chords[chords.length - 1].push(i)
      else chords.push([i])
    })
    chords.forEach((chord, k) => {
      const start = notes[chord[0]].start
      let e = Math.max(...chord.map((i) => end[i]))
      const next = chords[k + 1] ? notes[chords[k + 1][0]].start : undefined
      if (next !== undefined) {
        const gap = next - e
        if (gap < 0) e = next
        else if (gap > 0 && gap <= Math.max((e - start) / 4, divisions / 4) && gap <= (next - start) / 2) e = next
      }
      if (v === 2) {
        const span = spans.find(([a, b]) => start >= a && start < b)
        if (span) e = Math.min(e, span[1])
      }
      for (const i of chord) end[i] = e
    })
  }
  return { voice, end, spans }
}

// --- Pedal --------------------------------------------------------------------------------------------------------

/**
 * Pedal marks from the pedal's moves on the grid, in time order: a press, a release, or a change where it is
 * released and pressed again at the same point. Still down at `end`: released there.
 */
export function pedalMarks(moves: Array<{ at: number; down: boolean }>, end: number): PedalMark[] {
  const marks: PedalMark[] = []
  let down = false
  for (let i = 0; i < moves.length && moves[i].at < end; ) {
    const at = moves[i].at
    let after: boolean = down
    let lifted = false
    for (; i < moves.length && moves[i].at === at; i++) {
      if (!moves[i].down && after) lifted = true
      after = moves[i].down
    }
    if (!down && after) marks.push({ at, type: 'start' })
    else if (down && !after) marks.push({ at, type: 'stop' })
    else if (down && after && lifted) marks.push({ at, type: 'change' })
    down = after
  }
  if (down) marks.push({ at: end, type: 'stop' })
  return marks
}

// --- Key and spelling ---------------------------------------------------------------------------------------------

// Krumhansl and Kessler's key profiles, from C.
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
/** Key signature of each major key by its tonic's pitch class (G♭ rather than F♯, D♭ rather than C♯). */
const MAJOR_FIFTHS = [0, -5, 2, -3, 4, -1, -6, 1, -4, 3, -2, 5]

function correlation(xs: number[], ys: number[]): number {
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length
  const my = ys.reduce((a, b) => a + b, 0) / ys.length
  let sxy = 0
  let sxx = 0
  let syy = 0
  xs.forEach((x, i) => {
    sxy += (x - mx) * (ys[i] - my)
    sxx += (x - mx) ** 2
    syy += (ys[i] - my) ** 2
  })
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0
}

/** The key whose profile best matches how long each pitch class sounds (12 weights, from C). */
export function estimateKey(weights: number[]): Key {
  let best: Key = { fifths: 0, minor: false }
  let bestScore = -Infinity
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = weights.map((_, i) => weights[(i + tonic) % 12])
    for (const minor of [false, true]) {
      const score = correlation(rotated, minor ? MINOR : MAJOR)
      if (score > bestScore + 1e-9) {
        bestScore = score
        best = { fifths: MAJOR_FIFTHS[minor ? (tonic + 3) % 12 : tonic], minor }
      }
    }
  }
  return best
}

const pcOfFifth = (k: number) => (((k * 7) % 12) + 12) % 12

/** Whether notes under a key signature sound more like its minor key than its major. */
export function isMinor(weights: number[], fifths: number): boolean {
  const from = (tonic: number) => weights.map((_, i) => weights[(i + tonic) % 12])
  const major = pcOfFifth(fifths)
  return correlation(from((major + 9) % 12), MINOR) > correlation(from(major), MAJOR)
}

/** Share of the weight that falls outside the scale of a key signature. */
export function outsideKey(weights: number[], fifths: number): number {
  const scale = new Set([-1, 0, 1, 2, 3, 4, 5].map((k) => pcOfFifth(fifths + k)))
  const total = weights.reduce((a, b) => a + b, 0)
  return total ? weights.reduce((a, w, pc) => a + (scale.has(pc) ? 0 : w), 0) / total : 0
}

const LETTERS = ['F', 'C', 'G', 'D', 'A', 'E', 'B']

/**
 * A pitch spelled for a key: each pitch class takes the spelling nearest the key on the line of fifths, so the
 * notes of the scale come out as the signature has them, and the rest as the common chromatic notes of the key
 * (in C: C♯ E♭ F♯ A♭ B♭; in A minor G♯ rather than A♭).
 */
export function spellPitch(pitch: number, key: Key): { step: string; alter: number; octave: number } {
  const lo = key.fifths - (key.minor ? 3 : 4)
  const k = lo + ((((pitch * 7) % 12) - lo) % 12 + 12) % 12
  const alter = Math.floor((k + 1) / 7)
  return { step: LETTERS[(((k + 1) % 7) + 7) % 7], alter, octave: Math.floor((pitch - alter) / 12) - 1 }
}

/** The alteration a key signature gives a letter. */
function keyAlter(step: string, fifths: number): number {
  const natural = LETTERS.indexOf(step) - 1
  return Math.floor((fifths + 5 - natural) / 7)
}

// --- Arranging ----------------------------------------------------------------------------------------------------

const GENERIC_TITLE = new RegExp(
  '^(untitled.*|(new )?(song|sequence|track|staff|part|voice|channel|instrument|seq|midi)( ?[\\d.-]+)?|' +
    '(tempo|conductor|control|system|meta|setup) ?(track|map)?|(acoustic |bright |electric |grand |upright )*(grand )?piano( ?\\d+)?|' +
    'keyboard|organ|strings|melody|accompaniment|(right|left)( hand)?|rh|lh|treble|bass|upper|lower|[\\d\\s.-]*)$',
  'i',
)

/** The piece's title: the sequence name when it is a real name, else the file's name. */
function titleOf(midi: MidiFile, fileName: string): string {
  const name = (midi.tracks[0]?.name ?? '').replace(/\.midi?$/i, '').trim()
  if (name && !GENERIC_TITLE.test(name)) return name.slice(0, 200)
  return fileName ? fileTitle(fileName) : 'MIDI file'
}

// --- Parts --------------------------------------------------------------------------------------------------------

/** General MIDI's instruments, by program, named as a part would be. */
const GM_NAMES = [
  'Piano', 'Bright Piano', 'Electric Grand', 'Honky-tonk Piano', 'Electric Piano', 'Electric Piano 2', 'Harpsichord', 'Clavinet',
  'Celesta', 'Glockenspiel', 'Music Box', 'Vibraphone', 'Marimba', 'Xylophone', 'Tubular Bells', 'Dulcimer',
  'Drawbar Organ', 'Percussive Organ', 'Rock Organ', 'Church Organ', 'Reed Organ', 'Accordion', 'Harmonica', 'Tango Accordion',
  'Nylon Guitar', 'Steel Guitar', 'Jazz Guitar', 'Electric Guitar', 'Muted Guitar', 'Overdriven Guitar', 'Distortion Guitar', 'Guitar Harmonics',
  'Acoustic Bass', 'Electric Bass', 'Picked Bass', 'Fretless Bass', 'Slap Bass', 'Slap Bass 2', 'Synth Bass', 'Synth Bass 2',
  'Violin', 'Viola', 'Cello', 'Contrabass', 'Tremolo Strings', 'Pizzicato Strings', 'Harp', 'Timpani',
  'Strings', 'Slow Strings', 'Synth Strings', 'Synth Strings 2', 'Choir', 'Voice', 'Synth Voice', 'Orchestra Hit',
  'Trumpet', 'Trombone', 'Tuba', 'Muted Trumpet', 'French Horn', 'Brass', 'Synth Brass', 'Synth Brass 2',
  'Soprano Sax', 'Alto Sax', 'Tenor Sax', 'Baritone Sax', 'Oboe', 'English Horn', 'Bassoon', 'Clarinet',
  'Piccolo', 'Flute', 'Recorder', 'Pan Flute', 'Blown Bottle', 'Shakuhachi', 'Whistle', 'Ocarina',
  'Square Lead', 'Saw Lead', 'Calliope Lead', 'Chiff Lead', 'Charang Lead', 'Voice Lead', 'Fifths Lead', 'Bass Lead',
  'New Age Pad', 'Warm Pad', 'Polysynth Pad', 'Choir Pad', 'Bowed Pad', 'Metallic Pad', 'Halo Pad', 'Sweep Pad',
  'Rain', 'Soundtrack', 'Crystal', 'Atmosphere', 'Brightness', 'Goblins', 'Echoes', 'Sci-fi',
  'Sitar', 'Banjo', 'Shamisen', 'Koto', 'Kalimba', 'Bagpipe', 'Fiddle', 'Shanai',
  'Tinkle Bell', 'Agogo', 'Steel Drums', 'Woodblock', 'Taiko Drum', 'Melodic Tom', 'Synth Drum', 'Reverse Cymbal',
  'Guitar Fret Noise', 'Breath Noise', 'Seashore', 'Bird Tweet', 'Telephone Ring', 'Helicopter', 'Applause', 'Gunshot',
]

/** Most parts a score gets: Étude plays each on a MIDI channel of its own, apart from drums and the player's notes. */
export const MAX_PARTS = 14
/** Track names that say nothing about the instrument. */
const GENERIC_PART = /^(untitled.*|(new )?(track|seq|sequence|channel|part|staff|midi|instrument|inst)( ?[\d.:-]+)?|[\d\s.:-]*)$/i
/** Acoustic and electric grands, which are read together as one piano. */
const isPiano = (program: number) => program < 4
/** Instruments read from a grand staff: pianos and other keyboards, and organs. */
const isKeyboard = (program: number) => program < 8 || (program >= 16 && program < 24)

/** Notes in both clefs, as a part that needs a grand staff has. */
function spansBoth(pitches: number[]): boolean {
  const low = pitches.filter((p) => p < 57).length
  const high = pitches.filter((p) => p > 64).length
  return low >= pitches.length * 0.2 && high >= pitches.length * 0.2 && Math.max(...pitches) - Math.min(...pitches) > 24
}

/** A part of the score: the streams (track × 16 + channel) it plays, its name and sound, and its staves. */
export interface PartGroup {
  name: string
  program: number
  streams: number[]
  /** A grand staff, its notes split between the hands. */
  grand: boolean
}

/** The program a stream plays: its own last change by its first note, else its channel's from another track, else a later one. */
function programOf(midi: MidiFile, track: number, channel: number, tick: number): number {
  let own: number | null = null
  let shared: number | null = null
  let later: number | null = null
  for (const p of midi.programs) {
    if (p.channel !== channel) continue
    if (p.tick > tick) later ??= p.program
    else if (p.track === track) own = p.program
    else shared = p.program
  }
  return own ?? shared ?? later ?? 0
}

/**
 * The score's parts, in the file's track order. The pianos (and notes with no program at all) are one part on a
 * grand staff, as a pianist reads them. Every other instrument is a part of its own, named by its track when the
 * track holds only it, else by its General MIDI name; on a grand staff if it is a keyboard or plays in both clefs,
 * else on one staff. A channel that only doubles another, note for note, is left out. Past MAX_PARTS, the
 * smallest parts join the part nearest them in pitch. Parts left with the same name are numbered.
 */
export function groupParts(midi: MidiFile, notes: Array<{ stream: number; pitch: number; on: number }>): PartGroup[] {
  // Each stream's notes, and when each of its keys goes down (in order, as the notes come sorted by start).
  type Onsets = Map<number, number[]>
  type Stream = { first: number; pitches: number[]; onsets: Onsets }
  const streams = new Map<number, Stream>()
  for (const n of notes) {
    const s: Stream = streams.get(n.stream) ?? { first: n.on, pitches: [], onsets: new Map() }
    s.pitches.push(n.pitch)
    const ons = s.onsets.get(n.pitch)
    if (ons) ons.push(n.on)
    else s.onsets.set(n.pitch, [n.on])
    streams.set(n.stream, s)
  }
  const perTrack = new Map<number, number>()
  for (const stream of streams.keys()) perTrack.set(stream >> 4, (perTrack.get(stream >> 4) ?? 0) + 1)
  const info = [...streams.entries()].sort(([a], [b]) => a - b).map(([stream, s]) => {
    const track = stream >> 4
    const program = programOf(midi, track, stream & 15, s.first)
    const named = [midi.tracks[track]?.name, midi.tracks[track]?.instrument].map((t) => (t ?? '').trim()).find((t) => t && !GENERIC_PART.test(t))
    return { stream, program, name: (perTrack.get(track) === 1 && named?.slice(0, 60)) || GM_NAMES[program], pitches: s.pitches, onsets: s.onsets }
  })
  // About as many notes, nine in ten of them the same keys within a thirty-second of each other: a doubling, often
  // played a few ticks late to thicken the sound.
  const near = midi.ppq / 8
  const doubles = (a: { pitches: number[]; onsets: Onsets }, b: { pitches: number[]; onsets: Onsets }) => {
    const most = Math.max(a.pitches.length, b.pitches.length)
    if (Math.min(a.pitches.length, b.pitches.length) < most * 0.9) return false
    let same = 0
    for (const [pitch, ons] of a.onsets) {
      const other = b.onsets.get(pitch) ?? []
      let j = 0
      for (const on of ons) {
        while (j < other.length && other[j] < on - near) j++
        if (j < other.length && other[j] <= on + near) {
          same++
          j++
        }
      }
    }
    return same >= most * 0.9
  }

  type Group = PartGroup & { pitches: number[]; onsets: Onsets }
  const groups: Group[] = []
  const pianos = info.filter((s) => isPiano(s.program))
  if (pianos.length) {
    const main = pianos.reduce((a, b) => (b.pitches.length > a.pitches.length ? b : a))
    groups.push({
      name: pianos.length === 1 && info.length > 1 ? main.name : 'Piano',
      program: main.program,
      streams: pianos.map((s) => s.stream),
      grand: true,
      pitches: pianos.flatMap((s) => s.pitches),
      onsets: main.onsets,
    })
  }
  for (const s of info) {
    if (isPiano(s.program)) continue
    if (groups.some((g) => doubles(g, s))) continue
    groups.push({ name: s.name, program: s.program, streams: [s.stream], grand: isKeyboard(s.program) || spansBoth(s.pitches), pitches: s.pitches, onsets: s.onsets })
  }
  while (groups.length > MAX_PARTS) {
    const smallest = groups.reduce((a, b) => (b.pitches.length < a.pitches.length ? b : a))
    groups.splice(groups.indexOf(smallest), 1)
    const m = median(smallest.pitches)
    const into = groups.reduce((a, b) => (Math.abs(median(b.pitches) - m) < Math.abs(median(a.pitches) - m) ? b : a))
    into.streams.push(...smallest.streams)
    into.pitches.push(...smallest.pitches)
    into.grand ||= spansBoth(into.pitches)
  }
  groups.sort((a, b) => Math.min(...a.streams) - Math.min(...b.streams))
  const total = new Map<string, number>()
  for (const g of groups) total.set(g.name, (total.get(g.name) ?? 0) + 1)
  const seen = new Map<string, number>()
  return groups.map((g) => {
    const n = (seen.get(g.name) ?? 0) + 1
    seen.set(g.name, n)
    return { name: (total.get(g.name) ?? 0) > 1 ? `${g.name} ${n}` : g.name, program: g.program, streams: g.streams, grand: g.grand }
  })
}

/** Positions are first worked out in 96ths of a quarter, where every grid and every bar lands on a whole number. */
const FINE = 96

/** Reads the MIDI file and lays it out on bars, staves and voices. */
export function arrangeMidi(midi: MidiFile, fileName = ''): Arrangement {
  const pitched = midi.notes.filter((n) => n.channel !== 9)
  if (!pitched.length) throw new MidiError(midi.notes.length ? 'it has only drums, no notes to read' : 'it has no notes')
  const quarters = (tick: number) => tick / midi.ppq

  // Bars over the whole file, dropping any empty ones before the first note.
  const meters: MeterChange[] = midi.meters
    .filter((m) => m.unit >= 1 && m.unit <= 32)
    .map((m) => ({ q: quarters(m.tick), count: m.count, unit: m.unit }))
  const firstQ = quarters(pitched[0].on)
  let lastQ = 0
  for (const n of pitched) lastQ = Math.max(lastQ, Math.min(quarters(n.off), quarters(n.on) + LONGEST))
  let barsQ: Array<{ start: number; length: number; count: number; unit: number; pickup?: boolean }> = barsFrom(meters, lastQ)
  const first = Math.max(0, barsQ.findIndex((b) => b.start + b.length > firstQ + 0.125))
  const origin = barsQ[first].start
  barsQ = barsQ.slice(first).map((b) => ({ ...b, start: b.start - origin }))
  if (barsQ.length > MAX_BARS) throw new MidiError(`it is too long to show as a score (over ${MAX_BARS} bars)`)
  const at = (tick: number) => quarters(tick) - origin
  const fine = (q: number) => Math.round(q * FINE)

  // A file in one meter that starts on its first note may have left a pickup out of its bars (a few bars of music
  // are needed to tell).
  const meter = meters[0] ?? { count: 4, unit: 4 }
  const length = (meter.count * 4) / meter.unit
  if (meters.every((m) => m.count === meter.count && m.unit === meter.unit) && Math.abs(at(pitched[0].on)) < 0.06 && lastQ - origin >= 4 * length) {
    const compound = meter.unit >= 8 && meter.count % 3 === 0 && meter.count > 3
    const p = pickupOf(pitched.map((n) => ({ q: at(n.on), length: quarters(n.off - n.on) })), length, compound ? 1.5 : 4 / meter.unit)
    if (p) {
      const after = barsFrom([{ q: 0, count: meter.count, unit: meter.unit }], lastQ - origin - p).map((b) => ({ ...b, start: b.start + p }))
      barsQ = [{ start: 0, length: p, count: meter.count, unit: meter.unit, pickup: true }, ...after]
    }
  }

  // A slot per quarter note of each bar, or per eighth in x/8. Triplet eighths (or sixteenths) in x/4 and x/2, and
  // triplet sixteenths in x/8, each within one whole slot. A pickup's slots count back from the barline after it.
  const slotsQ: Array<{ start: number; length: number; triplets: number[] }> = []
  for (const bar of barsQ) {
    const size = Math.min(1, 4 / bar.unit)
    const lead = bar.pickup ? bar.length % size : 0
    for (let k = 0; k < bar.length - 1e-9; k = k ? k + size : lead || size) {
      const length = Math.min(k ? size : lead || size, bar.length - k)
      slotsQ.push({ start: bar.start + k, length, triplets: length < size ? [] : bar.unit <= 4 ? [3, 6] : bar.unit === 8 ? [6] : [] })
    }
  }
  const slotOf = (q: number) => lastAtOrBefore(slotsQ, q)
  const gridsFor = (onsets: number[]) => {
    const within: number[][] = slotsQ.map(() => [])
    for (const q of onsets) within[slotOf(q)].push(q - slotsQ[slotOf(q)].start)
    return slotsQ.map((s, i) => chooseGrid(within[i], s.triplets, feel))
  }
  const snap = (q: number, grids: number[], forEnd: boolean) => {
    const i = slotOf(q)
    const grid = forEnd ? endGrid(grids[i]) : grids[i]
    return fine(slotsQ[i].start) + Math.round((q - slotsQ[i].start) * grid) * (FINE / grid)
  }
  const ons = pitched.map((n) => at(n.on))
  const feel = feelOf(ons.filter((q) => slotsQ[slotOf(q)].triplets.includes(3)).map((q) => q - slotsQ[slotOf(q)].start))

  // Notes on a grid. The same key cannot sound twice: a repeat ends the note before it.
  type Raw = { pitch: number; on: number; off: number; start: number; end: number; stream: number }
  const place = (list: Raw[], grids: number[]): Raw[] => {
    for (const n of list) {
      n.start = Math.max(0, snap(n.on, grids, false))
      n.end = snap(n.off, grids, true)
      if (n.end <= n.start) n.end = n.start + FINE / grids[slotOf(n.start / FINE)]
    }
    list.sort((a, b) => a.start - b.start || a.pitch - b.pitch || b.end - a.end)
    const kept = list.filter((n, i) => i === 0 || n.start !== list[i - 1].start || n.pitch !== list[i - 1].pitch)
    const lastOf = new Map<number, Raw>()
    for (const n of kept) {
      const before = lastOf.get(n.pitch)
      if (before && before.end > n.start) before.end = n.start
      lastOf.set(n.pitch, n)
    }
    return kept
  }
  const all: Raw[] = pitched.map((n, i) => ({ pitch: n.pitch, on: ons[i], off: Math.min(at(n.off), ons[i] + LONGEST), start: 0, end: 0, stream: n.track * 16 + n.channel }))
  const groups = groupParts(midi, pitched.map((n) => ({ stream: n.track * 16 + n.channel, pitch: n.pitch, on: n.on })))

  // Each part on grids of its own. A grand staff's notes go to the hands: two streams that are plainly the hands keep
  // their parts, else the notes, on one grid for now, are split by hand position. Then each staff gets its own grid,
  // so triplets in one hand can sit over eighths in the other.
  const laid = groups.map((group) => {
    const own = all.filter((n) => group.streams.includes(n.stream))
    const shared = gridsFor(own.map((n) => n.on))
    const merged = place(own.map((n) => ({ ...n })), shared)
    let staffOf: Staff[] = merged.map((): Staff => 1)
    if (group.grand) {
      const names = new Map<number, string>()
      for (const n of merged) if (!names.has(n.stream)) names.set(n.stream, `${midi.tracks[n.stream >> 4]?.name ?? ''} ${midi.tracks[n.stream >> 4]?.instrument ?? ''}`)
      const byStream = handStreams(merged, names)
      staffOf = byStream ? merged.map((n) => byStream.get(n.stream)!) : splitHands(merged, FINE)
    }
    const notes: PlacedNote[] = []
    const spans: Record<Staff, Array<[number, number]>> = { 1: [], 2: [] }
    const grids: Record<Staff, number[]> = { 1: shared, 2: shared }
    for (const staff of group.grand ? ([1, 2] as const) : ([1] as const)) {
      const mine = merged.filter((_, i) => staffOf[i] === staff).map((n) => ({ ...n }))
      grids[staff] = gridsFor(mine.map((n) => n.on))
      const placed = place(mine, grids[staff])
      const v = voicesFor(placed, FINE)
      spans[staff] = v.spans
      placed.forEach((n, i) => notes.push({ pitch: n.pitch, start: n.start, end: v.end[i], stream: n.stream, staff, voice: v.voice[i] }))
    }
    notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    return { group, shared, grids, notes, spans }
  })
  const scoreEnd = laid.reduce((m, part) => part.notes.reduce((e, n) => Math.max(e, n.end), m), 0)
  barsQ = barsQ.filter((b) => fine(b.start) < scoreEnd)

  // Key: the file's signature, unless it is only C major (often a default) and another key fits the notes far better.
  // Files often leave the mode at major, so unless one says minor, the notes under its signature decide.
  const weigh = (from: number, to: number) => {
    const w = new Array(12).fill(0)
    for (const n of all) if (n.on >= from && n.on < to) w[n.pitch % 12] += Math.min(n.off - n.on, 4)
    return w
  }
  const weights = weigh(-Infinity, Infinity)
  const estimate = estimateKey(weights)
  const fileKeys = midi.keys.map((k, i, list) => {
    const q = at(k.tick)
    const minor = k.minor || isMinor(weigh(i ? q : -Infinity, list[i + 1] ? at(list[i + 1].tick) : Infinity), k.fifths)
    return { q, key: { fifths: k.fifths, minor } }
  })
  const keys = !fileKeys.length || (fileKeys.every((k) => k.key.fifths === 0) && outsideKey(weights, 0) - outsideKey(weights, estimate.fifths) >= 0.1)
    ? [{ q: 0, key: estimate }]
    : fileKeys

  // Tempo: each bar gets the average that keeps its length in time as the file plays it.
  const tempos = [{ q: -Infinity, us: 500000 }]
  for (const t of midi.tempos) {
    const q = at(t.tick)
    if (q <= 0) tempos[0].us = t.usPerQuarter
    else tempos.push({ q, us: t.usPerQuarter })
  }
  const seconds = (a: number, b: number) => {
    let s = 0
    tempos.forEach((t, i) => {
      const lo = Math.max(a, t.q)
      const hi = Math.min(b, tempos[i + 1]?.q ?? Infinity)
      if (hi > lo) s += ((hi - lo) * t.us) / 1e6
    })
    return s
  }

  const bars: PlacedBar[] = barsQ.map((b) => {
    let key = keys[0].key
    for (const k of keys) if (k.q <= b.start + 0.5) key = k.key
    const tempo = Math.round(((b.length * 60) / seconds(b.start, b.start + b.length)) * 100) / 100
    return { start: fine(b.start), length: fine(b.length), count: b.count, unit: b.unit, key, tempo, ...(b.pickup ? { pickup: true } : {}) }
  })
  const end = bars[bars.length - 1].start + bars[bars.length - 1].length

  // Pedal, on a grand staff: down while any channel of its notes holds it (from whichever track). A lift and press
  // within a sixteenth reads as a change.
  const pedals = laid.map((part): PedalMark[] => {
    if (!part.group.grand) return []
    const channels = new Set(part.group.streams.map((stream) => stream & 15))
    const state = new Map<number, boolean>()
    const moves: Array<{ q: number; down: boolean }> = []
    for (const p of midi.pedal) {
      if (!channels.has(p.channel)) continue
      const was = [...state.values()].some(Boolean)
      state.set(p.channel, p.down)
      const now = [...state.values()].some(Boolean)
      if (now !== was) moves.push({ q: Math.max(0, at(p.tick)), down: now })
    }
    for (let i = 1; i < moves.length; i++) if (moves[i].down && !moves[i - 1].down && moves[i].q - moves[i - 1].q <= 0.25) moves[i].q = moves[i - 1].q
    return pedalMarks(moves.map((m) => ({ at: snap(m.q, part.shared, true), down: m.down })), end)
  })

  // In as few divisions of the quarter as the positions allow. Every part has the same slots, on its own grids.
  const slotsOf = (grids: number[]): Slot[] => slotsQ.map((s, i) => ({ start: fine(s.start), length: fine(s.length), grid: grids[i] })).filter((s) => s.start < end)
  const shape = slotsOf(laid[0].grids[1])
  let unit = FINE
  for (const x of [
    ...laid.flatMap((part) => part.notes.flatMap((n) => [n.start, n.end])), ...bars.flatMap((b) => [b.start, b.length]),
    ...pedals.flat().map((p) => p.at), ...shape.map((s) => s.length), ...shape.map((s) => s.start),
  ]) unit = gcd(unit, x)
  const scale = <T extends { start: number }>(xs: T[], keys: Array<keyof T>) => xs.map((x) => {
    const y = { ...x }
    for (const k of keys) (y[k] as number) = (x[k] as number) / unit
    return y
  })
  const clef = (notes: PlacedNote[], staff: Staff, treble: (m: number) => boolean) => {
    const m = median(notes.filter((n) => n.staff === staff).map((n) => n.pitch))
    return Number.isNaN(m) ? (staff === 1 ? 'G' : 'F') : treble(m) ? 'G' : 'F'
  }
  const parts = laid.map((part, i): ArrangedPart => {
    const grand = part.group.grand
    return {
      name: part.group.name,
      program: part.group.program,
      staves: grand ? 2 : 1,
      slots: { 1: scale(slotsOf(part.grids[1]), ['start', 'length']), 2: grand ? scale(slotsOf(part.grids[2]), ['start', 'length']) : [] },
      notes: scale(part.notes, ['start', 'end']),
      spans: { 1: part.spans[1].map(([a, b]) => [a / unit, b / unit]), 2: part.spans[2].map(([a, b]) => [a / unit, b / unit]) },
      pedal: pedals[i].map((p) => ({ ...p, at: p.at / unit })),
      // One staff reads in treble from G3 up.
      clefs: grand ? { 1: clef(part.notes, 1, (m) => m >= 57), 2: clef(part.notes, 2, (m) => m >= 60) } : { 1: clef(part.notes, 1, (m) => m >= 55), 2: 'F' },
    }
  })
  return {
    title: titleOf(midi, fileName),
    divisions: FINE / unit,
    bars: scale(bars, ['start', 'length']),
    parts,
  }
}

// --- Writing MusicXML ---------------------------------------------------------------------------------------------

interface Value {
  units: number
  type: string
  dots: number
  /** A triplet value: three in the time of two. */
  tuplet: boolean
}

// Note values in quarters, longest first. Triplet values are three to a quarter (or six, for sixteenths).
const NORMAL: Array<[number, string, number]> = [
  [6, 'whole', 1], [4, 'whole', 0], [3, 'half', 1], [2, 'half', 0], [1.5, 'quarter', 1], [1, 'quarter', 0],
  [0.75, 'eighth', 1], [0.5, 'eighth', 0], [0.375, '16th', 1], [0.25, '16th', 0], [0.125, '32nd', 0],
]
const TRIPLET: Array<[number, string, number]> = [[2 / 3, 'quarter', 0], [1 / 2, 'eighth', 1], [1 / 3, 'eighth', 0], [1 / 6, '16th', 0]]

interface Meter extends PlacedBar {
  beat: number
  compound: boolean
  /** The middle of a four-beat bar, which a note starting later than the downbeat should not hide. */
  middle: number | null
  /** Length of a group of beamed notes. */
  beam: number
  /** Where the bar starts within a full one: a pickup is the end of a bar. */
  offset: number
}

function meterOf(bar: PlacedBar, divisions: number): Meter {
  const compound = bar.unit >= 8 && bar.count % 3 === 0 && bar.count > 3
  const unit = (4 / bar.unit) * divisions
  const beat = compound ? 3 * unit : unit
  const full = bar.count * unit
  return {
    ...bar,
    beat,
    compound,
    offset: bar.pickup ? Math.max(0, full - bar.length) : 0,
    middle: full / beat === 4 && bar.length === full ? full / 2 : null,
    beam: compound ? beat : bar.unit >= 8 ? (bar.count === 3 ? full : divisions) : beat,
  }
}

interface Piece {
  start: number
  value: Value
  /** Empty for a rest. */
  pitches: number[]
  /** Silence in a second voice that is not in use: no rest is drawn. */
  space: boolean
  /** A whole bar's rest. */
  whole: boolean
  tieStop: boolean
  tieStart: boolean
  accidentals: Array<string | null>
  beam?: 'begin' | 'continue' | 'end'
  tuplet?: 'start' | 'stop'
  /** Notes in the tuplet: 3 (in the time of 2), or 6 (in the time of 4) for sixteenths across a quarter. */
  ratio?: number
}

const slotAt = (slots: Slot[], u: number) => slots[lastAtOrBefore(slots, u)]

class Writer {
  readonly normal: Value[]
  readonly triplet: Value[]
  readonly arr: Arrangement

  constructor(arr: Arrangement) {
    this.arr = arr
    const table = (list: Array<[number, string, number]>, tuplet: boolean) =>
      list
        .map(([q, type, dots]) => ({ units: q * arr.divisions, type, dots, tuplet }))
        .filter((v) => Math.abs(v.units - Math.round(v.units)) < 1e-9)
        .map((v) => ({ ...v, units: Math.round(v.units) }))
    this.normal = table(NORMAL, false)
    this.triplet = table(TRIPLET, true)
  }

  /** Ends strictly inside a triplet slot, which only triplet values may do. */
  private endsInTriplet(u: number, slots: Slot[]): boolean {
    const s = slotAt(slots, u)
    return isTriplet(s.grid) && u > s.start && u < s.start + s.length
  }

  /**
   * The next written value from `pos` towards `end`. Notes show the beat: one starting off the beat runs only to the
   * next beat (except a one-beat note on the half beat, the common syncopation), and in four-beat bars only a note
   * from the downbeat (or a half note from beat two) crosses the middle. Rests also fall on multiples of their own
   * length. Triplet slots are written as triplets unless a value covers them whole.
   */
  nextValue(pos: number, end: number, rest: boolean, bar: Meter, slots: Slot[]): Value {
    const rel = pos - bar.start + bar.offset
    const room = Math.min(end, bar.start + bar.length) - pos
    const slot = slotAt(slots, pos)
    const smallest = (list: Value[]) => {
      const v = list[list.length - 1]
      return v.units <= room ? v : { ...v, units: room }
    }
    if (isTriplet(slot.grid) && !(pos === slot.start && room >= slot.length)) {
      const inSlot = Math.min(room, slot.start + slot.length - pos)
      const into = pos - slot.start
      return this.triplet.find((v) => v.units <= inSlot && (!rest || into % v.units === 0)) ?? smallest(this.triplet)
    }
    const fits = (v: Value) => v.units <= room && !this.endsInTriplet(pos + v.units, slots) && (!isTriplet(slot.grid) || v.units >= slot.length)
    const crossesMiddle = (v: Value) => bar.middle !== null && rel < bar.middle && rel + v.units > bar.middle
    const beatRel = rel % bar.beat
    if (beatRel === 0) {
      const v = this.normal.find((v) => fits(v) && (rest
        ? (v.dots === 0 || (bar.compound && v.units % bar.beat === 0)) && rel % v.units === 0 && !crossesMiddle(v)
        : (!bar.compound || v.units <= bar.beat || v.units % bar.beat === 0) &&
          (!crossesMiddle(v) || rel === 0 || (v.units === 2 * bar.beat && pos + v.units === end))))
      return v ?? smallest(this.normal)
    }
    if (!rest && !bar.compound && beatRel * 2 === bar.beat && end - pos === bar.beat) {
      const syncopation = this.normal.find((v) => v.units === bar.beat)
      if (syncopation && fits(syncopation) && !crossesMiddle(syncopation)) return syncopation
    }
    const toBeat = bar.beat - beatRel
    const v = this.normal.find((v) => fits(v) && v.units <= toBeat && (!rest || (v.dots === 0 && beatRel % v.units === 0)))
    return v ?? smallest(this.normal)
  }

  /** A voice's pieces in one bar: its chords cut into written values, and the silences between as rests or spaces. */
  voiceBar(chords: Array<{ start: number; end: number; pitches: number[] }>, bar: Meter, slots: Slot[], spans: Array<[number, number]> | null): Piece[] {
    const barEnd = bar.start + bar.length
    const inBar = chords.filter((c) => c.end > bar.start && c.start < barEnd)
    const pieces: Piece[] = []
    if (!inBar.length) {
      if (spans) return pieces
      return [{ start: bar.start, value: { units: bar.length, type: 'whole', dots: 0, tuplet: false }, pitches: [], space: false, whole: true, tieStop: false, tieStart: false, accidentals: [] }]
    }
    const run = (from: number, to: number, pitches: number[], space: boolean, tieIn: boolean, tieOut: boolean) => {
      for (let pos = from; pos < to; ) {
        const value = this.nextValue(pos, to, !pitches.length, bar, slots)
        const note = pitches.length > 0
        pieces.push({
          start: pos,
          value,
          pitches,
          space: space && !value.tuplet,
          whole: false,
          tieStop: note && (pos > from || tieIn),
          tieStart: note && (pos + value.units < to || tieOut),
          accidentals: [],
        })
        pos += value.units
      }
    }
    const silence = (from: number, to: number) => {
      if (!spans) return run(from, to, [], false, false, false)
      // The second voice rests where it is in use and is left blank elsewhere.
      const cuts = [from, to, ...spans.flat().filter((x) => x > from && x < to)].sort((a, b) => a - b)
      for (let i = 0; i < cuts.length - 1; i++) {
        if (cuts[i + 1] <= cuts[i]) continue
        const used = spans.some(([a, b]) => cuts[i] >= a && cuts[i] < b)
        run(cuts[i], cuts[i + 1], [], !used, false, false)
      }
    }
    let pos = bar.start
    for (const c of inBar) {
      const from = Math.max(c.start, pos)
      const to = Math.min(c.end, barEnd)
      if (to <= from) continue
      if (from > pos) silence(pos, from)
      run(from, to, c.pitches, false, c.start < bar.start, c.end > barEnd)
      pos = to
    }
    if (pos < barEnd) silence(pos, barEnd)
    markBeamsAndTuplets(pieces, bar, slots, this.arr.divisions)
    return pieces
  }
}

/** Beams eighths and shorter within each beat group, and brackets each triplet quarter. */
function markBeamsAndTuplets(pieces: Piece[], bar: Meter, slots: Slot[], divisions: number): void {
  let group: Piece[] = []
  let key = ''
  const flush = () => {
    if (group.length > 1) group.forEach((p, i) => (p.beam = i === 0 ? 'begin' : i === group.length - 1 ? 'end' : 'continue'))
    group = []
  }
  for (const p of pieces) {
    const beamable = p.pitches.length > 0 && (p.value.type === 'eighth' || p.value.type === '16th' || p.value.type === '32nd')
    const k = p.value.tuplet ? `t${slotAt(slots, p.start).start}` : `b${Math.floor((p.start - bar.start + bar.offset) / bar.beam)}`
    if (!beamable || k !== key) flush()
    key = k
    if (beamable) group.push(p)
  }
  flush()
  const bySlot = new Map<number, Piece[]>()
  for (const p of pieces) {
    if (!p.value.tuplet) continue
    const s = slotAt(slots, p.start).start
    bySlot.set(s, [...(bySlot.get(s) ?? []), p])
  }
  for (const [start, list] of bySlot) {
    list[0].tuplet = 'start'
    list[list.length - 1].tuplet = 'stop'
    // Sixteenths across a whole quarter are a sextuplet; anything else is a triplet.
    const slot = slotAt(slots, start)
    const third = slot.length / 3
    const ratio = slot.length / divisions === 1 && list.some((p) => p.value.units % third !== 0) ? 6 : 3
    for (const p of list) p.ratio = ratio
  }
}

/** Accidentals for one staff's bar, all voices together: shown where a note differs from the key or an earlier note on its line. */
function markAccidentals(pieces: Piece[], key: Key): void {
  const line = new Map<string, number | 'shown'>()
  const notes = pieces.filter((p) => p.pitches.length).sort((a, b) => a.start - b.start)
  for (const p of notes) {
    p.accidentals = p.pitches.map((pitch) => {
      const { step, alter, octave } = spellPitch(pitch, key)
      const id = step + octave
      const current = line.get(id) ?? keyAlter(step, key.fifths)
      // A note tied over the barline needs no sign, but the next note on its line then shows one either way.
      if (p.tieStop) {
        if (!line.has(id) && alter !== current) line.set(id, 'shown')
        return null
      }
      line.set(id, alter)
      if (current === alter) return null
      return ACCIDENTALS[alter] ?? null
    })
  }
}

const ACCIDENTALS: Record<number, string> = { [-2]: 'flat-flat', [-1]: 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp' }
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function noteXml(p: Piece, voice: number, staff: Staff, key: Key): string {
  const ratio = p.ratio ?? 3
  const time = p.value.tuplet ? `<time-modification><actual-notes>${ratio}</actual-notes><normal-notes>${(ratio * 2) / 3}</normal-notes></time-modification>` : ''
  const type = p.whole ? '' : `<type>${p.value.type}</type>${'<dot/>'.repeat(p.value.dots)}`
  if (!p.pitches.length) {
    const tuplet = p.tuplet ? `<notations><tuplet type="${p.tuplet}"/></notations>` : ''
    return `<note><rest${p.whole ? ' measure="yes"' : ''}/><duration>${p.value.units}</duration><voice>${voice}</voice>${type}${time}<staff>${staff}</staff>${tuplet}</note>`
  }
  return p.pitches.map((pitch, i) => {
    const { step, alter, octave } = spellPitch(pitch, key)
    const ties = (p.tieStop ? '<tie type="stop"/>' : '') + (p.tieStart ? '<tie type="start"/>' : '')
    const tied = (p.tieStop ? '<tied type="stop"/>' : '') + (p.tieStart ? '<tied type="start"/>' : '')
    const notations = tied + (i === 0 && p.tuplet ? `<tuplet type="${p.tuplet}"/>` : '')
    return '<note>' + (i ? '<chord/>' : '') +
      `<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch>` +
      `<duration>${p.value.units}</duration>${ties}<voice>${voice}</voice>${type}` +
      (p.accidentals[i] ? `<accidental>${p.accidentals[i]}</accidental>` : '') + time + `<staff>${staff}</staff>` +
      (i === 0 && p.beam ? `<beam number="1">${p.beam}</beam>` : '') +
      (notations ? `<notations>${notations}</notations>` : '') + '</note>'
  }).join('')
}

const CLEF = { G: '<sign>G</sign><line>2</line>', F: '<sign>F</sign><line>4</line>' }
const VOICES: Record<Staff, [number, number]> = { 1: [1, 2], 2: [5, 6] }

function metronome(bar: Meter): string {
  const [unit, dot, perMinute]: [string, boolean, number] = bar.compound
    ? ['quarter', true, bar.tempo / 1.5]
    : bar.unit === 2 ? ['half', false, bar.tempo / 2] : ['quarter', false, bar.tempo]
  return `<direction placement="above"><direction-type><metronome><beat-unit>${unit}</beat-unit>${dot ? '<beat-unit-dot/>' : ''}` +
    `<per-minute>${Math.round(perMinute)}</per-minute></metronome></direction-type><staff>1</staff><sound tempo="${bar.tempo}"/></direction>`
}

/** One part's bars: its staves' voices, and in the first part the tempo; key and meter are the same in every part. */
function partMeasures(arr: Arrangement, part: ArrangedPart, w: Writer, meters: Meter[], tempos: string[] | null): string[] {
  const chords: Record<Staff, [Array<{ start: number; end: number; pitches: number[] }>, Array<{ start: number; end: number; pitches: number[] }>]> = { 1: [[], []], 2: [[], []] }
  for (const n of part.notes) {
    const list = chords[n.staff][n.voice - 1]
    const last = list[list.length - 1]
    if (last && last.start === n.start) last.pitches.push(n.pitch)
    else list.push({ start: n.start, end: n.end, pitches: [n.pitch] })
  }
  const staves: Staff[] = part.staves === 2 ? [1, 2] : [1]
  const scoreEnd = arr.bars[arr.bars.length - 1].start + arr.bars[arr.bars.length - 1].length

  return meters.map((bar, index) => {
    const prev = meters[index - 1]
    const out: string[] = []
    const keyXml = `<key><fifths>${bar.key.fifths}</fifths><mode>${bar.key.minor ? 'minor' : 'major'}</mode></key>`
    const timeXml = `<time><beats>${bar.count}</beats><beat-type>${bar.unit}</beat-type></time>`
    if (!prev) {
      const clefs = part.staves === 2
        ? `<staves>2</staves><clef number="1">${CLEF[part.clefs[1]]}</clef><clef number="2">${CLEF[part.clefs[2]]}</clef>`
        : `<clef>${CLEF[part.clefs[1]]}</clef>`
      out.push(`<attributes><divisions>${arr.divisions}</divisions>${keyXml}${timeXml}${clefs}</attributes>`)
    } else {
      const keyChanged = prev.key.fifths !== bar.key.fifths || prev.key.minor !== bar.key.minor
      const meterChanged = prev.count !== bar.count || prev.unit !== bar.unit
      if (keyChanged || meterChanged) out.push(`<attributes>${keyChanged ? keyXml : ''}${meterChanged ? timeXml : ''}</attributes>`)
    }
    if (tempos?.[index]) out.push(tempos[index])

    const writes: string[] = []
    for (const staff of staves) {
      const first = w.voiceBar(chords[staff][0], bar, part.slots[staff], null)
      const second = w.voiceBar(chords[staff][1], bar, part.slots[staff], part.spans[staff])
      markAccidentals([...first, ...second], bar.key)
      for (const [k, pieces] of [first, second].entries()) {
        if (!pieces.length) continue
        const voice = VOICES[staff][k]
        writes.push(pieces.map((p) => (p.space
          ? `<forward><duration>${p.value.units}</duration><voice>${voice}</voice><staff>${staff}</staff></forward>`
          : noteXml(p, voice, staff, bar.key))).join('\n'))
      }
    }
    out.push(writes.join(`\n<backup><duration>${bar.length}</duration></backup>\n`))

    // Pedal marks under the lower staff, written last: step back to each one and forward again.
    const barEnd = bar.start + bar.length
    for (const m of part.pedal) {
      if (m.at < bar.start || m.at > barEnd || (m.at === barEnd && barEnd !== scoreEnd)) continue
      const back = barEnd - m.at
      const direction = `<direction placement="below"><direction-type><pedal type="${m.type}" line="no" sign="yes"/></direction-type>` +
        `<staff>2</staff><sound damper-pedal="${m.type === 'stop' ? 'no' : 'yes'}"/></direction>`
      out.push(back ? `<backup><duration>${back}</duration></backup>${direction}<forward><duration>${back}</duration></forward>` : direction)
    }
    const number = arr.bars[0].pickup ? index : index + 1
    return `<measure number="${number}"${bar.pickup ? ' implicit="yes"' : ''}>\n${out.join('\n')}\n</measure>`
  })
}

/** The arrangement as a MusicXML score: a part for each instrument, each on a MIDI channel of its own. */
export function arrangementToMusicXml(arr: Arrangement): string {
  const w = new Writer(arr)
  const meters = arr.bars.map((b) => meterOf(b, arr.divisions))

  // Verovio plays one tempo a bar. Show a new one when it moves a tenth and settles; else only sound it.
  let shownTempo = meters[0].tempo
  let soundTempo = meters[0].tempo
  const tempos = meters.map((bar, index) => {
    if (!index) return metronome(bar)
    const next = meters[index + 1]
    if (Math.abs(bar.tempo - shownTempo) >= shownTempo * 0.1 && (!next || Math.abs(next.tempo - bar.tempo) < bar.tempo * 0.02)) {
      shownTempo = soundTempo = bar.tempo
      return metronome(bar)
    }
    if (Math.abs(bar.tempo - soundTempo) > soundTempo * 0.002) {
      soundTempo = bar.tempo
      return `<sound tempo="${bar.tempo}"/>`
    }
    return ''
  })

  // MIDI channels 1 to 16, leaving out 10, the drums.
  const channel = (i: number) => (i < 9 ? i + 1 : i + 2)
  const list = arr.parts.map((part, i) => {
    const name = escapeXml(part.name)
    return `<score-part id="P${i + 1}"><part-name>${name}</part-name><score-instrument id="P${i + 1}-I1"><instrument-name>${name}</instrument-name></score-instrument>` +
      `<midi-instrument id="P${i + 1}-I1"><midi-channel>${channel(i)}</midi-channel><midi-program>${part.program + 1}</midi-program></midi-instrument></score-part>`
  })
  const parts = arr.parts.map((part, i) => `<part id="P${i + 1}">\n${partMeasures(arr, part, w, meters, i === 0 ? tempos : null).join('\n')}\n</part>`)

  return '<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0">\n' +
    `<work><work-title>${escapeXml(arr.title)}</work-title></work>\n` +
    '<identification><encoding><software>Étude, converted from MIDI</software></encoding></identification>\n' +
    `<part-list>${list.join('\n')}</part-list>\n` +
    `${parts.join('\n')}\n</score-partwise>\n`
}

/** A MIDI file's bytes as MusicXML text, for Verovio. Throws a MidiError, worded to follow "Could not open x:", when it cannot. */
export function midiToMusicXml(data: ArrayBuffer | Uint8Array, fileName = ''): string {
  return arrangementToMusicXml(arrangeMidi(parseMidi(data), fileName))
}
