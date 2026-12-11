import type { HandNote, Slice } from './notes'
import type { Finger } from './rig'
import { HAND_SPECS, type HandSize, type HandSpec } from './spec'
import { semitoneSpans } from './spans'

/**
 * Ergonomic fingering rules, right hand (the left hand is solved as a mirrored right hand, see fingering.ts).
 *
 * Three rule sets share one engine. Two are published; the third, ETUDE, is what the app uses.
 *  - PARNCUTT: Parncutt, Sloboda, Clarke, Raekallio & Desain (1997), "An ergonomic model of keyboard
 *    fingering for melodic fragments", Music Perception 14(4). Semitone distances, the 12 rules with their
 *    published weights, and the practical span limits as a hard limit. Kept to check this engine against
 *    the paper's worked examples.
 *  - BALLIAUW: Balliauw, Herremans, Palhazi Cuervo & Sörensen (2017), "A variable neighborhood search
 *    algorithm to generate piano fingerings for polyphonic sheet music", ITOR 24(3), Table 2 and its
 *    small/medium/large span tables. Distances count an imaginary black key between E–F and B–C (an octave
 *    is 14 units), following Jacobs (2001) on the distortion of semitone distances; the practical limits are
 *    a steep cost rather than a wall; and chords are scored pair by pair (rule 14).
 *
 *  - ETUDE: Parncutt's rules with comfortable and practical span limits sized from the hand (spans.ts),
 *    Balliauw's soft practical limit (rule 13), chord
 *    rules (14), same finger around a turn (12) and repeated chords (15); Jacobs's relaxations (no
 *    weak-finger or three-four-five rules, one point per unit beyond the relaxed span for every pair); and
 *    three additions:
 *      · Time. The published rules assume legato. With free time between two slices (a rest, a released
 *        note) the rules that connect them weaken, so the hand may move across a rest, where rule-based
 *        and learned models most often disagree with pianists (Nakamura et al. 2020).
 *      · Natural spacing. A resting hand lies one finger per white key; straying from it costs a little.
 *        This gives 1-3-5 for triads and keeps five-finger tunes in position.
 *      · A heavier thumb-on-black rule in melodic lines, so scales on black keys keep the thumb on white.
 *    The weights were chosen against textbook fingerings of scales, triads, arpeggios and five-finger
 *    pieces (fingering.test.ts), not fitted to any dataset.
 */

/** [MinPrac, MinComf, MinRel, MaxRel, MaxComf, MaxPrac] per finger pair f-g (f < g), right hand. */
export type SpanTable = Record<string, [number, number, number, number, number, number]>

export const PARNCUTT_SPANS: SpanTable = {
  '1-2': [-5, -3, 1, 5, 8, 10],
  '1-3': [-4, -2, 3, 7, 10, 12],
  '1-4': [-3, -1, 5, 9, 12, 14],
  '1-5': [-1, 1, 7, 10, 13, 15],
  '2-3': [1, 1, 1, 2, 3, 5],
  '2-4': [1, 1, 3, 4, 5, 7],
  '2-5': [2, 2, 5, 6, 8, 10],
  '3-4': [1, 1, 1, 2, 2, 4],
  '3-5': [1, 1, 3, 4, 5, 7],
  '4-5': [1, 1, 1, 2, 3, 5],
}

/** Balliauw et al. (2017) Table 1 (large) and appendix Tables 9–10 (small, medium), in 14-per-octave units. */
export const BALLIAUW_SPANS: Record<'small' | 'medium' | 'large', SpanTable> = {
  large: {
    '1-2': [-10, -8, 1, 6, 9, 11],
    '1-3': [-8, -6, 3, 9, 13, 15],
    '1-4': [-6, -4, 5, 11, 14, 16],
    '1-5': [-2, 0, 7, 12, 16, 18],
    '2-3': [1, 1, 1, 2, 5, 7],
    '2-4': [1, 1, 3, 4, 6, 8],
    '2-5': [2, 2, 5, 6, 10, 12],
    '3-4': [1, 1, 1, 2, 2, 4],
    '3-5': [1, 1, 3, 4, 6, 8],
    '4-5': [1, 1, 1, 2, 4, 6],
  },
  medium: {
    '1-2': [-8, -6, 1, 5, 8, 10],
    '1-3': [-7, -5, 3, 9, 12, 14],
    '1-4': [-5, -3, 5, 11, 13, 15],
    '1-5': [-2, 0, 7, 12, 14, 16],
    '2-3': [1, 1, 1, 2, 5, 7],
    '2-4': [1, 1, 3, 4, 6, 8],
    '2-5': [2, 2, 5, 6, 10, 12],
    '3-4': [1, 1, 1, 2, 2, 4],
    '3-5': [1, 1, 3, 4, 6, 8],
    '4-5': [1, 1, 1, 2, 4, 6],
  },
  small: {
    '1-2': [-7, -5, 1, 3, 8, 10],
    '1-3': [-6, -4, 3, 6, 10, 12],
    '1-4': [-4, -2, 5, 8, 11, 13],
    '1-5': [-2, 0, 7, 10, 12, 14],
    '2-3': [1, 1, 1, 2, 4, 6],
    '2-4': [1, 1, 3, 4, 6, 8],
    '2-5': [2, 2, 5, 6, 8, 10],
    '3-4': [1, 1, 1, 2, 2, 4],
    '3-5': [1, 1, 3, 4, 6, 8],
    '4-5': [1, 1, 1, 2, 4, 6],
  },
}

