import { describe, expect, test } from 'vitest'
import { etude, imaginaryBlackKeys, pair, PARNCUTT, triple, type State } from './cost'
import { fingerHand, orderedAssignments, solve, statesFor } from './fingering'
import { slicesOf, type HandNote, type Slice } from './notes'
import type { Finger } from './rig'

const note = (id: string, pitch: number, onMs: number, durMs = 250, printed?: Finger): HandNote => ({
  id, pitch, onMs, offMs: onMs + durMs, grace: false, ...(printed ? { printed } : {}),
})
/** A legato line: each note lasts until the next starts. */
const line = (pitches: number[], step = 250) => pitches.map((p, i) => note('n' + i, p, i * step, step))

describe('states', () => {
  test('no-crossing assignments', () => {
    expect(orderedAssignments(1)).toHaveLength(5)
    expect(orderedAssignments(2)).toHaveLength(10)
    expect(orderedAssignments(3)).toHaveLength(10)
    expect(orderedAssignments(5)).toEqual([[1, 2, 3, 4, 5]])
  })

  test('held notes take part in the ordering', () => {
    const slices = slicesOf([note('c', 60, 0, 1000), note('e', 64, 500)])
    expect(slices[1].held.map((n) => n.id)).toEqual(['c'])
    for (const s of statesFor(slices[1])) expect(s.struck[0]).toBeGreaterThan(s.held[0] as number)
  })

  test('imaginary black keys: E–F and B–C count two', () => {
    expect(imaginaryBlackKeys(65) - imaginaryBlackKeys(64)).toBe(2)
    expect(imaginaryBlackKeys(72) - imaginaryBlackKeys(71)).toBe(2)
    expect(imaginaryBlackKeys(62) - imaginaryBlackKeys(60)).toBe(2)
    expect(imaginaryBlackKeys(72) - imaginaryBlackKeys(60)).toBe(14)
  })
})

// The worked examples of Parncutt et al. (1997) check that the rules are transcribed as published.
describe('Parncutt et al. 1997', () => {
  const ev = (pitch: number, at: number): Slice => ({ onMs: at, notes: [note('p' + at, pitch, at)], held: [] })
  const st = (f: Finger): State => ({ struck: [f], held: [] })
  const two = (p1: number, f1: Finger, p2: number, f2: Finger) => pair(PARNCUTT, ev(p1, 0), st(f1), ev(p2, 1), st(f2))
  const three = (p1: number, f1: Finger, p2: number, f2: Finger, p3: number, f3: Finger) =>
    triple(PARNCUTT, ev(p1, 0), st(f1), ev(p2, 1), st(f2), ev(p3, 2), st(f3))

  test('two-note rules', () => {
    expect(two(62, 2, 72, 5)).toBe(12) // stretch 4 + large span 8
    expect(two(64, 3, 67, 1)).toBe(9) // small span 6 + stretch 2 + thumb passing 1 (the paper quotes the rules singly)
    expect(two(60, 1, 71, 3)).toBe(6) // large span 4 + stretch 2
    expect(two(60, 2, 67, 4)).toBe(10) // large span 6 + stretch 4
  })

  test('three-note rules', () => {
    expect(three(60, 2, 64, 1, 67, 2)).toBe(9)
    expect(three(60, 2, 64, 1, 67, 3)).toBe(6)
    expect(three(60, 3, 64, 1, 67, 2)).toBe(10)
    expect(three(60, 2, 65, 5, 60, 1)).toBe(1)
  })

  test('Fig. 6: A4–C4–A4–E5 is best played 4-1-2-5, at 15 points', () => {
    const r = solve(slicesOf(line([69, 60, 69, 76])), PARNCUTT)
    expect([...r.fingers.values()]).toEqual([4, 1, 2, 5])
    expect(r.cost).toBe(15)
  })

  test('C major scale, right hand', () => {
    expect([...solve(slicesOf(line([60, 62, 64, 65, 67, 69, 71, 72])), PARNCUTT).fingers.values()].join('')).toBe('12312345')
  })
})

