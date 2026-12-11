import { Bone, Group, Object3D, Quaternion, Vector3 } from 'three'
import type { HandRig, Finger, Side } from './rig'
import type { HandSpec } from './spec'

/**
 * Baking the hands ahead of the playhead (bake.worker.ts): every pose is a pure function of the plan and the score
 * time, so a worker can solve it in advance and the page only looks it up. This module holds what both sides need:
 * a hand's skeleton as plain data (to rebuild it in the worker without its mesh), one pose as a row of numbers
 * (where the hand is, and every bone's turn), and the page's store of baked rows with interpolation between them.
 */

/** Score ms between baked poses (60 a second at the written tempo). */
export const BAKE_STEP = 1000 / 60
/** Poses per message from the worker (one second of score). */
export const BAKE_CHUNK = 60

/** A hand's skeleton: every node from the rig's root down to the bones, parents first. */
export interface RigData {
  side: Side
  spec: HandSpec
  nodes: Array<{ name: string; parent: number; bone: boolean; p: number[]; q: number[]; s: number[] }>
  rest: Record<string, number[]>
  tipSkin: Record<Finger, Float32Array>
  tipLength: Record<Finger, number>
  bodySkin: HandRig['bodySkin']
}

/** The skeleton of a loaded hand, as plain data for the worker. */
export function rigData(rig: HandRig): RigData {
  const keep = new Set<Object3D>()
  for (const b of rig.bones.values()) for (let o: Object3D | null = b; o && o !== rig.root; o = o.parent) keep.add(o)
  const nodes: RigData['nodes'] = []
  const index = new Map<Object3D, number>()
  rig.root.traverse((o) => {
    if (!keep.has(o)) return
    index.set(o, nodes.length)
    nodes.push({
      name: o.name,
      parent: o.parent && o.parent !== rig.root ? index.get(o.parent)! : -1,
      bone: (o as Bone).isBone === true,
      p: o.position.toArray(),
      q: o.quaternion.toArray(),
      s: o.scale.toArray(),
    })
  })
  const rest: RigData['rest'] = {}
  for (const [name, q] of rig.rest) rest[name] = q.toArray()
  return { side: rig.side, spec: rig.spec, nodes, rest, tipSkin: rig.tipSkin, tipLength: rig.tipLength, bodySkin: rig.bodySkin }
}

/** A hand rebuilt from its skeleton: enough to solve and pose it (ik.ts, pose.ts), with no mesh to draw. */
export function rigFrom(data: RigData): HandRig {
  const root = new Group()
  const objects: Object3D[] = []
  for (const n of data.nodes) {
    const o = n.bone ? new Bone() : new Object3D()
    o.name = n.name
    o.position.fromArray(n.p)
    o.quaternion.fromArray(n.q)
    o.scale.fromArray(n.s)
    ;(n.parent < 0 ? root : objects[n.parent]).add(o)
    objects.push(o)
  }
  const bones = new Map<string, Bone>()
  const byName = new Map(objects.map((o) => [o.name, o]))
  // The same keys, in the same order, as the rig the data came from.
  for (const name of Object.keys(data.rest)) bones.set(name, (byName.get(name) ?? byName.get(prefixed(data.side, name))) as Bone)
  const rest = new Map(Object.entries(data.rest).map(([k, q]) => [k, new Quaternion().fromArray(q)]))
  return {
    side: data.side, root, bones, rest, spec: data.spec, tipSkin: data.tipSkin, tipLength: data.tipLength, bodySkin: data.bodySkin,
  } as unknown as HandRig
}

const prefixed = (side: Side, name: string) => `${side === 'right' ? 'R' : 'L'}_${name}`

/** Numbers in one baked pose: the hand's root (position, turn, scale) and each bone's turn. */
export const poseSize = (rig: HandRig) => 8 + 4 * rig.bones.size

const _p = new Vector3()
const _q = new Quaternion()
const _s = new Vector3()
const _q2 = new Quaternion()

