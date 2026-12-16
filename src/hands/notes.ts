import { handOf } from '../score/build'
import type { Score } from '../score/types'
import type { Finger, Side } from './rig'

/** A note as one hand plays it. Times are score ms. */
export interface HandNote {
  id: string
  pitch: number
  onMs: number
  offMs: number
  grace: boolean
  /** Finger printed in the score, kept as a constraint. */
  printed?: Finger
  /** Finger the player chose for this note, kept as a constraint ahead of the printed one. */
  user?: Finger
}

/** Notes one hand strikes together, lowest first, and the notes it is still holding down at that moment. */
export interface Slice {
  onMs: number
  notes: HandNote[]
  held: HandNote[]
}

/**
 * Which hand plays each note of a part. A two-staff part gives the upper staff to the right hand and the
 * lower to the left; a single staff goes to the hand chosen for it, else to the right hand unless it sits mostly
 * below middle C.
 */
export function splitHands(score: Score, partIndex: number, chosen?: Side): Record<Side, HandNote[]> {
  const part = score.parts[partIndex]
  const out: Record<Side, HandNote[]> = { left: [], right: [] }
  if (!part) return out
  const notes = score.notes.filter((n) => part.staves.includes(n.staff))
  let single: Side = chosen ?? 'right'
  if (part.staves.length !== 2 && notes.length && !chosen) {
    const sorted = notes.map((n) => n.pitch).sort((a, b) => a - b)
    single = sorted[sorted.length >> 1] < 57 ? 'left' : 'right'
  }
  for (const n of notes) {
    const side = handOf(score, n.staff) ?? single
    out[side].push({
      id: n.id,
      pitch: n.pitch,
      onMs: n.onMs,
      offMs: n.onMs + n.durMs,
      grace: n.grace,
      ...(n.finger && n.finger >= 1 && n.finger <= 5 ? { printed: n.finger as Finger } : {}),
    })
  }
  for (const side of ['left', 'right'] as const) out[side].sort((a, b) => a.onMs - b.onMs || a.pitch - b.pitch)
  return out
}

/** Groups a hand's notes into slices. Notes starting within `tolMs` of each other are one chord. */
export function slicesOf(notes: HandNote[], tolMs = 2): Slice[] {
  const slices: Slice[] = []
  for (const n of notes) {
    const last = slices[slices.length - 1]
    if (last && n.onMs - last.onMs <= tolMs) last.notes.push(n)
    else slices.push({ onMs: n.onMs, notes: [n], held: [] })
  }
  // Held notes: struck earlier and still down when this slice starts (a little slack for notation rounding).
  const active: HandNote[] = []
  for (const s of slices) {
    s.notes.sort((a, b) => a.pitch - b.pitch)
    for (let i = active.length - 1; i >= 0; i--) if (active[i].offMs <= s.onMs + 5) active.splice(i, 1)
    s.held = active.filter((h) => !s.notes.some((n) => n.pitch === h.pitch)).sort((a, b) => a.pitch - b.pitch)
    active.push(...s.notes)
  }
  return slices
}