const chord = (pitches: number[]) => pitches.map((p, i) => note('c' + i, p, 0, 500))
const scale = (root: number) => [2, 2, 1, 2, 2, 2, 1].reduce((a, s) => [...a, a[a.length - 1] + s], [root])
/** Fingers in note order (the solver visits left-hand notes in mirrored order). */
const handFingers = (side: 'left' | 'right', notes: HandNote[]) => {
  const f = fingerHand(side, notes).fingers
  return notes.map((n) => f.get(n.id)).join('')
}
const isBlack = (p: number) => [1, 3, 6, 8, 10].includes(p % 12)

// Textbook fingerings. Where several are taught (single-octave scales starting on a black key, the left-hand
// arpeggio) the tests check the property that matters instead of one answer.
describe('fingering (Etude rules)', () => {
  test('major scales, right hand', () => {
    for (const root of [60, 67, 62, 69, 64, 71]) expect(handFingers('right', line(scale(root)))).toBe('12312345')
    expect(handFingers('right', line(scale(65)))).toBe('12341234')
    expect(handFingers('right', line(scale(60).reverse()))).toBe('54321321')
  })

  test('major scales, left hand', () => {
    for (const root of [48, 55, 50, 57, 52, 53]) expect(handFingers('left', line(scale(root)))).toBe('54321321')
    expect(handFingers('left', line(scale(59)))).toBe('43214321')
    expect(handFingers('left', line(scale(48).reverse()))).toBe('12312345')
  })

  test('flat-key scales keep the thumb off the black keys', () => {
    for (const root of [70, 63, 68]) {
      const notes = line(scale(root))
      const f = fingerHand('right', notes).fingers
      for (const n of notes) if (isBlack(n.pitch)) expect(f.get(n.id)).not.toBe(1)
    }
  })

  test('five-finger tunes stay in position', () => {
    expect(handFingers('right', line([60, 62, 64, 65, 67, 65, 64, 62, 60]))).toBe('123454321')
    expect(handFingers('right', line([64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62]))).toBe('334554321123322')
  })

  test('accompaniment patterns and arpeggios', () => {
    expect(handFingers('left', line([48, 55, 52, 55, 48, 55, 52, 55]))).toBe('51315131')
    expect(handFingers('right', line([60, 64, 67, 72, 76, 79, 84]))).toBe('1231235')
  })

  test('chords', () => {
    expect(handFingers('right', chord([60, 64, 67]))).toBe('135')
    expect(handFingers('left', chord([48, 52, 55]))).toBe('531')
    expect(handFingers('right', chord([63, 67, 70]))).toBe('135')
    expect(handFingers('right', chord([61, 65, 68]))).toBe('135')
    expect(handFingers('left', chord([44, 48, 51]))).toBe('531')
    expect(handFingers('right', chord([67, 79]))).toBe('15')
    expect(handFingers('left', chord([43, 55]))).toBe('51')
    expect(handFingers('right', chord([60, 64, 72]))).toBe('125')
  })

  test('deterministic', () => {
    const notes = line([60, 64, 67, 72, 71, 67, 65, 62, 60, 59, 60])
    const a = fingerHand('right', notes)
    const b = fingerHand('right', notes.map((n) => ({ ...n })))
    expect([...b.fingers]).toEqual([...a.fingers])
    expect(b.cost).toBe(a.cost)
  })

  test('printed fingerings are kept', () => {
    const r = fingerHand('right', [note('a', 60, 0), note('b', 62, 250, 250, 4), note('c', 64, 500)])
    expect(r.fingers.get('b')).toBe(4)
  })

  test('a held key keeps its finger, and no other note uses that finger meanwhile', () => {
    const notes = [note('c', 60, 0, 1500), note('e', 64, 500, 500), note('g', 67, 1000, 500)]
    const r = fingerHand('right', notes)
    const held = r.fingers.get('c')
    expect(r.fingers.get('e')).not.toBe(held)
    expect(r.fingers.get('g')).not.toBe(held)
    r.states.slice(1).forEach((s) => expect(s.held[0]).toBe(held))
  })

  test('a long line is fast', () => {
    let p = 60
    let seed = 12345
    const pitches: number[] = []
    for (let i = 0; i < 1500; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      p = Math.max(48, Math.min(84, p + (seed % 9) - 4))
      pitches.push(p)
    }
    const t0 = performance.now()
    fingerHand('right', line(pitches, 150), etude())
    expect(performance.now() - t0).toBeLessThan(1000)
  })
})
