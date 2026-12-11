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

describe('flexible fingering', () => {
  const pinAt = (notes: HandNote[], id: string, f: Finger) => notes.map((n) => (n.id === id ? { ...n, user: f } : n))

  test("each note's alternatives cost exactly what the best fingering through them costs", () => {
    const pieces = [
      line([60, 64, 62, 65, 64, 67, 65, 69, 67, 72]),
      line([64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62]),
      [note('c', 60, 0, 1000), note('e', 64, 0, 500), note('g', 67, 500, 500), note('a', 69, 1000), note('f', 65, 1250)],
    ]
    for (const notes of pieces) {
      const free = fingerHand('right', notes)
      for (const n of notes) {
        const list = free.candidates.get(n.id)!
        // (Equal-cost fingerings can tie: the chosen finger is among those at no extra cost.)
        expect(list[0].regret).toBe(0)
        expect(list.find((c) => c.finger === free.fingers.get(n.id))?.regret).toBe(0)
        for (const { finger, regret } of list) {
          const pinned = fingerHand('right', pinAt(notes, n.id, finger))
          expect(pinned.fingers.get(n.id)).toBe(finger)
          expect(pinned.cost - free.cost).toBeCloseTo(regret, 1)
        }
      }
    }
  })

  test("the player's finger wins over the printed one, and the solver follows it", () => {
    const notes = [note('a', 60, 0), note('b', 62, 250, 250, 2), note('c', 64, 500)]
    const r = fingerHand('right', pinAt(notes, 'b', 3))
    expect(r.fingers.get('b')).toBe(3)
    expect(r.source.get('b')).toBe('user')
    expect(r.source.get('a')).toBe('suggested')
    expect(r.fingers.get('a')).not.toBe(3)
  })

  test('a pinned note still offers its other fingers, priced as if its pin were lifted', () => {
    const notes = line([60, 62, 64, 65, 67, 65, 64, 62, 60])
    const free = fingerHand('right', notes)
    const id = notes[4].id
    const other = free.candidates.get(id)!.find((c) => c.finger !== free.fingers.get(id))!
    const pinned = fingerHand('right', pinAt(notes, id, other.finger))
    // Clicking on cycles through every playable finger, not just the pinned one.
    const list = pinned.candidates.get(id)!
    expect(list.length).toBeGreaterThan(1)
    expect(list.find((c) => c.finger === other.finger)?.regret).toBe(0)
    // With the pin lifted, the free solve's finger is the best again: it costs nothing extra.
    expect(list.find((c) => c.finger === free.fingers.get(id))!.regret).toBeCloseTo(0, 1)
    expect(pinned.cost - free.cost).toBeCloseTo(other.regret, 1)
  })

  test('of pins that cannot all be kept, only as few as needed are dropped', () => {
    // Printed 3-2-5 on C-E-G: 3 under 2 crosses, so one of those two goes; the 5 on G stays printed.
    const chord = [note('c', 60, 0, 500, 3), note('e', 64, 0, 500, 2), note('g', 67, 0, 500, 5)]
    const r = fingerHand('right', chord)
    expect(r.conflicts).toHaveLength(1)
    expect(r.source.get('g')).toBe('printed')
    expect(r.fingers.get('g')).toBe(5)
  })

  test('pins that cannot all be kept are dropped one at a time and reported, printed ones first', () => {
    // A chord printed 2 under 1 cannot be played without crossing: one mark goes, the other stays.
    const chord = [note('lo', 60, 0, 500, 2), note('hi', 64, 0, 500, 1)]
    const r = fingerHand('right', chord)
    expect(r.conflicts).toHaveLength(1)
    const kept = r.conflicts[0] === 'lo' ? 'hi' : 'lo'
    expect(r.source.get(kept)).toBe('printed')
    // A player's pin outranks a printed one in the same conflict.
    const mixed = fingerHand('right', pinAt(chord, 'lo', 2))
    expect(mixed.conflicts).toEqual(['hi'])
    expect(mixed.fingers.get('lo')).toBe(2)
  })

  test('the taught arpeggio fingering wins clearly at every hand size, not by a near-tie', () => {
    // With Balliauw et al.'s crossing limits the thumb passes under the third finger across a fourth within
    // its range, so 1-2-3-1-2-3-5 beats the next fingering by more than a point (it was a tie under Parncutt's).
    const notes = line([60, 64, 67, 72, 76, 79, 84])
    for (const size of ['small', 'medium', 'large'] as const) {
      const r = fingerHand('right', notes, etude(size))
      expect(notes.map((n) => r.fingers.get(n.id)).join('')).toBe('1231235')
      for (const n of notes) for (const c of r.candidates.get(n.id)!) if (c.finger !== r.fingers.get(n.id)) expect(c.regret).toBeGreaterThan(1)
    }
  })

  test('a bigger hand never pays more for the same wide stretch', () => {
    const tenth = [note('c', 60, 0, 500), note('e', 76, 0, 500)]
    const costs = (['small', 'medium', 'large'] as const).map((h) => fingerHand('right', tenth, etude(h)).cost)
    expect(costs[1]).toBeLessThanOrEqual(costs[0])
    expect(costs[2]).toBeLessThanOrEqual(costs[1])
    expect(costs[0]).toBeGreaterThan(costs[2])
  })
})
