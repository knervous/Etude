import { describe, expect, it } from 'vitest'
import { describeMiss, diatonic, fromWritten, noteName, onStaff, pitchClassName, spell } from './pitch'

describe('pitch spelling', () => {
  it('names notes in the preferred spelling', () => {
    expect(noteName(60)).toBe('C4')
    expect(noteName(61)).toBe('C♯4')
    expect(noteName(70)).toBe('B♭4')
    expect(noteName(70, 'sharps')).toBe('A♯4')
    expect(noteName(66, 'flats')).toBe('G♭4')
  })

  it('recovers accidentals from the written letter', () => {
    const s = fromWritten('f', 4, 66)
    expect(s).toEqual({ letter: 3, accidental: 1, octave: 4 })
    expect(diatonic(s) - diatonic(spell(64))).toBe(1)
  })

  it('explains misses in reading terms', () => {
    expect(describeMiss(72, 60)).toBe('An octave too high: C4')
    expect(describeMiss(65, 66, fromWritten('f', 4, 66))).toBe('Right space, wrong accidental: F♯4. Check the key signature')
    expect(describeMiss(64, 65)).toBe('One step too low: F4 is on a space')
    expect(describeMiss(67, 64)).toBe('You played G4; the note is E4')
  })
})

it('names pitch classes by their written letter', () => {
  expect(pitchClassName(66, 'f')).toBe('F♯')
  expect(pitchClassName(66, 'g')).toBe('G♭')
  expect(pitchClassName(60, 'b')).toBe('B♯')
  expect(pitchClassName(48, 'c')).toBe('C')
  expect(pitchClassName(70)).toBe('B♭')
  expect(pitchClassName(61, 'e')).toBe('C♯') // a written letter that cannot be right falls back to spelling
})

describe('a played key on the staff', () => {
  const TREBLE_G = 32 // G4, the line a treble clef names
  const BASS_F = 24 // F3, the line a bass clef names
  const E_FLAT_MAJOR = [0, 0, -1, 0, 0, -1, -1]
  it('counts steps from the line the clef names', () => {
    expect(onStaff(67, TREBLE_G, [0, 0, 0, 0, 0, 0, 0])).toMatchObject({ steps: 0, sign: '' })
    expect(onStaff(60, TREBLE_G, [0, 0, 0, 0, 0, 0, 0]).steps).toBe(-4)
    expect(onStaff(57, BASS_F, [0, 0, 0, 0, 0, 0, 0]).steps).toBe(2)
  })
  it('writes a sign only where the key signature does not give it', () => {
    expect(onStaff(63, TREBLE_G, E_FLAT_MAJOR).sign).toBe('')
    expect(onStaff(64, TREBLE_G, E_FLAT_MAJOR).sign).toBe('♮')
    expect(onStaff(61, TREBLE_G, E_FLAT_MAJOR).sign).toBe('♭')
    expect(onStaff(66, TREBLE_G, [0, 0, 0, 1, 0, 0, 0]).sign).toBe('')
    expect(onStaff(66, TREBLE_G, [0, 0, 0, 0, 0, 0, 0]).sign).toBe('♯')
  })
})
