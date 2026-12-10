import { describe, expect, test } from 'vitest'
import { fingerHand } from './fingering'
import { keyDrop } from './keyboard'
import { DEFAULT_PARAMS, minJerk, planHand, sampleHand, strain, wristAt, type HandTrack } from './motion'
import type { HandNote } from './notes'
import { DEFAULT_PROFILE } from './profile'
import type { Finger, Side } from './rig'

const note = (id: string, pitch: number, onMs: number, durMs: number): HandNote => ({ id, pitch, onMs, offMs: onMs + durMs, grace: false })
const line = (prefix: string, pitches: number[], step: number) => pitches.map((p, i) => note(prefix + i, p, i * step, step))

function plan(side: Side, notes: HandNote[], tempo = 1): HandTrack {
  const fingers = new Map<string, Finger>()
  for (const [id, f] of fingerHand(side, notes).fingers) if (f) fingers.set(id, f)
  return planHand(side, [], notes, fingers, { tempo, profile: DEFAULT_PROFILE, params: DEFAULT_PARAMS })
}

const pieces: Array<[string, Side, HandNote[]]> = [
  ['scale', 'right', line('s', [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 77, 76, 74, 72, 71, 69, 67, 65, 64, 62, 60], 180)],
  ['fast scale', 'right', line('f', [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84, 83, 81, 79, 77, 76, 74, 72, 71, 69, 67, 65, 64, 62, 60], 110)],
  ['black keys', 'right', line('k', [66, 68, 70, 73, 75, 73, 70, 68, 66, 63, 61, 63, 66, 70, 68, 66], 220)],
  ['leaps', 'left', line('l', [36, 48, 43, 55, 41, 53, 31, 43, 36], 300)],
  ['chords', 'right', [[60, 64, 67], [65, 69, 72], [63, 67, 70], [61, 65, 68], [60, 64, 67, 72]].flatMap((c, i) => c.map((p, j) => note(`c${i}-${j}`, p, i * 500, 450)))],
  ['repeats', 'right', line('r', [67, 67, 67, 67, 65, 65, 65, 65, 64], 120)],
]

describe('motion', () => {
  test('minimum-jerk easing starts and ends at rest', () => {
    expect(minJerk(0)).toBe(0)
    expect(minJerk(1)).toBe(1)
    expect(minJerk(0.5)).toBeCloseTo(0.5)
    const v = (u: number) => (minJerk(u + 1e-4) - minJerk(u)) / 1e-4
    expect(v(0)).toBeLessThan(0.01)
    expect(v(0.9999)).toBeLessThan(0.01)
  })

  test('left-hand broken octaves and 1-5-8 arpeggios stay in one stationary hand position', () => {
    const broken = plan('left', line('o', [36, 48, 36, 48, 36, 43, 48, 43, 36, 48], 180))
    expect(broken.positions).toHaveLength(1)
  })

  for (const [name, side, notes] of pieces) {
    describe(name, () => {
      const track = plan(side, notes)

      test('the same notes give the same motion', () => {
        const again = plan(side, notes.map((n) => ({ ...n })))
        expect(JSON.stringify(again.positions)).toBe(JSON.stringify(track.positions))
        for (const t of [0, 77, 333, 1000, 1999]) expect(JSON.stringify(sampleHand(again, t))).toBe(JSON.stringify(sampleHand(track, t)))
      })

      test('every note is pressed to the key bottom by its finger at its onset', () => {
        for (const c of track.contacts) {
          const frame = sampleHand(track, c.on)
          const tip = frame.tips[c.finger]
          expect(tip.x).toBeCloseTo(c.at.x, 6)
          expect(tip.z).toBeCloseTo(c.at.z, 6)
          // To the bottom of the key's travel where the finger is on it (keys pivot, so short of the dip at the front edge).
          expect(tip.y).toBeCloseTo(c.at.y - keyDrop(c.at.z), 6)
          expect(frame.down.find((d) => d.pitch === c.pitch)?.depth).toBeCloseTo(1, 6)
        }
      })

      test('hands and fingers move continuously', () => {
        const end = Math.max(...notes.map((n) => n.offMs)) + 400
        let prev = sampleHand(track, -2)
        let prevWrist = wristAt(track, -2)
        for (let t = 0; t <= end; t += 2) {
          const frame = sampleHand(track, t)
          const wrist = wristAt(track, t)
          expect(Math.hypot(wrist.x - prevWrist.x, wrist.y - prevWrist.y, wrist.z - prevWrist.z)).toBeLessThan(8)
          for (const f of [1, 2, 3, 4, 5] as Finger[]) {
            const a = prev.tips[f]
            const b = frame.tips[f]
            expect(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), `${name} finger ${f} at ${t} ms`).toBeLessThan(12)
          }
          prev = JSON.parse(JSON.stringify(frame))
          prevWrist = wrist
        }
      })

      // At 1 ms steps the second difference is the acceleration in mm/ms² (1 mm/ms² = 1000 m/s²). The
      // planned motions peak far lower (a 25 mm keystroke in 110 ms: about 0.01); a jump in position or
      // velocity anywhere, such as at a phase boundary, would show as several mm/ms².
      test('fingertips and wrist move without jolts', () => {
        const end = Math.max(...notes.map((n) => n.offMs)) + 400
        const at = (t: number) => sampleHand(track, t)
        let a = at(-401)
        let b = at(-400)
        let wa = wristAt(track, -401)
        let wb = wristAt(track, -400)
        for (let t = -399; t <= end; t++) {
          const c = at(t)
          const wc = wristAt(track, t)
          for (const f of [1, 2, 3, 4, 5] as Finger[]) {
            const [p, q, r] = [a.tips[f], b.tips[f], c.tips[f]]
            expect(Math.hypot(r.x - 2 * q.x + p.x, r.y - 2 * q.y + p.y, r.z - 2 * q.z + p.z), `${name} finger ${f} at ${t} ms`).toBeLessThan(1.2)
          }
          expect(Math.hypot(wc.x - 2 * wb.x + wa.x, wc.y - 2 * wb.y + wa.y, wc.z - 2 * wb.z + wa.z), `${name} wrist at ${t} ms`).toBeLessThan(0.05)
          expect(Math.hypot(wc.x - wb.x, wc.y - wb.y, wc.z - wb.z), `${name} wrist speed at ${t} ms`).toBeLessThan(1.8)
          a = JSON.parse(JSON.stringify(b))
          b = JSON.parse(JSON.stringify(c))
          wa = wb
          wb = wc
        }
      })

      test('keys go down and up with the fingers on them', () => {
        for (const c of track.contacts) {
          for (let t = c.peak; t <= c.off; t += 3) {
            const frame = sampleHand(track, t)
            const depth = frame.down.find((d) => d.pitch === c.pitch)?.depth ?? 0
            if (depth > 0) expect(frame.tips[c.finger].y).toBeCloseTo(c.at.y - depth * c.drop, 6)
          }
        }
      })

      test('every note is within reach of the hand as it is at the onset', () => {
        // The hand may glide through a position or leave it early, but not so that a key it plays there
        // ends up much further out of reach than where the hand was fitted for it.
        for (const c of track.contacts) {
          const bottom = { x: c.at.x, y: c.at.y - c.drop, z: c.at.z }
          const fit = strain(track, track.positions[c.position].wrist, c.finger, bottom)
          expect(strain(track, wristAt(track, c.on), c.finger, bottom), `${name} ${c.pitch} at ${c.on}`).toBeLessThanOrEqual(Math.max(4, fit + 3) + 1e-9)
        }
      })
    })
  }
})
