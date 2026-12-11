import type { Finger } from './rig'

/** A note's finger as the staff shows it: the one in force, where it comes from, and the good alternatives. */
export interface ShownFinger {
  finger: Finger
  source: 'user' | 'printed' | 'suggested'
  /** Every finger the hand can play the note with here, cheapest first (the one in force included). */
  choices: Finger[]
  /** How many of `choices` are good alternatives: within a few points of the best. */
  good: number
  /** A pinned finger (the player's or the printed one) that could not be kept with the notes around it. */
  conflict?: { finger: Finger; from: 'user' | 'printed' }
}

/**
 * Fingers the player chose for notes, per piece, kept in this browser (and in backups, which take every
 * `etude.` key). Keyed by engraved note (glyph id), so every pass through a repeat shares the choice.
 */

export const PINS_KEY = 'etude.fingering.v1'

/** Piece id → glyph id → the finger chosen and when (ms since 1970; the newer wins when backups merge). */
export type StoredPins = Record<string, Record<string, { f: Finger; at: number }>>

let version = 0

function read(): StoredPins {
  try {
    const raw = localStorage.getItem(PINS_KEY)
    const v = raw ? JSON.parse(raw) : {}
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as StoredPins) : {}
  } catch {
    return {}
  }
}

/** The player's fingers for one piece, by glyph id. */
export function pinsFor(pieceId: string | undefined): Map<string, Finger> {
  const out = new Map<string, Finger>()
  if (!pieceId) return out
  for (const [glyph, pin] of Object.entries(read()[pieceId] ?? {})) {
    if (pin && pin.f >= 1 && pin.f <= 5) out.set(glyph, pin.f)
  }
  return out
}

/** Sets (or with null, clears) the player's finger for one engraved note. */
export function setPin(pieceId: string, glyph: string, finger: Finger | null, now = Date.now()): void {
  const all = read()
  const piece = { ...(all[pieceId] ?? {}) }
  if (finger) piece[glyph] = { f: finger, at: now }
  else delete piece[glyph]
  if (Object.keys(piece).length) all[pieceId] = piece
  else delete all[pieceId]
  try {
    localStorage.setItem(PINS_KEY, JSON.stringify(all))
  } catch {
    // Storage full or unavailable: the choice holds until the page reloads.
  }
  version++
}

/** Changes whenever a pin is set or cleared here, so a plan made from the old pins can tell it is stale. */
export function pinsVersion(): number {
  return version
}

/** Two stores of pins merged: every note either has, the newer choice where both do. */
export function mergePins(here: StoredPins, incoming: StoredPins): StoredPins {
  const out: StoredPins = {}
  for (const [piece, notes] of Object.entries(here)) out[piece] = { ...notes }
  for (const [piece, notes] of Object.entries(incoming)) {
    const mine = (out[piece] ??= {})
    for (const [glyph, pin] of Object.entries(notes ?? {})) {
      if (!pin || !(pin.f >= 1 && pin.f <= 5)) continue
      if (!mine[glyph] || (pin.at ?? 0) > (mine[glyph].at ?? 0)) mine[glyph] = pin
    }
  }
  return out
}
