/**
 * Physical keyboard layout in millimetres for a conventional (DS6.5) keyboard. x runs along the keyboard
 * (rising pitch) from the left edge of A0; y is up from the white key tops; z runs towards the player from
 * the front edge of the white keys.
 *
 * Sources: octave 165.1 mm (DS Standard Foundation; Steingraeber); black keys stand ½ in (12.7 mm) above the
 * naturals (Steinway service notes, K. Webb 2012); key dip 0.400 in ≈ 10 mm (Steinway technical reference);
 * white keytops about 150 mm long with a 2 in (50.8 mm) head, so the black keys start about 55 mm back.
 */
export const KEYS = {
  /** One white key including its share of the gap: an octave is 7 of these. */
  whitePitch: 165.1 / 7,
  whiteGap: 1.0,
  whiteLength: 150,
  whiteHeight: 22,
  /** Black key width at its base; the top is narrower (about 9.8 mm). */
  blackWidth: 11.6,
  blackTopWidth: 9.8,
  blackLength: 95,
  /** How far the top of a black key stands above the top of the white keys. */
  blackHeight: 12.7,
  /** Key travel at the front edge of a white key (key dip is set and measured there). */
  dip: 10,
  /** Keys pivot this far behind the back of the white keys, so a key goes down less the further back it is played. */
  pivot: 250,
  lowest: 21,
  highest: 108,
}

const BLACK_PCS = new Set([1, 3, 6, 8, 10])

export function isBlack(pitch: number): boolean {
  return BLACK_PCS.has(((pitch % 12) + 12) % 12)
}

/** White keys below this one, counting from A0. */
function whiteIndex(pitch: number): number {
  const pc = ((pitch % 12) + 12) % 12
  const octave = Math.floor(pitch / 12)
  const whitesBefore = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6][pc]
  // A0 (21) is white key 0; C1 (24) is white key 2.
  return octave * 7 + whitesBefore - 12
}

/**
 * Black keys are not centred on the gaps between white keys. Builders keep the white fronts equal and split
 * the back of C–E into five equal slots and F–B into seven (patent US11114077B2; MathPages "Piano Keys"),
 * which moves C♯ and D♯ apart by W/10 each and F♯ and A♯ by W/7, with G♯ centred. Measured keyboards
 * (Ceccarini, CA2921912A1) agree within about 0.15 mm. Offsets are from the gap, in white-key pitches.
 */
const BLACK_OFFSET: Record<number, number> = { 1: -1 / 10, 3: 1 / 10, 6: -1 / 7, 8: 0, 10: 1 / 7 }

/** Centre of the key in x (mm). */
export function keyCenter(pitch: number): number {
  const w = KEYS.whitePitch
  if (!isBlack(pitch)) return (whiteIndex(pitch) + 0.5) * w
  const pc = ((pitch % 12) + 12) % 12
  return (whiteIndex(pitch - 1) + 1 + BLACK_OFFSET[pc]) * w
}

export function keyWidth(pitch: number): number {
  return isBlack(pitch) ? KEYS.blackWidth : KEYS.whitePitch - KEYS.whiteGap
}

/** z of the front edge of a black key. */
export const BLACK_FRONT = -(KEYS.whiteLength - KEYS.blackLength)

/** How far the top of a key goes down at z (mm) when the key is down by `depth` (0–1): it turns about its pivot. */
export function keyDrop(z: number, depth = 1): number {
  const arm = z + KEYS.whiteLength + KEYS.pivot
  return arm * Math.sin(depth * Math.atan2(KEYS.dip, KEYS.whiteLength + KEYS.pivot))
}
