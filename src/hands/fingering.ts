import { etude, pair, triple, tripleApplies, unary, type RuleSet, type State } from './cost'
import type { HandNote, Slice } from './notes'
import { slicesOf } from './notes'
import type { Finger, Side } from './rig'

export type { State } from './cost'

/**
 * Deterministic fingering: an exact second-order Viterbi over a hand's events (onsets), so the three-note
 * rules of Parncutt et al. (1997) are scored exactly; Parncutt et al. describe the same search as a
 * shortest path through a "trigram" network.
 *
 * A state fingers every key the hand has down at an event: the notes struck there and the notes still held,
 * in pitch order with no crossing (Al Kasimi et al. 2007; Nakamura et al. 2020). Held keys normally keep
 * their finger; changing it is a substitution and costs extra. Printed fingerings fix the states.
 *
 * The left hand is solved as a right hand on the mirrored keyboard: pitch p becomes 124 − p, a reflection
 * about D4 that maps white keys to white keys and keeps every distance, so one rule table serves both hands.
 * Ties go to the state enumerated first, so the result depends only on the notes.
 */

export interface Fingering {
  /** Finger per note id (0 if the hand could not take the note, e.g. a sixth note in one hand). */
  fingers: Map<string, Finger | 0>
  /** The chosen state per event, in the solver's (mirrored for the left hand) note order. */
  slices: Slice[]
  states: State[]
  cost: number
}

const ALL: Finger[] = [1, 2, 3, 4, 5]

/** Every way to give k distinct fingers to k keys, rising with pitch, in a fixed order. */
export function orderedAssignments(k: number): Finger[][] {
  const out: Finger[][] = []
  const pick = (start: number, acc: Finger[]) => {
    if (acc.length === k) {
      out.push([...acc])
      return
    }
    for (let i = start; i < ALL.length; i++) pick(i + 1, [...acc, ALL[i]])
  }
  if (k <= 5) pick(0, [])
  return out
}

/** The states for an event, in a fixed order. Keys are fingered in pitch order across struck and held notes. */
export function statesFor(slice: Slice): State[] {
  const all = [...slice.notes.map((n, i) => ({ n, struck: true, i })), ...slice.held.map((n, i) => ({ n, struck: false, i }))]
  // More than five keys down: let go of the oldest held notes first (the score keeps them sounding, as a pedal would).
  while (all.length > 5 && all.some((a) => !a.struck)) {
    const oldest = all.filter((a) => !a.struck).sort((x, y) => x.n.onMs - y.n.onMs || x.n.pitch - y.n.pitch)[0]
    all.splice(all.indexOf(oldest), 1)
  }
  // More than five struck keys cannot be one hand's: keep the outer notes and the top of the rest.
  if (all.length > 5) {
    all.sort((x, y) => x.n.pitch - y.n.pitch)
    all.splice(1, all.length - 5)
  }
  all.sort((x, y) => x.n.pitch - y.n.pitch || (x.struck === y.struck ? 0 : x.struck ? -1 : 1))
  const states: State[] = []
  for (const fingers of orderedAssignments(all.length)) {
    const struck: Array<Finger | 0> = new Array(slice.notes.length).fill(0)
    const held: Array<Finger | 0> = new Array(slice.held.length).fill(0)
    all.forEach((a, j) => {
      if (a.struck) struck[a.i] = fingers[j]
      else held[a.i] = fingers[j]
    })
    states.push({ struck, held })
  }
  return states
}

/** States that agree with the fingers printed in the score; all of them when none would. */
function printedOnly(slice: Slice, states: State[]): State[] {
  if (!slice.notes.some((n) => n.printed)) return states
  const ok = states.filter((s) => slice.notes.every((n, i) => !n.printed || s.struck[i] === n.printed))
  return ok.length ? ok : states
}

/** Mirror about D4: white keys stay white and every distance is kept. */
export const mirror = (p: number) => 124 - p

