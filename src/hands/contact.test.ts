import { readFileSync } from 'node:fs'
import { Euler, Quaternion, Vector3 } from 'three'
import { beforeAll, describe, expect, test } from 'vitest'
import { anglesOf, insideKey, penetration, Skin } from './audit'
import { fingerHand } from './fingering'
import { CHAINS, resetPose } from './ik'
import { keyCenter, keyDrop, KEYS } from './keyboard'
import { DEFAULT_PARAMS, planHand, sampleHand, type HandTrack } from './motion'
import type { HandNote } from './notes'
import { handScale, measureProfile, type HandProfile } from './profile'
import { parseHands, type Finger, type HandRig, type Side } from './rig'
import { placeHand } from './scene'
import { poseHand, type Warm } from './pose'
import { BAKE_CHUNK, BAKE_STEP } from './bake'

/**
 * The hands as they are drawn: the real model posed by the IK every 8 ms on synthetic passages, its skin
 * checked against the keys. Regression ceilings, measured with some room (the passages, not the library),
 * for the MHR-based hand: its fingertips are as broad as real ones (16–20 mm against a 22.6 mm key), so a
 * pad can rest a few millimetres over a neighbouring key's edge while its own key is down.
 */

const note = (id: string, pitch: number, onMs: number, durMs: number): HandNote => ({ id, pitch, onMs, offMs: onMs + durMs, grace: false })
const line = (prefix: string, pitches: number[], step: number) => pitches.map((p, i) => note(prefix + i, p, i * step, step))
const upDown = (from: number[]) => from.concat(from.slice(0, -1).reverse())
const FINGERS: Finger[] = [1, 2, 3, 4, 5]
const deg = 180 / Math.PI

/**
 * Targets from the research, the same for every passage (no per-passage ceilings):
 * - skin presses into a key (its own beyond the key's travel, or any other) no further than a fingertip pad
 *   compresses under ordinary key forces, 3 mm (Serina et al. 1997; Pawluk & Howe 1999);
 * - at its onset each note's finger is within half a black key's width of its planned contact, so the contact is
 *   on the key's top whatever the key;
 * - joints stay in their hard ranges, MCP knuckles never twist, and the thumb's CMC swings no further than the
 *   largest Crisco et al. (2015) measured in 44 hands, 77°.
 */
const PAD = 3
const ON_KEY = KEYS.blackWidth / 2
const THUMB_SWING = 77

const PASSAGES: Array<[string, Side, HandNote[]]> = [
  ['C major scale', 'right', line('s', upDown([60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84]), 180)],
  ['left-hand scale', 'left', line('l', upDown([36, 38, 40, 41, 43, 45, 47, 48, 50, 52, 53, 55, 57, 59, 60]), 180)],
  ['black-key melody', 'right', line('k', [66, 68, 70, 73, 75, 73, 70, 68, 66, 63, 61, 63, 66, 70, 68, 66], 220)],
  ['Alberti bass', 'left', line('a', [48, 55, 52, 55, 47, 55, 50, 55, 48, 55, 52, 55, 45, 52, 48, 52, 41, 48, 45, 48, 43, 50, 47, 50, 48, 55, 52, 55], 150)],
  ['leaps', 'left', line('j', [36, 48, 43, 55, 41, 53, 31, 43, 36, 48, 40, 52], 300)],
  ['left-hand octaves', 'left', line('o', [36, 48, 36, 48, 36, 43, 48, 43, 36, 48, 36, 48], 180)],
  ['chords', 'right', [[60, 64, 67], [65, 69, 72], [63, 67, 70], [61, 65, 68], [66, 70, 73], [62, 66, 69], [60, 64, 67, 72]].flatMap((c, i) => c.map((p, j) => note(`c${i}-${j}`, p, i * 500, 450)))],
]

let hands: Record<Side, HandRig>
let profile: HandProfile
const skins = {} as Record<Side, Skin>

