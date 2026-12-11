import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { beforeAll, describe, expect, test } from 'vitest'
import { BAKE_CHUNK, BAKE_STEP, poseSize, readPose, writePose } from './bake'
import { freeze, joinPacked, packPoses, splitPacked, thaw, unpackPoses } from './bakeCache'
import { fingerHand } from './fingering'
import { contactPoint, resetPose } from './ik'
import { DEFAULT_PARAMS, planHand, sampleHand, type HandTrack } from './motion'
import type { HandNote } from './notes'
import { poseHand, type Warm } from './pose'
import { measureProfile } from './profile'
import { parseHands, type Finger, type HandRig, type Side } from './rig'

const note = (id: string, pitch: number, onMs: number, durMs: number): HandNote => ({ id, pitch, onMs, offMs: onMs + durMs, grace: false })

let hands: Record<Side, HandRig>
let baked: Float32Array
let size: number
let track: HandTrack

/** One chunk of a hand's poses, baked as the worker bakes it. */
function bake(rig: HandRig, t: HandTrack): Float32Array {
  const out = new Float32Array(BAKE_CHUNK * poseSize(rig))
  const warm: Warm = { last: null }
  resetPose(rig)
  for (let k = 0; k < BAKE_CHUNK; k++) {
    poseHand(rig, t, k * BAKE_STEP, sampleHand(t, k * BAKE_STEP), undefined, false, warm)
    readPose(rig, out, k * poseSize(rig))
  }
  return out
}

beforeAll(async () => {
  const buf = readFileSync(new URL('../../public/hand.glb', import.meta.url))
  hands = await parseHands(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  const profile = measureProfile(hands.right)
  const notes = [60, 64, 67, 72, 76, 79, 84, 79, 76, 72, 67, 64, 60].map((p, i) => note('n' + i, p, i * 90, 90))
  const fingers = new Map<string, Finger>()
  for (const [id, f] of fingerHand('right', notes).fingers) if (f) fingers.set(id, f)
  track = planHand('right', [], notes, fingers, { tempo: 1, profile, params: DEFAULT_PARAMS })
  // One chunk of a fast arpeggio.
  size = poseSize(hands.right)
  baked = bake(hands.right, track)
})

const tips = (rig: HandRig) => ([1, 2, 3, 4, 5] as Finger[]).map((f) => contactPoint(rig, f, new Vector3()))

describe('baked hands kept between visits', () => {
  test('pack a busy second over four times smaller and move no fingertip by a tenth of a millimetre', () => {
    const packed = packPoses(baked, size)
    expect(packed.length * 4).toBeLessThan(baked.byteLength)
    const back = unpackPoses(packed)
    expect(back.length).toBe(baked.length)
    const rig = hands.right
    let worst = 0
    for (let k = 0; k < BAKE_CHUNK; k++) {
      writePose(rig, baked, k * size, baked, k * size, 0)
      rig.root.updateMatrixWorld(true)
      const a = tips(rig)
      writePose(rig, back, k * size, back, k * size, 0)
      rig.root.updateMatrixWorld(true)
      const b = tips(rig)
      for (let f = 0; f < 5; f++) worst = Math.max(worst, a[f].distanceTo(b[f]))
    }
    expect(worst).toBeLessThan(0.1)
  })

  test('keep poses as baked where they do not fit the packing', () => {
    const far = Float32Array.from(baked)
    far[0] = 5000
    const back = unpackPoses(packPoses(far, size))
    expect([...back]).toEqual([...far])
  })

  test('a hand baked through, packed again as one, splits back into the same chunks, smaller', () => {
    const later = Float32Array.from(baked)
    for (let k = 0; k < BAKE_CHUNK; k++) later[k * size] += 40
    const chunks = [baked, later, baked].map((d) => packPoses(d, size))
    const joined = joinPacked(chunks)
    expect(joined.length).toBeLessThan(chunks.reduce((n, c) => n + c.length, 0))
    const split = splitPacked(joined, -1, 3)
    expect(split.map((c) => c.chunk)).toEqual([-1, 0, 1])
    for (const [i, c] of split.entries()) {
      const one = unpackPoses(chunks[i])
      expect(c.data.length).toBe(one.length)
      let worst = 0
      for (let j = 0; j < one.length; j++) worst = Math.max(worst, Math.abs(c.data[j] - one[j]))
      expect(worst).toBeLessThan(1e-4)
    }
  })

  test('a hand with poses kept as baked joins and splits back exactly', () => {
    const far = Float32Array.from(baked)
    far[0] = 5000
    const chunks = [baked, far].map((d) => packPoses(d, size))
    const split = splitPacked(joinPacked(chunks), 0, 2)
    expect([...split[1].data]).toEqual([...unpackPoses(chunks[1])])
    expect([...split[0].data]).toEqual([...unpackPoses(chunks[0])])
  })

  test('a plan kept as text reads back the same, shared objects shared, and bakes the same poses', () => {
    const odd = { nothing: undefined, far: Infinity, near: -Infinity, none: NaN, zero: -0, set: new Set([1, 'a']), list: [undefined, null] }
    const plan = { hands: { right: track, left: null }, fingering: new Map([['n1', 2]]), odd, again: odd }
    const back = thaw(freeze(plan)) as typeof plan
    expect(back).toEqual(plan)
    expect(back.again).toBe(back.odd)
    const right = back.hands.right
    for (const f of [1, 2, 3, 4, 5] as Finger[]) for (const c of right.byFinger[f]) expect(right.contacts).toContain(c)
    expect([...bake(hands.right, right)]).toEqual([...baked])
  })

  test('only plain data is kept', () => {
    expect(() => freeze({ when: new Date() })).toThrow()
    expect(() => freeze({ $r: 1 })).toThrow()
  })
})
