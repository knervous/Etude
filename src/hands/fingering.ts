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
 * their finger; changing it is a substitution and costs extra. A pinned finger (the player's, else the printed
 * one) is kept by charging every state that breaks it a fixed `PIN_COST`, far above any fingering's own cost,
 * so the pin wins while the note's other fingers keep their exact prices for the player to choose from.
 *
 * The left hand is solved as a right hand on the mirrored keyboard: pitch p becomes 124 − p, a reflection
 * about D4 that maps white keys to white keys and keeps every distance, so one rule table serves both hands.
 * Ties go to the state enumerated first, so the result depends only on the notes.
 */

/** Where the finger a note is played with comes from. */
export type FingerSource = 'user' | 'printed' | 'suggested'

/** A finger a note could be played with, and how much the best fingering that uses it costs over the best. */
export interface Candidate {
  finger: Finger
  regret: number
}

export interface Fingering {
  /** Finger per note id (0 if the hand could not take the note, e.g. a sixth note in one hand). */
  fingers: Map<string, Finger | 0>
  /** The chosen state per event, in the solver's (mirrored for the left hand) note order. */
  slices: Slice[]
  states: State[]
  cost: number
  /**
   * Per note, every finger the hand could use there with the extra cost of the best whole fingering through
   * it (0 for the one chosen), cheapest first: the near-optimal alternatives a player might as well use.
   */
  candidates: Map<string, Candidate[]>
  /** Why each note has its finger: the player's choice, the printed fingering, or the solver's suggestion. */
  source: Map<string, FingerSource>
  /** Notes whose pinned finger (printed or the player's) could not be kept with the others around it. */
  conflicts: string[]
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

/** What breaking one pin costs: far above any whole fingering (a long piece totals a few thousand points). */
export const PIN_COST = 1e6

interface Pin {
  /** Index of the note in its slice. */
  i: number
  id: string
  f: Finger
  user: boolean
}

/**
 * The pins (the player's finger, else the printed one) a slice keeps: the most that some state plays all at
 * once, the player's before printed ones, then lower notes; the rest cannot be played with them and are
 * reported. At most five notes a slice, so every subset is tried.
 */
function keptPins(slice: Slice, states: State[], conflicts: string[]): Pin[] {
  const pins: Pin[] = []
  slice.notes.forEach((n, i) => {
    const f = n.user ?? n.printed
    if (f !== undefined) pins.push({ i, id: n.id, f, user: n.user !== undefined })
  })
  if (!pins.length) return pins
  let best: Pin[] = []
  let score = -Infinity
  for (let mask = 1; mask < 1 << pins.length; mask++) {
    const set = pins.filter((_, k) => mask & (1 << k))
    const s = set.length * 1e4 + set.filter((p) => p.user).length * 100 - set.reduce((a, p) => a + p.i, 0)
    if (s <= score || !states.some((st) => set.every((p) => st.struck[p.i] === p.f))) continue
    best = set
    score = s
  }
  for (const p of pins) if (!best.includes(p)) conflicts.push(p.id)
  return best
}

/** Mirror about D4: white keys stay white and every distance is kept. */
export const mirror = (p: number) => 124 - p

/** Fingers a hand's notes. The notes are in real pitches for either hand. */
export function fingerHand(side: Side, notes: HandNote[], rules: RuleSet = etude()): Fingering {
  const own = side === 'right' ? notes : notes.map((n) => ({ ...n, pitch: mirror(n.pitch) }))
  return solve(slicesOf(own), rules)
}

/** Sources of each note's finger, given the solved fingering and the pins that were kept. */
function sourcesOf(slices: Slice[], fingers: Map<string, Finger | 0>, conflicts: string[]): Map<string, FingerSource> {
  const dropped = new Set(conflicts)
  const out = new Map<string, FingerSource>()
  for (const s of slices) {
    for (const n of s.notes) {
      const f = fingers.get(n.id)
      out.set(n.id, !dropped.has(n.id) && n.user !== undefined && f === n.user ? 'user' : !dropped.has(n.id) && n.printed !== undefined && f === n.printed ? 'printed' : 'suggested')
    }
  }
  return out
}

/**
 * Second-order Viterbi over right-hand (or mirrored) events, with a backward pass for every note's alternatives.
 *
 * Forward, `C[n][b][c]` is the best cost of events 0..n with state b at n−1 and c at n, every event's
 * three-note rules charged up to n−1 (Parncutt's trigram network). Backward, `G[n][b][c]` is the best cost of
 * everything still to come from there: the three-note rules of event n and all later events. Their sum is the
 * cost of the best whole fingering through (b, c), so a note's regret for a finger is the least such sum over
 * states giving it that finger, less the optimum (min-marginals; Nakamura et al. 2020 keep the same kind of
 * per-note alternatives).
 */
export function solve(slices: Slice[], rules: RuleSet): Fingering {
  const fingers = new Map<string, Finger | 0>()
  const candidates = new Map<string, Candidate[]>()
  const conflicts: string[] = []
  const N = slices.length
  if (!N) return { fingers, slices, states: [], cost: 0, candidates, source: new Map(), conflicts }
  const layers = slices.map((s) => statesFor(s))
  const kept = slices.map((s, i) => keptPins(s, layers[i], conflicts))
  const broken = (n: number, st: State) => kept[n].reduce((k, p) => k + Number(st.struck[p.i] !== p.f), 0)
  const u = layers.map((L, i) => L.map((st) => unary(rules, slices[i], st) + PIN_COST * broken(i, st)))
  // Per note, the cheapest total through each finger.
  const best = slices.map((s) => s.notes.map(() => new Map<Finger, number>()))
  const note = (n: number, st: State, total: number) => {
    st.struck.forEach((f, j) => {
      if (!f) return
      const m = best[n][j]
      if (total < (m.get(f) ?? Infinity)) m.set(f, total)
    })
  }
  const finish = (states: State[], total: number): Fingering => {
    // A pin the best fingering still breaks (it cannot be played with the pins around it) is a conflict too.
    slices.forEach((_, i) => {
      for (const p of kept[i]) if (states[i].struck[p.i] !== p.f && !conflicts.includes(p.id)) conflicts.push(p.id)
    })
    const cost = total % PIN_COST
    slices.forEach((s, i) => s.notes.forEach((n, j) => {
      fingers.set(n.id, states[i].struck[j])
      // A finger's price over the best: what the best fingering through it costs more, less the pins it breaks
      // (so at a pinned note, the other fingers are priced as if that pin were lifted and the others kept).
      const list = [...best[i][j]].filter(([, v]) => Number.isFinite(v)).map(([finger, v]) => {
        const over = v - total
        const extra = over - PIN_COST * Math.round(over / PIN_COST)
        return { finger, regret: Math.max(0, Math.round(extra * 100) / 100) }
      })
      candidates.set(n.id, list.sort((a, b) => a.regret - b.regret || a.finger - b.finger))
    }))
    return { fingers, slices, states, cost, candidates, source: sourcesOf(slices, fingers, conflicts), conflicts }
  }
  if (N === 1) {
    let k = 0
    let low = Infinity
    layers[0].forEach((st, i) => {
      const c = u[0][i] + triple(rules, null, null, slices[0], st, null, null)
      note(0, st, c)
      if (c < low) {
        low = c
        k = i
      }
    })
    return finish([layers[0][k]], low)
  }

  // Forward. C[n] is kept for every n ≥ 1 for the backward pass.
  const C: number[][][] = []
  C[1] = layers[0].map((a, i) =>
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
    const cost = C[n - 1]
    const uses = tripleApplies(e0, e1, e2)
    // When the three-note rules cannot apply, the best predecessor of (b, ·) does not depend on c.
    const bestInto = uses ? null : L1.map((_, b) => {
      let low = Infinity
      let arg = 0
      L0.forEach((_, a) => {
        if (cost[a][b] < low) {
          low = cost[a][b]
          arg = a
        }
      })
      return { low, arg }
    })
    const next: number[][] = []
    const from: number[][] = []
    L1.forEach((sb, b) => {
      const row: number[] = []
      const rowFrom: number[] = []
      L2.forEach((sc, c) => {
        let low = Infinity
        let arg = 0
        if (bestInto) {
          low = bestInto[b].low
          arg = bestInto[b].arg
        } else {
          L0.forEach((sa, a) => {
            if (cost[a][b] === Infinity) return
            const v = cost[a][b] + triple(rules, e0, sa, e1, sb, e2, sc)
            if (v < low) {
              low = v
              arg = a
            }
          })
        }
        row.push(low + u[n][c] + pair(rules, e1, sb, e2, sc))
        rowFrom.push(arg)
      })
      next.push(row)
      from.push(rowFrom)
    })
    C[n] = next
    back.push(from)
  }
  // The last event's three-note rules have no following note.
  const G: number[][][] = []
  const eA = slices[N - 2]
  const eB = slices[N - 1]
  G[N - 1] = layers[N - 2].map((sb) => layers[N - 1].map((sc) => triple(rules, eA, sb, eB, sc, null, null)))
  let low = Infinity
  let bb = 0
  let cc = 0
  layers[N - 2].forEach((_, b) => {
    layers[N - 1].forEach((_, c) => {
      const v = C[N - 1][b][c] + G[N - 1][b][c]
      if (v < low) {
        low = v
        bb = b
        cc = c
      }
    })
  })
  // Backward: G[n][b][c] = min over d of the three-note rules of event n, the next event's own cost and the
  // pair cost into it, and what follows.
  for (let n = N - 2; n >= 1; n--) {
    const e0 = slices[n - 1]
    const e1 = slices[n]
    const e2 = slices[n + 1]
    const uses = tripleApplies(e0, e1, e2)
    const L0 = layers[n - 1]
    const L1 = layers[n]
    const L2 = layers[n + 1]
    const later = G[n + 1]
    // Without three-note rules, the best continuation of c does not depend on b.
    const tail = L1.map((sc, c) => L2.map((sd, d) => u[n + 1][d] + pair(rules, e1, sc, e2, sd) + later[c][d]))
    const tailMin = uses ? null : tail.map((row) => Math.min(...row))
    G[n] = L0.map((sb) => L1.map((sc, c) => {
      if (tailMin) return tailMin[c]
      let v = Infinity
      L2.forEach((sd, d) => {
        const t = triple(rules, e0, sb, e1, sc, e2, sd) + tail[c][d]
        if (t < v) v = t
      })
      return v
    }))
  }
  // Every note's alternatives: the first event through the first pair, later ones through the pair ending there.
  for (let n = 1; n < N; n++) {
    layers[n - 1].forEach((sb, b) => {
      layers[n].forEach((sc, c) => {
        const total = C[n][b][c] + G[n][b][c]
        if (!Number.isFinite(total)) return
        note(n, sc, total)
        if (n === 1) note(0, sb, total)
      })
    })
  }
  const idx: number[] = new Array(N)
  idx[N - 1] = cc
  idx[N - 2] = bb
  for (let n = N - 1; n >= 2; n--) idx[n - 2] = back[n - 2][idx[n - 1]][idx[n]]
  return finish(idx.map((k, n) => layers[n][k]), low)
}