export interface Span {
  minPrac: number
  minComf: number
  minRel: number
  maxRel: number
  maxComf: number
  maxPrac: number
}

const SAME: Span = { minPrac: 0, minComf: 0, minRel: 0, maxRel: 0, maxComf: 0, maxPrac: 0 }

/** Limits for playing a note with finger f and then (or together with) one with finger g, for any order of f and g. */
export function spanOf(table: SpanTable, f: Finger, g: Finger): Span {
  if (f === g) return SAME
  if (f < g) {
    const [minPrac, minComf, minRel, maxRel, maxComf, maxPrac] = table[`${f}-${g}`]
    return { minPrac, minComf, minRel, maxRel, maxComf, maxPrac }
  }
  // Reversed pair: negate and swap Min and Max (Parncutt p.346).
  const s = spanOf(table, g, f)
  return { minPrac: -s.maxPrac, minComf: -s.maxComf, minRel: -s.maxRel, maxRel: -s.minRel, maxComf: -s.minComf, maxPrac: -s.minPrac }
}

const BLACK_PC = [false, true, false, true, false, false, true, false, true, false, true, false]
export const isBlackPitch = (p: number) => BLACK_PC[((p % 12) + 12) % 12]

/** Semitone ruler. */
export const semitones = (p: number) => p
/** Ruler with an imaginary black key between E–F and B–C: every step is one unit, an octave is 14. */
const IMAGINARY = [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12]
export const imaginaryBlackKeys = (p: number) => 14 * Math.floor(p / 12) + IMAGINARY[((p % 12) + 12) % 12]

export interface RuleSet {
  name: string
  ruler: (pitch: number) => number
  table: SpanTable
  /** Points per unit beyond the comfortable limits ("stretch"). */
  comf: number
  /** Points per unit beyond the relaxed limits, with and without the thumb. */
  relThumb: number
  relOther: number
  /** Points per unit beyond the practical limits; Infinity makes them a hard limit. */
  prac: number
  /** Within one chord, span rules count this many times over (Balliauw rule 14). */
  chord: number
  /** Three-note rules: a position change, and the extra for a full change (thumb between, beyond practical). */
  change: number
  fullChange: number
  /** Returning to the first note's pitch with another finger. */
  returnPitch: number
  /** Per unit the first and third notes lie beyond the comfortable span. */
  changeSize: number
  /** Same finger on notes 1 and 3 around note 2 between them (Balliauw rule 12). */
  sameAround: number
  /** Weak fingers, per use. */
  weak: Partial<Record<Finger, number>>
  /** Fingers 3, 4 and 5 in any order on three consecutive notes. */
  threeFourFive: number
  /** 3 then 4 (and 4 then 3 when `threeFourEither`). */
  threeToFour: number
  threeFourEither: boolean
  /** 3 on white next to 4 on black. */
  fourOnBlack: number
  /** Thumb on black: in a melodic line, in a chord, and again for each white neighbour. */
  thumbBlack: number
  thumbBlackChord: number
  thumbBlackNeighbour: number
  /** Little finger on black, for each white neighbour. */
  fiveBlackNeighbour: number
  /** Thumb passing on the same level; thumb on black passed by a finger on white. */
  pass: number
  passOntoBlack: number
  /** Same keys again with a different finger, per finger changed (Balliauw rule 15). */
  repeatChange: number
  /** Between chords, a finger that moves to another key: a fixed cost and per semitone moved. */
  hop: number
  hopPerSemitone: number
  /** Changing the finger on a key the hand is holding. */
  substitution: number
  /** Weaken connecting rules with free time between slices (Etude's addition). */
  timeAware: boolean
  /** Points per white key a finger pair lies away from one finger per white key (Etude's addition). */
  natural: number
}

