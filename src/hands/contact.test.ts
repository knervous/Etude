import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { beforeAll, describe, expect, test } from 'vitest'
import { anglesOf, insideKey, penetration, Skin } from './audit'
import { fingerHand } from './fingering'
import { CHAINS, resetPose, solveFinger } from './ik'
import { keyCenter, keyDrop, KEYS } from './keyboard'
import { DEFAULT_PARAMS, planHand, sampleHand, type HandTrack } from './motion'
import type { HandNote } from './notes'
import { handScale, measureProfile, type HandProfile } from './profile'
import { parseHands, type Finger, type HandRig, type Side } from './rig'
import { placeHand } from './scene'

/**
 * The hands as they are drawn: the real model posed by the IK every 8 ms on synthetic passages, its skin
 * checked against the keys. Regression ceilings, measured with some room (the passages, not the library).
 */

const note = (id: string, pitch: number, onMs: number, durMs: number): HandNote => ({ id, pitch, onMs, offMs: onMs + durMs, grace: false })
const line = (prefix: string, pitches: number[], step: number) => pitches.map((p, i) => note(prefix + i, p, i * step, step))
const upDown = (from: number[]) => from.concat(from.slice(0, -1).reverse())
const FINGERS: Finger[] = [1, 2, 3, 4, 5]
const deg = 180 / Math.PI

interface Ceiling {
  /** Deepest any skin may go into a key it is not playing, mm. */
  deepest: number
  /** And into the key it plays, beyond the key's travel. */
  own: number
  /** Share of frames with skin more than 3 mm into such a key. */
  over3: number
  /** Furthest a finger may be from its key at the onset, mm. */
  miss: number
}

const PASSAGES: Array<[string, Side, HandNote[], Ceiling]> = [
  ['C major scale', 'right', line('s', upDown([60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84]), 180), { deepest: 8.5, own: 3.5, over3: 0.1, miss: 6 }],
  ['left-hand scale', 'left', line('l', upDown([36, 38, 40, 41, 43, 45, 47, 48, 50, 52, 53, 55, 57, 59, 60]), 180), { deepest: 9, own: 3.5, over3: 0.16, miss: 6 }],
  ['black-key melody', 'right', line('k', [66, 68, 70, 73, 75, 73, 70, 68, 66, 63, 61, 63, 66, 70, 68, 66], 220), { deepest: 1, own: 6.5, over3: 0.01, miss: 5.5 }],
  ['Alberti bass', 'left', line('a', [48, 55, 52, 55, 47, 55, 50, 55, 48, 55, 52, 55, 45, 52, 48, 52, 41, 48, 45, 48, 43, 50, 47, 50, 48, 55, 52, 55], 150), { deepest: 7, own: 1.5, over3: 0.04, miss: 6.5 }],
  ['leaps', 'left', line('j', [36, 48, 43, 55, 41, 53, 31, 43, 36, 48, 40, 52], 300), { deepest: 1, own: 1.5, over3: 0.01, miss: 1.5 }],
  ['chords', 'right', [[60, 64, 67], [65, 69, 72], [63, 67, 70], [61, 65, 68], [66, 70, 73], [62, 66, 69], [60, 64, 67, 72]].flatMap((c, i) => c.map((p, j) => note(`c${i}-${j}`, p, i * 500, 450))), { deepest: 6, own: 4, over3: 0.15, miss: 12.5 }],
]

let hands: Record<Side, HandRig>
let profile: HandProfile
const skins = {} as Record<Side, Skin>