beforeAll(async () => {
  const buf = readFileSync(new URL('../../public/hand.glb', import.meta.url))
  hands = await parseHands(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  const scale = handScale()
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

/** Poses the rig for score time t: whole-hand wrist + finger IK solved to the planned targets. */
/**
 * The hand posed at score time t as the page draws it: baked (bake.worker.ts), each search starting from the
 * moment before's within a second of score. Without `warm`, solved afresh (the page's fallback).
 */
function pose(rig: HandRig, track: HandTrack, t: number, warm?: { chunk: number; state: Warm }) {
  const frame = sampleHand(track, t)
  if (warm) {
    const chunk = Math.floor(t / (BAKE_STEP * BAKE_CHUNK))
    if (chunk !== warm.chunk) warm.state = { last: null }
    warm.chunk = chunk
  }
  const misses = poseHand(rig, track, t, frame, undefined, false, warm?.state)
  rig.root.updateMatrixWorld(true)
  return { frame, miss: FINGERS.map((f) => misses[f]) }
}

interface Run {
  deepest: number
  /** Deepest a finger's skin goes into the key it plays (beyond its travel). */
  own: number
  miss: number
  stretch: number
  squash: number
  /** Worst excess over the root and hinge limits (degrees), largest MCP twist, and the thumb CMC's largest swing. */
  limit: number
  twist: number
  thumbSwing: number
}

function run(side: Side, notes: HandNote[]): Run {
  const baked = { chunk: NaN, state: { last: null } as Warm }
  const track = plan(side, notes)
  const rig = hands[side]
  const skin = skins[side]
  const end = Math.max(...notes.map((n) => n.offMs)) + 400
  const r: Run = { deepest: 0, own: 0, miss: 0, stretch: 0, squash: Infinity, limit: 0, twist: 0, thumbSwing: 0 }
  for (let t = -400; t <= end; t += 8) {
    const { frame } = pose(rig, track, t, baked)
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
    const st = skin.stretch()
    r.stretch = Math.max(r.stretch, st.ratio)
    r.squash = Math.min(r.squash, st.squash)
    for (const f of FINGERS) {
      const a = anglesOf(rig, f)
      const spec = CHAINS[f]
      const over = (v: number, [lo, hi]: [number, number]) => Math.max(0, lo * deg - v, v - hi * deg)
      r.limit = Math.max(r.limit, over(a.flex, spec.flex), over(a.spread, spec.spread), over(a.hinge[0], spec.curl))
      if (f === 1) r.thumbSwing = Math.max(r.thumbSwing, Math.hypot(a.flex, a.spread))
      else r.twist = Math.max(r.twist, Math.abs(a.twist))
    }
  }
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
  for (const [name, side, notes] of PASSAGES) {
    test(name, { timeout: 60_000 }, () => {
      const r = run(side, notes)
      // Skin presses into no key further than the pad compresses.
      expect(r.deepest).toBeLessThanOrEqual(PAD)
      expect(r.own).toBeLessThanOrEqual(PAD)
      // Each note's finger is on its key at the onset.
      expect(r.miss).toBeLessThanOrEqual(ON_KEY)
      // Joints stay within their limits, MCP knuckles never twist, and the thumb swings no further than measured.
      expect(r.limit).toBeLessThan(0.01)
      expect(r.twist).toBeLessThan(0.01)
      expect(r.thumbSwing).toBeLessThanOrEqual(THUMB_SWING)
      // Clean weights keep skin deformation tightly bounded even during deep thumb-under and octave stretches.
      expect(r.stretch).toBeLessThan(2.8)
    })
  }

  test.each(['left', 'right'] as const)('connected %s-hand octaves keep the wrist steady and fingers on the keys', (side) => {
    const pitches = [60, 62, 64, 66, 67, 69, 70, 72].map(p => side === 'right' ? p : p - 24)
    const notes = pitches.flatMap((p, i) => [note(`o${i}a`, p, i * 250, 240), note(`o${i}b`, p + 12, i * 250, 240)])
    const track = plan(side, notes)
    const rig = hands[side]
    expect(track.contacts).toHaveLength(notes.length)
    let worstStep = 0
    let worstHold = 0
    let worstRoll = 0
    let thumbExtension = 0
    const current = new Vector3()
    const last = new Vector3()
    const rotation = new Quaternion()
    const angles = new Euler(0, 0, 0, 'YXZ')
    // The hand's own turn (the root now follows the forearm): the wrist bone against its rest orientation.
    const wrist = rig.bones.get('wrist')!
    resetPose(rig)
    rig.root.matrix.identity()
    rig.root.updateMatrixWorld(true)
    const wristRest = wrist.getWorldQuaternion(new Quaternion()).invert()
    const lastRelease = Math.max(...track.contacts.map(c => c.off))
    const baked = { chunk: NaN, state: { last: null } as Warm }
    for (let t = -360; t <= 2200; t += 8) {
      const { frame, miss } = pose(rig, track, t, baked)
      rig.bones.get('wrist')!.getWorldPosition(current)
      // Remove the intentional wrist travel from the planner. Measure the solver's added movement.
      current.x -= frame.wrist.x
      current.y -= frame.wrist.y
      current.z -= frame.wrist.z
      if (t > -360) worstStep = Math.max(worstStep, current.distanceTo(last))
      last.copy(current)
      if (t >= 0 && t <= lastRelease) {
        wrist.getWorldQuaternion(rotation).multiply(wristRest)
        angles.setFromQuaternion(rotation)
        worstRoll = Math.max(worstRoll, Math.abs(angles.z * deg))
      }
      if (frame.pressure[1] > 0.99) thumbExtension = Math.max(thumbExtension, -anglesOf(rig, 1).hinge[0])
      for (const contact of track.contacts) {
        if (contact.on <= t && t < contact.off) worstHold = Math.max(worstHold, miss[contact.finger - 1])
      }
    }
    // The solve's own corrections are no faster than a hand moves sideways at its quickest, 1.6 m/s (piano-biomech
    // notes: leaps peak at 1–1.6 m/s), over an 8 ms frame.
    expect(worstStep).toBeLessThan(1.6 * 8)
    // Fingers stay on their keys while they hold them.
    expect(worstHold).toBeLessThan(ON_KEY)
    // The hand rolls no more than its tilt to the black keys (5–10°, piano-biomech notes §8).
    expect(worstRoll).toBeLessThan(10)
    // At full stretch the thumb's MCP is straight, at most 5° bent back (Ortmann; Taubman).
    expect(thumbExtension).toBeLessThan(5)
    for (const contact of track.contacts) expect(pose(rig, track, contact.on).miss[contact.finger - 1]).toBeLessThan(ON_KEY)

    pose(rig, track, 925)
    const expected = [...rig.bones.values()].map(bone => bone.matrixWorld.toArray())
    pose(rig, track, 1550)
    const coldTrack = plan(side, notes)
    pose(rig, coldTrack, 925)
    expect([...rig.bones.values()].map(bone => bone.matrixWorld.toArray())).toEqual(expected)
  }, 30_000)
})