/** Writes the rig's current pose into `out` from `at`. */
export function readPose(rig: HandRig, out: Float32Array, at: number): void {
  rig.root.matrix.decompose(_p, _q, _s)
  out[at] = _p.x
  out[at + 1] = _p.y
  out[at + 2] = _p.z
  out[at + 3] = _q.x
  out[at + 4] = _q.y
  out[at + 5] = _q.z
  out[at + 6] = _q.w
  out[at + 7] = _s.x
  let k = at + 8
  for (const b of rig.bones.values()) {
    const q = b.quaternion
    out[k++] = q.x
    out[k++] = q.y
    out[k++] = q.z
    out[k++] = q.w
  }
}

/** Poses the rig between two baked poses (u = 0 at the first). */
export function writePose(rig: HandRig, a: Float32Array, ia: number, b: Float32Array, ib: number, u: number): void {
  const lerp = (j: number) => a[ia + j] + (b[ib + j] - a[ia + j]) * u
  _p.set(lerp(0), lerp(1), lerp(2))
  _q.set(a[ia + 3], a[ia + 4], a[ia + 5], a[ia + 6]).slerp(_q2.set(b[ib + 3], b[ib + 4], b[ib + 5], b[ib + 6]), u)
  const s = lerp(7)
  rig.root.matrixAutoUpdate = false
  rig.root.matrix.compose(_p, _q, _s.set(s, s, s))
  let j = 8
  for (const bone of rig.bones.values()) {
    bone.quaternion.set(a[ia + j], a[ia + j + 1], a[ia + j + 2], a[ia + j + 3]).slerp(_q2.set(b[ib + j], b[ib + j + 1], b[ib + j + 2], b[ib + j + 3]), u)
    j += 4
  }
  rig.root.updateMatrixWorld(true)
}

/** Baked poses for one plan, as they arrive from the worker: chunks of `BAKE_CHUNK` poses per hand. */
export class BakeStore {
  private chunks: Record<Side, Map<number, Float32Array>> = { left: new Map(), right: new Map() }
  /** Which of the page's plans each chunk was baked from (see `add`). */
  private plans: Record<Side, Map<number, number>> = { left: new Map(), right: new Map() }
  readonly key: string
  readonly size: Record<Side, number>
  constructor(key: string, size: Record<Side, number>) {
    this.key = key
    this.size = size
  }

  /** A chunk of poses, baked from the page's `plan`th plan for this store (a first look, the whole, ...). */
  add(side: Side, chunk: number, data: Float32Array, plan = 0): void {
    this.chunks[side].set(chunk, data)
    this.plans[side].set(chunk, plan)
  }

  /** The plan the baked poses at score time t came from (see `add`), if they have arrived. */
  planAt(side: Side, t: number): number | undefined {
    return this.plans[side].get(Math.floor(Math.floor(t / BAKE_STEP) / BAKE_CHUNK))
  }

  /** Whether the baked poses either side of score time t have arrived. */
  has(side: Side, t: number): boolean {
    const i = Math.floor(t / BAKE_STEP)
    return this.chunks[side].has(Math.floor(i / BAKE_CHUNK)) && this.chunks[side].has(Math.floor((i + 1) / BAKE_CHUNK))
  }

  /** Poses the rig at score time t from the baked poses; false if they have not arrived. */
  pose(rig: HandRig, side: Side, t: number): boolean {
    const i = Math.floor(t / BAKE_STEP)
    const u = t / BAKE_STEP - i
    const size = this.size[side]
    const ca = this.chunks[side].get(Math.floor(i / BAKE_CHUNK))
    const cb = this.chunks[side].get(Math.floor((i + 1) / BAKE_CHUNK))
    if (!ca || !cb) return false
    const at = (k: number) => (((k % BAKE_CHUNK) + BAKE_CHUNK) % BAKE_CHUNK) * size
    writePose(rig, ca, at(i), cb, at(i + 1), u)
    return true
  }
}