export const PARNCUTT: RuleSet = {
  name: 'Parncutt et al. 1997',
  ruler: semitones,
  table: PARNCUTT_SPANS,
  comf: 2,
  relThumb: 1,
  relOther: 2,
  prac: Infinity,
  chord: 1,
  change: 1,
  fullChange: 1,
  returnPitch: 1,
  changeSize: 1,
  sameAround: 0,
  weak: { 4: 1, 5: 1 },
  threeFourFive: 1,
  threeToFour: 1,
  threeFourEither: false,
  fourOnBlack: 1,
  thumbBlack: 1,
  thumbBlackChord: 1,
  thumbBlackNeighbour: 2,
  fiveBlackNeighbour: 2,
  pass: 1,
  passOntoBlack: 3,
  repeatChange: 0,
  hop: Infinity,
  hopPerSemitone: 0,
  substitution: 6,
  timeAware: false,
  natural: 0,
}

export type { HandSize } from './spec'

/**
 * Étude's rules for a hand: Parncutt's rules and weights in semitones, with the comfortable and practical
 * span limits sized from the hand (spans.ts, millimetres over a 13.75 mm average semitone) rather than his
 * table scaled up or down. His relaxed ranges, which describe a hand lying one finger to a key, stay as they
 * are.
 */
export function etudeFor(spec: HandSpec): RuleSet {
  return {
    ...PARNCUTT,
    name: `Etude (${spec.size} hand, ${spec.length} × ${spec.breadth} mm)`,
    table: semitoneSpans(spec),
    relOther: 1,
    prac: 10,
    chord: 2,
    sameAround: 1,
    weak: {},
    threeFourFive: 0,
    thumbBlack: 4,
    thumbBlackChord: 1,
    thumbBlackNeighbour: 5,
    repeatChange: 1,
    hop: 2,
    hopPerSemitone: 0.25,
    timeAware: true,
    natural: 0.5,
  }
}

export function etude(hand: HandSize = 'medium'): RuleSet {
  return etudeFor(HAND_SPECS[hand])
}

export function balliauw(hand: HandSize = 'medium'): RuleSet {
  return {
    name: `Balliauw et al. 2017 (${hand} hand)`,
    ruler: imaginaryBlackKeys,
    table: BALLIAUW_SPANS[hand],
    comf: 2,
    relThumb: 1,
    relOther: 1,
    prac: 10,
    chord: 2,
    change: 1,
    fullChange: 1,
    returnPitch: 1,
    changeSize: 1,
    sameAround: 1,
    // Rule 5 (finger 4) scores 0 in the paper's experiments.
    weak: {},
    threeFourFive: 0,
    threeToFour: 1,
    threeFourEither: true,
    fourOnBlack: 1,
    thumbBlack: 0.5,
    thumbBlackChord: 0.5,
    thumbBlackNeighbour: 1,
    fiveBlackNeighbour: 1,
    pass: 1,
    passOntoBlack: 2,
    repeatChange: 1,
    hop: Infinity,
    hopPerSemitone: 0,
    substitution: 6,
    timeAware: true,
    natural: 0,
  }
}

/** Fingers for the keys an event has down: the notes struck there and the notes still held, each lowest first. 0: let go. */
export interface State {
  struck: Array<Finger | 0>
  held: Array<Finger | 0>
}

/** Position in white keys: C4 = 35, a black key half way between its neighbours. Mirroring keeps it exact. */
const WHITE = [0, 0.5, 1, 1.5, 2, 3, 3.5, 4, 4.5, 5, 5.5, 6]
export const whiteKeys = (p: number) => 7 * Math.floor(p / 12) + WHITE[((p % 12) + 12) % 12]

/**
 * A resting hand lies one finger per white key (a five-finger position). Charges the distance, in white
 * keys, by which two fingered notes stray from that spacing, which favours 1-3-5 for a triad and keeps
 * a hand in position, both weak points of the published rules (Nakamura et al. 2020, §6).
 */
export function naturalCost(rules: RuleSet, f: Finger, p: number, g: Finger, q: number): number {
  if (!rules.natural || f === g) return 0
  return rules.natural * Math.abs(whiteKeys(q) - whiteKeys(p) - (g - f))
}

