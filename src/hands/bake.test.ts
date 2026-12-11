import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { beforeAll, describe, expect, test } from 'vitest'
import { BAKE_CHUNK, BAKE_STEP, BakeStore, poseSize, readPose, rigData, rigFrom } from './bake'
import { fingerHand } from './fingering'
import { contactPoint, resetPose } from './ik'
import { DEFAULT_PARAMS, planHand, sampleHand, type HandTrack } from './motion'
import type { HandNote } from './notes'
import { poseHand } from './pose'
import { measureProfile } from './profile'
import { parseHands, type Finger, type HandRig, type Side } from './rig'

const note = (id: string, pitch: number, onMs: number, durMs: number): HandNote => ({ id, pitch, onMs, offMs: onMs + durMs, grace: false })
const line = (pitches: number[], step: number) => pitches.map((p, i) => note('n' + i, p, i * step, step))

let hands: Record<Side, HandRig>
let track: HandTrack

beforeAll(async () => {
  const buf = readFileSync(new URL('../../public/hand.glb', import.meta.url))
  hands = await parseHands(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  const profile = measureProfile(hands.right)
  const notes = line([60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60], 200)
  const fingers = new Map<string, Finger>()
  for (const [id, f] of fingerHand('right', notes).fingers) if (f) fingers.set(id, f)
  track = planHand('right', [], notes, fingers, { tempo: 1, profile, params: DEFAULT_PARAMS })
})

const tips = (rig: HandRig) => ([1, 2, 3, 4, 5] as Finger[]).map((f) => contactPoint(rig, f, new Vector3()))

describe('baked hands', () => {
  test('a skeleton rebuilt from its data poses exactly as the loaded hand', () => {
    const copy = rigFrom(structuredClone(rigData(hands.right)))
    for (const t of [0, 450, 1310, 2200]) {
      for (const rig of [hands.right, copy]) {
        resetPose(rig)
        poseHand(rig, track, t, sampleHand(track, t))
        rig.root.updateMatrixWorld(true)
      }
      const a = tips(hands.right)
      const b = tips(copy)
      for (let f = 0; f < 5; f++) expect(a[f].distanceTo(b[f])).toBeLessThan(1e-6)
    }
  })

  test('a baked pose is the live pose at its time, and close to it between', () => {
    const rig = hands.right
    const size = poseSize(rig)
    const chunk = 3
    const data = new Float32Array(BAKE_CHUNK * size)
    for (let k = 0; k < BAKE_CHUNK; k++) {
      const t = (chunk * BAKE_CHUNK + k) * BAKE_STEP
      poseHand(rig, track, t, sampleHand(track, t))
      readPose(rig, data, k * size)
    }
    const store = new BakeStore('k', { left: size, right: size })
    store.add('right', chunk, data)
    store.add('right', chunk + 1, data)
    const live = (t: number) => {
      poseHand(rig, track, t, sampleHand(track, t))
      rig.root.updateMatrixWorld(true)
      return tips(rig)
    }
    let worst = 0
    for (let k = 0; k < BAKE_CHUNK - 1; k++) {
      for (const u of [0, 0.5]) {
        const t = (chunk * BAKE_CHUNK + k + u) * BAKE_STEP
        const want = live(t)
        expect(store.pose(rig, 'right', t)).toBe(true)
        const got = tips(rig)
        for (let f = 0; f < 5; f++) {
          const d = got[f].distanceTo(want[f])
          if (u === 0) expect(d).toBeLessThan(0.05)
          worst = Math.max(worst, d)
        }
      }
    }
    // Between samples (8 ms of score from each) the fingertips stay within what a fingertip pad compresses on a key,
    // 3 mm (contact.test.ts), of where the solve puts them: about half that at the fastest keystrokes.
    expect(worst).toBeLessThan(3)
    expect(store.has('right', (chunk + 5) * BAKE_CHUNK * BAKE_STEP)).toBe(false)
  })
})
