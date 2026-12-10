import type { PedalSpan } from '../score/types'

/** The player's pedal going down or up, in score time. */
export interface PedalMove {
  ms: number
  down: boolean
}

/** What the score asks of the pedal at one moment. */
export interface PedalMark {
  ms: number
  kind: 'press' | 'release' | 'change'
}

export type MarkResult = 'on-time' | 'early' | 'late' | 'missed'

/**
 * How the player's pedalling matched the marks, for information only: it never counts towards accuracy.
 */
export interface PedalReport {
  marks: Array<PedalMark & { result: MarkResult }>
  onTime: number
  early: number
  late: number
  missed: number
  /** Share of the marked pedal time the pedal was down, 0–1. */
  held: number
  /** Share of the time marked without pedal that the pedal was down anyway, 0–1 (null when none is marked). */
  blurred: number | null
}

/** Index of the span sounding at `ms` (pressed at or before it, released after it), or -1. Spans sorted by onMs. */
export function spanAt(spans: readonly PedalSpan[], ms: number): number {
  let lo = 0
  let hi = spans.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (spans[mid].onMs <= ms) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found >= 0 && ms < spans[found].offMs ? found : -1
}

/** The presses, releases and changes marked between `from` and `to` (one part's spans). */
export function pedalMarks(spans: readonly PedalSpan[], from: number, to: number): PedalMark[] {
  const marks: PedalMark[] = []
  spans.forEach((s, i) => {
    const before = spans[i - 1]
    const after = spans[i + 1]
    const kind = before && before.offMs === s.onMs ? 'change' : 'press'
    if (s.onMs >= from && s.onMs <= to) marks.push({ ms: s.onMs, kind })
    if (!(after && after.onMs === s.offMs) && s.offMs >= from && s.offMs <= to) marks.push({ ms: s.offMs, kind: 'release' })
  })
  return marks.sort((a, b) => a.ms - b.ms)
}

/**
 * Compares the player's pedal moves with one part's marked spans between `from` and `to`. A move within
 * `window` ms (score time) of its mark is on time; up to three windows off, early or late; otherwise missed.
 * `wasDown` is the pedal at `from`, before the first move.
 */
export function comparePedal(
  spans: readonly PedalSpan[],
  moves: readonly PedalMove[],
  from: number,
  to: number,
  window: number,
  wasDown: boolean,
): PedalReport {
  const used = new Set<number>()
  const nearest = (ms: number, down: boolean, after = -Infinity): number => {
    let best = -1
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i]
      if (used.has(i) || m.down !== down || m.ms < after || Math.abs(m.ms - ms) > 3 * window) continue
      if (best < 0 || Math.abs(m.ms - ms) < Math.abs(moves[best].ms - ms)) best = i
    }
    return best
  }
  const judge = (dt: number): MarkResult => (Math.abs(dt) <= window ? 'on-time' : dt < 0 ? 'early' : 'late')

  const marks = pedalMarks(spans, from, to).map((mark) => {
    let result: MarkResult = 'missed'
    if (mark.kind === 'change') {
      // A change is a lift and a press again; it is judged by when the pedal goes back down.
      const up = nearest(mark.ms, false)
      const down = nearest(mark.ms, true, up >= 0 ? moves[up].ms : -Infinity)
      if (up >= 0 && down >= 0) {
        used.add(up)
        used.add(down)
        result = judge(moves[down].ms - mark.ms)
      }
    } else {
      const i = nearest(mark.ms, mark.kind === 'press')
      if (i >= 0) {
        used.add(i)
        result = judge(moves[i].ms - mark.ms)
      }
    }
    return { ...mark, result }
  })

  // Time the player held the pedal, inside and outside the marked spans.
  let markedTime = 0
  let heldInMarked = 0
  let downAt: number | null = wasDown ? from : null
  const intervals: Array<[number, number]> = []
  for (const m of [...moves].sort((a, b) => a.ms - b.ms)) {
    if (m.ms < from) {
      downAt = m.down ? from : null
      continue
    }
    if (m.ms > to) break
    if (m.down && downAt === null) downAt = m.ms
    else if (!m.down && downAt !== null) {
      intervals.push([downAt, m.ms])
      downAt = null
    }
  }
  if (downAt !== null && to > downAt) intervals.push([downAt, to])
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))
  for (const s of spans) {
    const s0 = Math.max(s.onMs, from)
    const s1 = Math.min(s.offMs, to)
    if (s1 <= s0) continue
    markedTime += s1 - s0
    for (const [i0, i1] of intervals) heldInMarked += overlap(s0, s1, i0, i1)
  }
  const heldTotal = intervals.reduce((sum, [a, b]) => sum + (b - a), 0)
  const unmarked = Math.max(0, to - from - markedTime)

  const count = (r: MarkResult) => marks.filter((m) => m.result === r).length
  return {
    marks,
    onTime: count('on-time'),
    early: count('early'),
    late: count('late'),
    missed: count('missed'),
    held: markedTime > 0 ? heldInMarked / markedTime : 0,
    blurred: unmarked > 1 ? Math.max(0, heldTotal - heldInMarked) / unmarked : null,
  }
}