/** Fingers a hand's notes. The notes are in real pitches for either hand. */
export function fingerHand(side: Side, notes: HandNote[], rules: RuleSet = etude()): Fingering {
  const own = side === 'right' ? notes : notes.map((n) => ({ ...n, pitch: mirror(n.pitch) }))
  return solve(slicesOf(own), rules)
}

/** Second-order Viterbi over right-hand (or mirrored) events. */
export function solve(slices: Slice[], rules: RuleSet): Fingering {
  const fingers = new Map<string, Finger | 0>()
  const N = slices.length
  if (!N) return { fingers, slices, states: [], cost: 0 }
  const layers = slices.map((s) => printedOnly(s, statesFor(s)))
  const u = layers.map((L, i) => L.map((st) => unary(rules, slices[i], st)))
  const finish = (states: State[], cost: number): Fingering => {
    slices.forEach((s, i) => s.notes.forEach((n, j) => fingers.set(n.id, states[i].struck[j])))
    return { fingers, slices, states, cost }
  }
  if (N === 1) {
    let k = 0
    let best = Infinity
    layers[0].forEach((st, i) => {
      const c = u[0][i] + triple(rules, null, null, slices[0], st, null, null)
      if (c < best) {
        best = c
        k = i
      }
    })
    return finish([layers[0][k]], best)
  }

  // cost[a][b]: best cost of events 0..n with state a at event n-1 and b at event n, the three-note rules
  // charged for every event before n. back[n][b][c] is the state of event n-2 on that path.
  let cost: number[][] = layers[0].map((a, i) =>
    layers[1].map((b, j) => u[0][i] + u[1][j] + pair(rules, slices[0], a, slices[1], b) + triple(rules, null, null, slices[0], a, slices[1], b)),
  )
  const back: number[][][] = []
  for (let n = 2; n < N; n++) {
    const e0 = slices[n - 2]
    const e1 = slices[n - 1]
    const e2 = slices[n]
    const L0 = layers[n - 2]
    const L1 = layers[n - 1]
    const L2 = layers[n]
    const uses = tripleApplies(e0, e1, e2)
    // When the three-note rules cannot apply, the best predecessor of (b, ·) does not depend on c.
    const bestInto = uses ? null : L1.map((_, b) => {
      let best = Infinity
      let arg = 0
      L0.forEach((_, a) => {
        if (cost[a][b] < best) {
          best = cost[a][b]
          arg = a
        }
      })
      return { best, arg }
    })
    const next: number[][] = []
    const from: number[][] = []
    L1.forEach((sb, b) => {
      const row: number[] = []
      const rowFrom: number[] = []
      L2.forEach((sc, c) => {
        let best = Infinity
        let arg = 0
        if (bestInto) {
          best = bestInto[b].best
          arg = bestInto[b].arg
        } else {
          L0.forEach((sa, a) => {
            if (cost[a][b] === Infinity) return
            const v = cost[a][b] + triple(rules, e0, sa, e1, sb, e2, sc)
            if (v < best) {
              best = v
              arg = a
            }
          })
        }
        row.push(best + u[n][c] + pair(rules, e1, sb, e2, sc))
        rowFrom.push(arg)
      })
      next.push(row)
      from.push(rowFrom)
    })
    cost = next
    back.push(from)
  }
  // The last event's three-note rules have no following note.
  let best = Infinity
  let bb = 0
  let cc = 0
  const eA = slices[N - 2]
  const eB = slices[N - 1]
  layers[N - 2].forEach((sb, b) => {
    layers[N - 1].forEach((sc, c) => {
      const v = cost[b][c] + triple(rules, eA, sb, eB, sc, null, null)
      if (v < best) {
        best = v
        bb = b
        cc = c
      }
    })
  })
  const idx: number[] = new Array(N)
  idx[N - 1] = cc
  idx[N - 2] = bb
  for (let n = N - 1; n >= 2; n--) idx[n - 2] = back[n - 2][idx[n - 1]][idx[n]]
  return finish(idx.map((k, n) => layers[n][k]), best)
}
