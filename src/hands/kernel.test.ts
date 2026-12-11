import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { chainKernel, setChainKernel, solveChain, type ChainData } from './chain'
import { fingerHand } from './fingering'
import { resetPose } from './ik'
import { dropKernel, initKernel } from './kernel'
import { DEFAULT_PARAMS, planHand, sampleHand } from './motion'
import type { HandNote } from './notes'
import { poseHand } from './pose'
import { measureProfile, type HandProfile } from './profile'
import { reachMiss } from './reach'
import { parseHands, type Finger, type HandRig, type Side } from './rig'

const note = (id: string, pitch: number, onMs: number, durMs: number): HandNote => ({ id, pitch, onMs, offMs: onMs + durMs, grace: false })

interface Call {
  d: ChainData
  args: [number, number, number, number, number, number, number]
}

let hands: Record<Side, HandRig>
let profile: HandProfile
const calls: Call[] = []

beforeAll(async () => {
  const buf = readFileSync(new URL('../../public/hand.glb', import.meta.url))
  hands = await parseHands(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  profile = measureProfile(hands.right)
  // Every finger solve of a short passage (a scale, a wide chord, a thumb octave), as the bake makes them.
  const notes = [
    ...[60, 62, 64, 65, 67, 69, 71, 72, 74, 76].map((p, i) => note('s' + i, p, i * 150, 150)),
    note('c1', 60, 1600, 500), note('c2', 64, 1600, 500), note('c3', 67, 1600, 500), note('c4', 72, 1600, 500),
    note('o1', 62, 2200, 300), note('o2', 74, 2200, 300), note('o3', 64, 2600, 300), note('o4', 76, 2600, 300),
  ]
  const fingers = new Map<string, Finger>()
  for (const [id, f] of fingerHand('right', notes).fingers) if (f) fingers.set(id, f)
  const track = planHand('right', [], notes, fingers, { tempo: 1, profile, params: DEFAULT_PARAMS })
  const record = (d: ChainData, ...args: Call['args']) => {
    calls.push({ d, args })
    setChainKernel(null)
    const p = solveChain(d, new Vector3(args[0], args[1], args[2]), new Vector3(args[3], args[4], args[5]), args[6])
    setChainKernel(record)
    return [p.flex, p.spread, p.curl, p.twist, p.miss, p.want, p.reachMin, p.reachMax, p.clamped ? 1 : 0, 0, 0, 0]
  }
  setChainKernel(record)
  resetPose(hands.right)
  for (let t = -200; t < 3200; t += 40) poseHand(hands.right, track, t, sampleHand(track, t))
  setChainKernel(null)
  expect(await initKernel(readFileSync(new URL('./kernel.wasm', import.meta.url)))).toBe(true)
})

afterAll(() => dropKernel())

describe('the WebAssembly finger solve', () => {
  test('lands every recorded finger solve where the TypeScript does, within a micrometre', () => {
    expect(calls.length).toBeGreaterThan(1000)
    const k = chainKernel()
    const a = new Vector3()
    const b = new Vector3()
    let worst = 0
    let worstAngle = 0
    for (const { d, args } of calls) {
      const target = new Vector3(args[0], args[1], args[2])
      const down = new Vector3(args[3], args[4], args[5])
      const fast = solveChain(d, target, down, args[6], a)
      setChainKernel(null)
      const ref = solveChain(d, target, down, args[6], b)
      setChainKernel(k)
      worst = Math.max(worst, a.distanceTo(b), Math.abs(fast.miss - ref.miss))
      worstAngle = Math.max(worstAngle, Math.abs(fast.curl - ref.curl), Math.abs(fast.flex - ref.flex), Math.abs(fast.spread - ref.spread))
      expect(fast.clamped).toBe(ref.clamped)
    }
    // Model units are metres: 1e-6 is a micrometre.
    expect(worst).toBeLessThan(1e-6)
    expect(worstAngle).toBeLessThan(1e-4)
  })

  test("gives the planner's reach (mm) as the TypeScript does", () => {
    const k = chainKernel()
    let worst = 0
    for (const f of [1, 2, 3, 4, 5] as Finger[]) {
      const m = profile.chains[f]
      for (let x = -60; x <= 60; x += 15) {
        for (let z = 40; z <= 160; z += 20) {
          for (const octave of [0, 1]) {
            const fast = reachMiss(m, m.root[0] + x, -20, z, octave)
            setChainKernel(null)
            const ref = reachMiss(m, m.root[0] + x, -20, z, octave)
            setChainKernel(k)
            worst = Math.max(worst, Math.abs(fast - ref))
          }
        }
      }
    }
    expect(worst).toBeLessThan(1e-3)
  })
})