beforeAll(async () => {
  const buf = readFileSync(new URL('../../public/hand.glb', import.meta.url))
  hands = await parseHands(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  const scale = handScale(hands.right, 185)
  profile = measureProfile(hands.right, scale)
  for (const side of ['left', 'right'] as const) {
    skins[side] = new Skin(hands[side])
    resetPose(hands[side])
    placeHand(hands[side], { x: 0, y: 100, z: 0, yaw: 0, pitch: 0, roll: 0 }, scale)
    skins[side].calibrate()
  }
})

function plan(side: Side, notes: HandNote[]): HandTrack {
  const fingers = new Map<string, Finger>()
  for (const [id, f] of fingerHand(side, notes).fingers) if (f) fingers.set(id, f)
  return planHand(side, [], notes, fingers, { tempo: 1, profile, params: DEFAULT_PARAMS })
}

/** Poses the rig for score time t: the wrist placed, every finger solved to its target. */
function pose(rig: HandRig, track: HandTrack, t: number) {
  const frame = sampleHand(track, t)
  placeHand(rig, frame.wrist, profile.scale)
  const miss = FINGERS.map((f) => solveFinger(rig, f, new Vector3(frame.tips[f].x, frame.tips[f].y, frame.tips[f].z)))
  rig.root.updateMatrixWorld(true)
  return { frame, miss }
}

interface Run {
  deepest: number
  /** Deepest a finger's skin goes into the key it plays (beyond its travel). */
  own: number
  over3: number
  miss: number
  stretch: number
  squash: number
  /** Worst excess over the root and hinge limits (degrees), and the largest root twist. */
  limit: number
  twist: number
}

function run(side: Side, notes: HandNote[]): Run {
  const track = plan(side, notes)
  const rig = hands[side]
  const skin = skins[side]
  const end = Math.max(...notes.map((n) => n.offMs)) + 400
  const r: Run = { deepest: 0, own: 0, over3: 0, miss: 0, stretch: 0, squash: Infinity, limit: 0, twist: 0 }
  let frames = 0
  for (let t = -400; t <= end; t += 8) {
    const { frame } = pose(rig, track, t)
    skin.update()
    const down = new Map(frame.down.map((d) => [d.pitch, d.depth]))
    // A finger's own key: the one it is striking, holding or leaving.
    const own: Partial<Record<Finger, number>> = {}
    for (const f of FINGERS) {
      const c = track.byFinger[f].find((c) => c.start <= t && t <= c.up)
      if (c) own[f] = c.pitch
    }
    const p = penetration(skin, down, own)
    const depth = p.worst?.depth ?? 0
    r.deepest = Math.max(r.deepest, depth)
    r.own = Math.max(r.own, p.own?.depth ?? 0)
    if (depth > 3) r.over3++
    const st = skin.stretch()
    r.stretch = Math.max(r.stretch, st.ratio)
    r.squash = Math.min(r.squash, st.squash)
    for (const f of FINGERS) {
      const a = anglesOf(rig, f)
      const spec = CHAINS[f]
      const over = (v: number, [lo, hi]: [number, number]) => Math.max(0, lo * deg - v, v - hi * deg)
      r.limit = Math.max(r.limit, over(a.flex, spec.flex), over(a.spread, spec.spread), over(a.hinge[0], spec.curl))
      r.twist = Math.max(r.twist, Math.abs(a.twist))
    }
    frames++
  }
  r.over3 /= frames
  // At each onset, the finger playing it is on its key.
  for (const c of track.contacts) r.miss = Math.max(r.miss, pose(rig, track, c.on).miss[c.finger - 1])
  return r
}

describe('keys as the audit sees them', () => {
  test('a point is inside a key by its shortest way out', () => {
    const c = keyCenter(60)
    expect(insideKey(60, 0, c, 1, -40)).toBe(0)
    expect(insideKey(60, 0, c, -2, -40)).toBeCloseTo(2, 6)
    expect(insideKey(61, 0, keyCenter(61), 10, -100)).toBeCloseTo(KEYS.blackHeight - 10, 6)
    expect(insideKey(61, 0, keyCenter(61) + 5, 5, -100)).toBeCloseTo(KEYS.blackWidth / 2 - 5, 6)
  })

  test('a key that is down has turned about its pivot', () => {
    const c = keyCenter(60)
    // Its front edge goes down the full dip, a point further back less.
    expect(insideKey(60, 1, c, -KEYS.dip + 0.5, -1)).toBe(0)
    expect(insideKey(60, 1, c, -keyDrop(-60) - 1, -60)).toBeCloseTo(1, 1)
  })
})

describe('hands against the keys', () => {
  for (const [name, side, notes, ceiling] of PASSAGES) {
    test(name, { timeout: 60_000 }, () => {
      const r = run(side, notes)
      // Skin stays out of the keys it is not playing (the passages' current worst, with a little room).
      expect(r.deepest).toBeLessThanOrEqual(ceiling.deepest)
      expect(r.over3).toBeLessThanOrEqual(ceiling.over3)
      expect(r.own).toBeLessThanOrEqual(ceiling.own)
      // Each note's finger is on its key at the onset.
      expect(r.miss).toBeLessThanOrEqual(ceiling.miss)
      // Joints stay within their limits, and the knuckle never turns about the finger.
      expect(r.limit).toBeLessThan(0.01)
      expect(r.twist).toBeLessThan(0.01)
      // The model's skin weights stretch the thumb's web (see the report); this only keeps it from growing.
      expect(r.stretch).toBeLessThan(6)
    })
  }
})
