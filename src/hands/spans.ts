import { BALLIAUW_SPANS, PARNCUTT_SPANS, type SpanTable } from './cost'
import { keyCenter } from './keyboard'
import { HAND_SPECS, maxReach15, type HandSpec } from './spec'

/**
 * How far apart two fingers of one hand can comfortably and practically play, in millimetres between key
 * centres, for a given hand: the six limits of Parncutt et al. (1997) per finger pair (MinPrac, MinComf,
 * MinRel, MaxRel, MaxComf, MaxPrac), sized from the hand instead of fixed in semitones.
 *
 * - The thumb to little finger practical maximum is the flat span less half of each fingertip's width:
 *   2.56 × breadth − 0.226 × breadth (Boyle, Boyle & Booker 2015; Greiner 1991). For an average male pianist
 *   this is 206 mm, Parncutt's 15 semitones; for the large preset 212 mm, Balliauw et al.'s large hand.
 * - The other thumb pairs are fixed shares of it (the mean of Parncutt's and Balliauw's proportions), the
 *   index to little finger span 0.667 of it with the hand's 2–5 / 1–5 ratio (0.78 for small hands, falling to
 *   0.75 for large; Boyle 2015), and the inner pairs shares of that.
 * - Comfortable maxima are 2 semitones (27.5 mm) inside the practical ones, relaxed maxima for thumb pairs 3
 *   more. Thumb crossings (negative minima) are Balliauw et al.'s (2017) for the hand's size: wider than
 *   Parncutt's, whose −4 semitones for the thumb under the third finger prices every arpeggio's crossing of a
 *   fourth as beyond practical. The small, non-thumb minima and relaxed spans are Parncutt's, which do not
 *   change with hand size (Balliauw's tables keep them the same for every size).
 *
 * `spansFor` gives the limits in millimetres; the fingering's rules (cost.ts) use them in semitones on Parncutt's
 * ruler (`semitoneSpans`), unrounded, so they change smoothly with the hand.
 */

/** An average semitone, mm (an octave of 165 mm). */
export const SEMITONE = 165 / 12

const THUMB_SHARE: Record<string, number> = { '1-2': 0.65, '1-3': 0.8, '1-4': 0.9, '1-5': 1 }
const INNER_SHARE: Record<string, number> = { '2-3': 0.55, '2-4': 0.7, '2-5': 1, '3-4': 0.4, '3-5': 0.7, '4-5': 0.5 }
/** Parncutt's relaxed range (semitones) and the small minima of the inner pairs. */
const REL: Record<string, [number, number]> = {
  '1-2': [1, 5], '1-3': [3, 7], '1-4': [5, 9], '1-5': [7, 10],
  '2-3': [1, 2], '2-4': [3, 4], '2-5': [5, 6], '3-4': [1, 2], '3-5': [3, 4], '4-5': [1, 2],
}
const INNER_MIN: Record<string, number> = { '2-3': 1, '2-4': 1, '2-5': 2, '3-4': 1, '3-5': 1, '4-5': 1 }
/**
 * Thumb-crossing minima, practical and comfortable, in semitones: Balliauw et al.'s (2017) tables for the hand's
 * size, on their ruler of 14 steps an octave (white keys two steps, imaginary black keys between E–F and B–C).
 */
function thumbMin(spec: HandSpec, pair: string): [number, number] {
  // Their small, medium and large hands for the presets; a hand in between by its length.
  const sizes = (['small', 'medium', 'large'] as const).map((size) => ({ length: HAND_SPECS[size].length, row: BALLIAUW_SPANS[size][pair] }))
  const at = (k: number) => sizes[k].row
  let lo = 0
  while (lo < sizes.length - 2 && spec.length > sizes[lo + 1].length) lo++
  const u = Math.max(0, Math.min(1, (spec.length - sizes[lo].length) / (sizes[lo + 1].length - sizes[lo].length)))
  const mix = (j: number) => ((at(lo)[j] + (at(lo + 1)[j] - at(lo)[j]) * u) * 12) / 14
  return [mix(0), mix(1)]
}

const r1 = (v: number) => Math.round(v * 10) / 10

export function spansFor(spec: HandSpec): SpanTable {
  const max15 = maxReach15(spec)
  const r25 = 0.78 - 0.03 * Math.min(1, Math.max(0, (spec.breadth - 75) / 16))
  const max25 = 0.667 * max15 * (r25 / 0.75)
  const out: SpanTable = {}
  for (const [pair, share] of Object.entries(THUMB_SHARE)) {
    const maxPrac = share * max15
    const maxComf = maxPrac - 2 * SEMITONE
    const [minPracSt, minComfSt] = thumbMin(spec, pair)
    const minPrac = minPracSt * SEMITONE
    const minComf = minComfSt * SEMITONE
    const [minRel] = REL[pair]
    const maxRel = Math.max(minRel * SEMITONE, maxComf - 3 * SEMITONE)
    out[pair] = [r1(minPrac), r1(minComf), r1(minRel * SEMITONE), r1(maxRel), r1(maxComf), r1(maxPrac)]
  }
  for (const [pair, share] of Object.entries(INNER_SHARE)) {
    const maxPrac = share * max25
    const [minRel, maxRel] = REL[pair]
    const maxComf = Math.max(maxRel * SEMITONE, maxPrac - 2 * SEMITONE)
    const min = INNER_MIN[pair] * SEMITONE
    out[pair] = [r1(min), r1(min), r1(minRel * SEMITONE), r1(maxRel * SEMITONE), r1(maxComf), r1(maxPrac)]
  }
  return out
}

/** Key centre along the keyboard, mm. */
export const millimetres = (pitch: number) => keyCenter(pitch)

/**
 * The same limits in semitones for Parncutt's semitone ruler, unrounded. His relaxed ranges and inner minima
 * stay as they are: they describe a hand lying one finger to a key, whatever its size.
 */
export function semitoneSpans(spec: HandSpec): SpanTable {
  const mm = spansFor(spec)
  const out: SpanTable = {}
  const near = (v: number) => v / SEMITONE
  for (const [pair, [minPrac, minComf, , , maxComf, maxPrac]] of Object.entries(mm)) {
    // Spans between the inner fingers were never measured by hand size and change little with it: they keep
    // Parncutt's values. The thumb pairs and index to little finger follow the hand.
    if (pair !== '2-5' && !pair.startsWith('1-')) {
      out[pair] = PARNCUTT_SPANS[pair]
      continue
    }
    const [minRel, maxRel] = REL[pair]
    const thumb = pair.startsWith('1-')
    const comf = Math.max(near(maxComf), maxRel)
    out[pair] = [
      thumb ? near(minPrac) : minPrac / SEMITONE,
      thumb ? near(minComf) : minComf / SEMITONE,
      minRel,
      Math.min(maxRel, comf),
      comf,
      Math.max(near(maxPrac), comf + 1),
    ].map((v) => Math.round(v * 100) / 100) as SpanTable[string]
  }
  return out
}