/** Tiered span cost of an interval d (units) for a finger pair. */
export function spanCost(rules: RuleSet, s: Span, d: number, thumb: boolean): number {
  let c = 0
  const rel = thumb ? rules.relThumb : rules.relOther
  if (d > s.maxComf) c += rules.comf * (d - s.maxComf)
  else if (d < s.minComf) c += rules.comf * (s.minComf - d)
  if (d < s.minRel) c += rel * (s.minRel - d)
  if (d > s.maxRel) c += rel * (d - s.maxRel)
  if (d > s.maxPrac) c += rules.prac === Infinity ? Infinity : rules.prac * (d - s.maxPrac)
  else if (d < s.minPrac) c += rules.prac === Infinity ? Infinity : rules.prac * (s.minPrac - d)
  return c
}

/** 1 for a legato connection, falling to 0.2 as the hand gets free time (score ms) before the next slice. */
export function connection(prev: Slice, prevState: State, next: Slice): number {
  let released = -Infinity
  prev.notes.forEach((n, i) => {
    if (prevState.struck[i]) released = Math.max(released, n.offMs)
  })
  const free = next.onMs - released
  return free <= 0 ? 1 : Math.max(0.2, 1 - free / 400)
}

/** The single struck note of an event, if it has exactly one. */
function single(slice: Slice, state: State): { n: HandNote; f: Finger } | null {
  const f = state.struck[0]
  return slice.notes.length === 1 && f ? { n: slice.notes[0], f } : null
}

/** Costs of one event's state: chord spans, weak fingers, thumb on black. */
export function unary(rules: RuleSet, slice: Slice, state: State): number {
  const keys: Array<{ p: number; f: Finger }> = []
  slice.notes.forEach((n, i) => {
    const f = state.struck[i]
    if (f) keys.push({ p: n.pitch, f })
  })
  slice.held.forEach((n, i) => {
    const f = state.held[i]
    if (f) keys.push({ p: n.pitch, f })
  })
  let c = 0
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const [a, b] = keys[i].f < keys[j].f ? [keys[i], keys[j]] : [keys[j], keys[i]]
      c += rules.chord * spanCost(rules, spanOf(rules.table, a.f, b.f), rules.ruler(b.p) - rules.ruler(a.p), a.f === 1)
      c += naturalCost(rules, a.f, a.p, b.f, b.p)
    }
  }
  slice.notes.forEach((n, i) => {
    const f = state.struck[i]
    if (!f) return
    c += rules.weak[f] ?? 0
    if (f === 1 && isBlackPitch(n.pitch)) c += slice.notes.length > 1 ? rules.thumbBlackChord : rules.thumbBlack
  })
  return c
}

/** Costs of moving from one event to the next. */
export function pair(rules: RuleSet, prev: Slice, a: State, next: Slice, b: State): number {
  let c = 0
  // A key held from one event into the next keeps its finger, or the hand changes finger on it.
  next.held.forEach((h, j) => {
    const i = prev.notes.indexOf(h)
    const before = i >= 0 ? a.struck[i] : a.held[prev.held.indexOf(h)]
    if (before && b.held[j] && before !== b.held[j]) c += rules.substitution
  })
  const w = rules.timeAware ? connection(prev, a, next) : 1
  const x = single(prev, a)
  const y = single(next, b)
  if (x && y) {
    const s = spanOf(rules.table, x.f, y.f)
    const d = rules.ruler(y.n.pitch) - rules.ruler(x.n.pitch)
    c += w * (spanCost(rules, s, d, x.f === 1 || y.f === 1) + naturalCost(rules, x.f, x.n.pitch, y.f, y.n.pitch))
    const bx = isBlackPitch(x.n.pitch)
    const by = isBlackPitch(y.n.pitch)
    if (x.f === 3 && y.f === 4) c += rules.threeToFour
    else if (rules.threeFourEither && x.f === 4 && y.f === 3) c += rules.threeToFour
    if ((x.f === 3 && y.f === 4 && !bx && by) || (x.f === 4 && y.f === 3 && bx && !by)) c += rules.fourOnBlack
    // Passing: the thumb goes under to a higher note, or a finger crosses over it to a lower one.
    const passing = (y.f === 1 && x.f !== 1 && y.n.pitch > x.n.pitch) || (x.f === 1 && y.f !== 1 && y.n.pitch < x.n.pitch)
    if (passing) {
      const [low, high] = y.n.pitch > x.n.pitch ? [x, y] : [y, x]
      if (bx === by) c += rules.pass
      else if (!isBlackPitch(low.n.pitch) && isBlackPitch(high.n.pitch) && high.f === 1) c += rules.passOntoBlack
    }
    if (x.n.pitch === y.n.pitch && x.f !== y.f) c += rules.repeatChange
    return c
  }
  // Chords: span rules between every struck note of one event and every struck note of the next, averaged
  // so a chord is not charged per note (Al Kasimi et al. 2007).
  let sum = 0
  let count = 0
  prev.notes.forEach((m, i) => {
    const f = a.struck[i]
    if (!f) return
    next.notes.forEach((n, j) => {
      const g = b.struck[j]
      if (!g) return
      const d = rules.ruler(n.pitch) - rules.ruler(m.pitch)
      // The same finger on another key: between chords the hand lifts and moves, so this is a hop of the
      // hand rather than the stretch the legato rules would charge (unless the rule set has no hop cost).
      if (f === g && d !== 0 && rules.hop !== Infinity) sum += rules.hop + rules.hopPerSemitone * Math.abs(n.pitch - m.pitch)
      else sum += spanCost(rules, spanOf(rules.table, f, g), d, f === 1 || g === 1) + naturalCost(rules, f, m.pitch, g, n.pitch)
      count++
    })
  })
  if (count) c += (w * sum) / count
  // The same keys again with other fingers (Balliauw rule 15).
  if (prev.notes.length === next.notes.length && prev.notes.every((m, i) => m.pitch === next.notes[i].pitch)) {
    next.notes.forEach((_, i) => {
      if (a.struck[i] !== b.struck[i]) c += rules.repeatChange
    })
  }
  return c
}

