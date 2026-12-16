/// <reference lib="webworker" />
import type { Score } from '../score/types'
import { BAKE_CHUNK, BAKE_STEP, poseSize, readPose, rigFrom, type RigData } from './bake'
import { joinKept, keepChunk, keepPlan, loadKept, packPoses, type Kept } from './bakeCache'
import { initKernel } from './kernel'
import { planPerformance, sampleHand, type HandFrame, type PerformancePlan } from './motion'
import { poseHand, type Warm } from './pose'
import type { HandProfile } from './profile'
import type { Finger, HandRig, Side } from './rig'
import type { HandSize } from './spec'

/**
 * One of the hands' workers (bakePool.ts): plans a performance (fingering and motion, motion.ts) when asked, and
 * bakes the poses of one second of score for one hand per task (bake.ts). Chunks are independent (each search
 * starts afresh), so the pool's workers bake them side by side and a chunk always bakes the same. Given a key to keep
 * them by (`keep`), plans and chunks are also kept for the next visit (bakeCache.ts).
 */

export type ToWorker =
  | { type: 'rigs'; size: string; rigs: Record<Side, RigData> }
  | { type: 'plan'; key: string; score: Score; part: number; tempo: number; hand: HandSize; pins: Map<string, Finger>; profile: HandProfile; window?: [number, number]; keep?: string; single?: 'left' | 'right' }
  /** The plan to bake from now: given, or (without one) the plan this worker made under that key. */
  | { type: 'track'; key: string; hand: string; plan?: PerformancePlan }
  | { type: 'bake'; key: string; side: Side; chunk: number; keep?: string }
  /** A piece kept before, read back. */
  | { type: 'load'; keep: string }
  /** A hand baked through: its kept chunks packed again as one. */
  | { type: 'join'; keep: string; side: Side; first: number; count: number }

export type FromWorker =
  | { type: 'planned'; key: string; plan: PerformancePlan; size: Record<Side, number> }
  | { type: 'chunk'; key: string; side: Side; chunk: number; data: Float32Array | null }
  | { type: 'loaded'; keep: string; found: Kept | null }
  | { type: 'version'; version: string }

const scope = self as unknown as DedicatedWorkerGlobalScope
let rigs: Record<Side, HandRig> | null = null
let rigSize = ''
let job: { key: string; hand: string; plan: PerformancePlan } | null = null
/** The last few plans this worker made, by key. */
const made = new Map<string, PerformancePlan>()
const frames: Partial<Record<Side, HandFrame>> = {}
// The finger solve in WebAssembly where it runs (kernel.ts); messages wait for it, in order.
const ready = initKernel()
// The code's own address, content-hashed in a build: baked hands kept between visits are this code's (bakeCache.ts).
scope.postMessage({ type: 'version', version: import.meta.url } satisfies FromWorker)

scope.onmessage = async (e: MessageEvent<ToWorker>) => {
  await ready
  const m = e.data
  if (m.type === 'rigs') {
    rigs = { left: rigFrom(m.rigs.left), right: rigFrom(m.rigs.right) }
    rigSize = m.size
  } else if (m.type === 'plan') {
    const plan = planPerformance(m.score, m.part, { tempo: m.tempo, profile: m.profile, hand: m.hand, pins: m.pins, window: m.window, single: m.single })
    job = { key: m.key, hand: m.hand, plan }
    made.set(m.key, plan)
    for (const key of made.keys()) if (made.size > 3) made.delete(key)
    const size = { left: rigs ? poseSize(rigs.left) : 0, right: rigs ? poseSize(rigs.right) : 0 }
    scope.postMessage({ type: 'planned', key: m.key, plan, size } satisfies FromWorker)
    if (m.keep) await keepPlan(m.keep, { plan, size })
  } else if (m.type === 'load') {
    const found = await loadKept(m.keep)
    // Chunks split from a hand kept as one share its buffer: each buffer goes once.
    const buffers = new Set(found?.chunks.map((c) => c.data.buffer as ArrayBuffer))
    scope.postMessage({ type: 'loaded', keep: m.keep, found } satisfies FromWorker, [...buffers])
  } else if (m.type === 'join') {
    await joinKept(m.keep, m.side, m.first, m.count)
  } else if (m.type === 'track') {
    const plan = m.plan ?? made.get(m.key)
    job = plan ? { key: m.key, hand: m.hand, plan } : null
  } else if (m.type === 'bake') {
    const track = job?.key === m.key ? job.plan.hands[m.side] : undefined
    if (!track || !rigs || rigSize !== job!.hand) {
      scope.postMessage({ type: 'chunk', key: m.key, side: m.side, chunk: m.chunk, data: null } satisfies FromWorker)
      return
    }
    const rig = rigs[m.side]
    const size = poseSize(rig)
    const data = new Float32Array(BAKE_CHUNK * size)
    // Each search starts from the moment before's (a fresh start per chunk, so a chunk always bakes the same).
    const warm: Warm = { last: null }
    for (let k = 0; k < BAKE_CHUNK; k++) {
      const t = (m.chunk * BAKE_CHUNK + k) * BAKE_STEP
      const frame = (frames[m.side] = sampleHand(track, t, frames[m.side]))
      poseHand(rig, track, t, frame, undefined, false, warm)
      readPose(rig, data, k * size)
    }
    // Kept before the page hears of it, so the pool can join a hand's chunks once the last has arrived.
    if (m.keep) await keepChunk(m.keep, m.side, m.chunk, packPoses(data, size))
    scope.postMessage({ type: 'chunk', key: m.key, side: m.side, chunk: m.chunk, data } satisfies FromWorker, [data.buffer])
  }
}
