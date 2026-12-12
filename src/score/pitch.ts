/** Spelling MIDI pitches for the staff: letter, accidental and octave, and the diatonic distance between notes. */

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B']
const NATURAL = [0, 2, 4, 5, 7, 9, 11]
// Black keys spelled with sharps or with flats; white keys are naturals either way.
const SHARP_LETTER = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6]
const FLAT_LETTER = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6]
// With no key signature: the spellings most common in tonal music (C♯ E♭ F♯ A♭ B♭).
const NEUTRAL_LETTER = [0, 0, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6]

export type KeyPreference = 'sharps' | 'flats' | 'neutral'

export interface Spelled {
  /** 0 = C ... 6 = B */
  letter: number
  /** -2..2 semitones from the natural */
  accidental: number
  octave: number
}

export function spell(pitch: number, prefer: KeyPreference = 'neutral'): Spelled {
  const pc = ((pitch % 12) + 12) % 12
  const letter = (prefer === 'sharps' ? SHARP_LETTER : prefer === 'flats' ? FLAT_LETTER : NEUTRAL_LETTER)[pc]
  const octave = Math.floor(pitch / 12) - 1
  return { letter, accidental: pc - NATURAL[letter], octave }
}

/** Spelling from a note's written letter (MEI pname) and octave, with its sounding pitch to recover the accidental. */
export function fromWritten(pname: string, oct: number, pitch: number): Spelled {
  const letter = LETTERS.indexOf(pname.toUpperCase())
  const natural = (oct + 1) * 12 + NATURAL[letter]
  return { letter, accidental: pitch - natural, octave: oct }
}

/** Staff position: one step per line or space. */
export function diatonic(s: Spelled): number {
  return s.octave * 7 + s.letter
}

const SIGN: Record<number, string> = { [-2]: '𝄫', [-1]: '♭', 0: '', 1: '♯', 2: '𝄪' }

/**
 * Where a key being played goes on a staff: how many steps (half staff spaces) above the line a clef names,
 * and the sign it needs given the key signature (`accidentals` by letter, C = 0), '' when the key gives it.
 */
export function onStaff(pitch: number, clefPitch: number, accidentals: readonly number[]): { steps: number; letter: number; sign: string } {
  const prefer: KeyPreference = accidentals.some((v) => v > 0) ? 'sharps' : accidentals.some((v) => v < 0) ? 'flats' : 'neutral'
  const s = spell(pitch, prefer)
  const sign = s.accidental === (accidentals[s.letter] ?? 0) ? '' : s.accidental === 0 ? '♮' : SIGN[s.accidental] ?? ''
  return { steps: diatonic(s) - clefPitch, letter: diatonic(s), sign }
}

export function nameOf(s: Spelled): string {
  return `${LETTERS[s.letter]}${SIGN[s.accidental] ?? ''}${s.octave}`
}

/**
 * A note's letter name with its accidental and no octave (C, F♯, B♭), as written when the written letter is
 * known. Octave-transposing clefs do not matter: the accidental is taken within the octave.
 */
export function pitchClassName(pitch: number, pname?: string, prefer: KeyPreference = 'neutral'): string {
  const letter = pname ? LETTERS.indexOf(pname.toUpperCase()) : -1
  if (letter >= 0) {
    const accidental = ((((pitch % 12) - NATURAL[letter]) % 12) + 18) % 12 - 6
    if (Math.abs(accidental) <= 2) return `${LETTERS[letter]}${SIGN[accidental] ?? ''}`
  }
  const s = spell(pitch, prefer)
  return `${LETTERS[s.letter]}${SIGN[s.accidental] ?? ''}`
}

export function noteName(pitch: number, prefer: KeyPreference = 'neutral'): string {
  return nameOf(spell(pitch, prefer))
}

/** A short explanation of a wrong key, in reading terms, relative to the note that was expected. */
export function describeMiss(played: number, expected: number, expectedSpelling?: Spelled, prefer: KeyPreference = 'neutral'): string {
  const diff = played - expected
  const want = expectedSpelling ?? spell(expected, prefer)
  const got = spell(played, prefer)
  const steps = diatonic(got) - diatonic(want)
  const dir = diff > 0 ? 'high' : 'low'
  if (diff !== 0 && diff % 12 === 0) {
    const octaves = Math.abs(diff / 12)
    return `${octaves === 1 ? 'An octave' : `${octaves} octaves`} too ${dir}: ${nameOf(want)}`
  }
  if (steps === 0) return `Right ${diatonicIsLine(want) ? 'line' : 'space'}, wrong accidental: ${nameOf(want)}. Check the key signature`
  if (Math.abs(steps) === 1) return `One step too ${dir}: ${nameOf(want)} is on a ${diatonicIsLine(want) ? 'line' : 'space'}`
  if (Math.abs(diff) === 1) return `A semitone too ${dir}: ${nameOf(want)}`
  return `You played ${nameOf(got)}; the note is ${nameOf(want)}`
}

/**
 * Whether a note sits on a line. In treble, bass, alto and tenor clef the lines (E4 G4 B4 D5 F5, G2 B2 D3 F3 A3, ...)
 * all have even diatonic numbers, and ledger lines continue the pattern.
 */
function diatonicIsLine(s: Spelled): boolean {
  return diatonic(s) % 2 === 0
}