/** True when the three-note rules can apply: the middle event, and each neighbour present, is a single note. */
export function tripleApplies(e0: Slice | null, e1: Slice, e2: Slice | null): boolean {
  return e1.notes.length === 1 && (!e0 || e0.notes.length === 1) && (!e2 || e2.notes.length === 1)
}

/**
 * Three-note rules for the middle event of three single notes: position changes, the same finger around a
 * turning note, three-four-five, thumb and little finger on black keys next to white ones. Either end may
 * be missing (the start or end of the part).
 */
export function triple(rules: RuleSet, e0: Slice | null, s0: State | null, e1: Slice, s1: State, e2: Slice | null, s2: State | null): number {
  const y = single(e1, s1)
  if (!y) return 0
  const x = e0 && s0 ? single(e0, s0) : null
  const z = e2 && s2 ? single(e2, s2) : null
  if ((e0 && !x) || (e2 && !z)) return 0
  let c = 0
  const by = isBlackPitch(y.n.pitch)
  if (y.f === 1 && by) {
    if (x && !isBlackPitch(x.n.pitch)) c += rules.thumbBlackNeighbour
    if (z && !isBlackPitch(z.n.pitch)) c += rules.thumbBlackNeighbour
  }
  if (y.f === 5 && by) {
    if (x && !isBlackPitch(x.n.pitch)) c += rules.fiveBlackNeighbour
    if (z && !isBlackPitch(z.n.pitch)) c += rules.fiveBlackNeighbour
  }
  if (!x || !z) return c
  if (rules.threeFourFive) {
    const fs = new Set([x.f, y.f, z.f])
    if (fs.has(3) && fs.has(4) && fs.has(5)) c += rules.threeFourFive
  }
  const between = y.n.pitch > Math.min(x.n.pitch, z.n.pitch) && y.n.pitch < Math.max(x.n.pitch, z.n.pitch)
  if (x.f === z.f && x.n.pitch !== z.n.pitch && between) c += rules.sameAround
  const w = rules.timeAware ? Math.min(connection(e0!, s0!, e1), connection(e1, s1, e2!)) : 1
  // Back to the same pitch with another finger: a half change of no size (Parncutt p.356).
  if (x.n.pitch === z.n.pitch) return x.f !== z.f ? c + w * rules.returnPitch : c
  // The same finger on two different pitches has a span of zero, so any interval is a change of position.
  const s = spanOf(rules.table, x.f, z.f)
  const d = rules.ruler(z.n.pitch) - rules.ruler(x.n.pitch)
  if (d > s.maxComf || d < s.minComf) {
    let change = rules.change
    if (y.f === 1 && between && (d > s.maxPrac || d < s.minPrac)) change += rules.fullChange
    c += w * (change + rules.changeSize * (d > s.maxComf ? d - s.maxComf : s.minComf - d))
  }
  return c
}
