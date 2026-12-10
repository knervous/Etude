import { Matrix4, Quaternion, Vector3 } from 'three'
import { CHAINS } from './ik'
import { isBlack, keyCenter, keyWidth, KEYS } from './keyboard'
import { canonicalBoneName, FINGER_BONES, type Finger, type HandRig } from './rig'

/**
 * Measurements of a posed hand against the keyboard, for the tests and the lab page (never per frame in
 * the app): where the skinned mesh sits inside keys it is not pressing, joint angles against anatomical
 * ranges, and how far the skin stretches.
 */

/** The part of the hand a vertex moves with: finger 0 is the palm and wrist; segment 0 is the metacarpal. */
export interface Part {
  finger: Finger | 0
  segment: number
}

const FINGERS: Finger[] = [1, 2, 3, 4, 5]

/** CPU skinning of a hand rig: the same sums the vertex shader does, for every vertex. */
export class Skin {
  readonly count: number
  /** World positions after `update`, xyz per vertex. */
  readonly world: Float32Array
  readonly part: Part[]
  private readonly bind: Float32Array
  private readonly index: Uint16Array
  private readonly weight: Float32Array
  private readonly bones: Float32Array
  /** Triangle edges (vertex pairs) and their rest lengths. */
  readonly edges: Uint32Array
  readonly restLength: Float32Array
  private readonly rig: HandRig

  constructor(rig: HandRig) {
    this.rig = rig
    const { mesh } = rig
    const g = mesh.geometry
    const pos = g.getAttribute('position')
    const si = g.getAttribute('skinIndex')
    const sw = g.getAttribute('skinWeight')
    this.count = pos.count
    this.world = new Float32Array(pos.count * 3)
    this.bind = new Float32Array(pos.count * 3)
    this.index = new Uint16Array(pos.count * 4)
    this.weight = new Float32Array(pos.count * 4)
    this.bones = new Float32Array(mesh.skeleton.bones.length * 16)
    const names = mesh.skeleton.bones.map((b) => canonicalBoneName(b.name))
    const partOf = new Map<string, Part>()
    for (const f of FINGERS) FINGER_BONES[f].forEach((name, k) => partOf.set(name, { finger: f === 1 || k > 0 ? f : 0, segment: k }))
    const v = new Vector3()
    this.part = []
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix)
      this.bind.set([v.x, v.y, v.z], i * 3)
      let best = 0
      for (let k = 0; k < 4; k++) {
        this.index[i * 4 + k] = si.getComponent(i, k)
        this.weight[i * 4 + k] = sw.getComponent(i, k)
        if (this.weight[i * 4 + k] > this.weight[i * 4 + best]) best = k
      }
      this.part.push(partOf.get(names[this.index[i * 4 + best]]) ?? { finger: 0, segment: 0 })
    }
    // Unique triangle edges.
    const seen = new Set<number>()
    const pairs: number[] = []
    const tri = g.index
    const n = tri ? tri.count : pos.count
    for (let t = 0; t < n; t += 3) {
      const ids = [0, 1, 2].map((k) => (tri ? tri.getX(t + k) : t + k))
      for (const [a, b] of [[ids[0], ids[1]], [ids[1], ids[2]], [ids[2], ids[0]]]) {
        const lo = Math.min(a, b)
        const hi = Math.max(a, b)
        const key = lo * 65536 + hi
        if (seen.has(key)) continue
        seen.add(key)
        pairs.push(lo, hi)
      }
    }
    this.edges = new Uint32Array(pairs)
    this.restLength = new Float32Array(pairs.length / 2)
  }

  /** Records the current skinned edge lengths as the reference for `stretch` (pose the rig at rest first). */
  calibrate(): void {
    const W = this.update()
    for (let e = 0; e < this.restLength.length; e++) {
      const a = this.edges[e * 2] * 3
      const b = this.edges[e * 2 + 1] * 3
      this.restLength[e] = Math.hypot(W[a] - W[b], W[a + 1] - W[b + 1], W[a + 2] - W[b + 2])
    }
  }

  /** Skins every vertex into world space; the rig's world matrices must be current. */
  update(): Float32Array {
    const { mesh } = this.rig
    const pre = new Matrix4().multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse)
    const m = new Matrix4()
    mesh.skeleton.bones.forEach((b, k) => {
      m.multiplyMatrices(pre, b.matrixWorld).multiply(mesh.skeleton.boneInverses[k])
      this.bones.set(m.elements, k * 16)
    })
    const B = this.bones
    for (let i = 0; i < this.count; i++) {
      const x = this.bind[i * 3]
      const y = this.bind[i * 3 + 1]
      const z = this.bind[i * 3 + 2]
      let ox = 0
      let oy = 0
      let oz = 0
      for (let k = 0; k < 4; k++) {
        const w = this.weight[i * 4 + k]
        if (!w) continue
        const e = this.index[i * 4 + k] * 16
        ox += w * (B[e] * x + B[e + 4] * y + B[e + 8] * z + B[e + 12])
        oy += w * (B[e + 1] * x + B[e + 5] * y + B[e + 9] * z + B[e + 13])
        oz += w * (B[e + 2] * x + B[e + 6] * y + B[e + 10] * z + B[e + 14])
      }
      this.world[i * 3] = ox
      this.world[i * 3 + 1] = oy
      this.world[i * 3 + 2] = oz
    }
    return this.world
  }

  /**
   * Most stretched and most compressed skin: the extreme ratios of skinned edge lengths to their calibrated
   * lengths, over edges at least `minRest` mm long (tiny edges at creases say little about what shows).
   */
  stretch(minRest = 2): { ratio: number; part: Part; squash: number; squashPart: Part } {
    let ratio = 0
    let squash = Infinity
    let at = 0
    let sq = 0
    const W = this.world
    for (let e = 0; e < this.restLength.length; e++) {
      const rest = this.restLength[e]
      if (rest < minRest) continue
      const a = this.edges[e * 2] * 3
      const b = this.edges[e * 2 + 1] * 3
      const r = Math.hypot(W[a] - W[b], W[a + 1] - W[b + 1], W[a + 2] - W[b + 2]) / rest
      if (r > ratio) {
        ratio = r
        at = this.edges[e * 2]
      }
      if (r < squash) {
        squash = r
        sq = this.edges[e * 2]
      }
    }
    return { ratio, part: this.part[at], squash, squashPart: this.part[sq] }
  }
}

/** The pivot of every key, mm behind the back of the white keys (the scene draws the keys this way). */
const PIVOT = KEYS.whiteLength + KEYS.pivot

/**
 * How deep a point (keyboard mm) sits inside a key pressed down by `depth` (0–1): the shortest way out
 * through the top, a side, the front or the back. Zero or less is outside.
 */
export function insideKey(pitch: number, depth: number, x: number, y: number, z: number): number {
  const dx = Math.abs(x - keyCenter(pitch))
  const half = keyWidth(pitch) / 2
  if (dx >= half) return 0
  // Into the key's own frame, undoing its turn about the pivot.
  const th = depth * Math.atan2(KEYS.dip, PIVOT)
  const zr = z + PIVOT
  const c = Math.cos(th)
  const s = Math.sin(th)
  const ly = y * c + zr * s
  const lz = -y * s + zr * c - PIVOT
  if (isBlack(pitch)) {
    const front = -(KEYS.whiteLength - KEYS.blackLength)
    if (ly >= KEYS.blackHeight || ly <= -8 || lz >= front || lz <= -KEYS.whiteLength) return 0
    return Math.min(half - dx, KEYS.blackHeight - ly, front - lz, lz + KEYS.whiteLength)
  }
  if (ly >= 0 || ly <= -KEYS.whiteHeight || lz >= 0 || lz <= -KEYS.whiteLength) return 0
  return Math.min(half - dx, -ly, -lz, lz + KEYS.whiteLength)
}

/** Keys whose x range covers each 1 mm of the keyboard. */
const BUCKETS: number[][] = (() => {
  const out: number[][] = []
  for (let p = KEYS.lowest; p <= KEYS.highest; p++) {
    const half = keyWidth(p) / 2
    for (let b = Math.floor(keyCenter(p) - half); b <= Math.ceil(keyCenter(p) + half); b++) (out[b] ??= []).push(p)
  }
  return out
})()

export interface Hit {
  /** mm inside the key. */
  depth: number
  pitch: number
  part: Part
}

/**
 * The deepest point of the skin inside any key, apart from a finger's own pressed key, whose top it may
 * touch (that is reported separately as `own`).
 * @param down depth of every key that is down (0–1)
 * @param pressing the key each finger is on, if any
 */
export function penetration(skin: Skin, down: ReadonlyMap<number, number>, pressing: Partial<Record<Finger, number>>): { worst: Hit | null; own: Hit | null } {
  let worst: Hit | null = null
  let own: Hit | null = null
  const W = skin.world
  for (let i = 0; i < skin.count; i++) {
    const y = W[i * 3 + 1]
    if (y >= KEYS.blackHeight) continue
    const z = W[i * 3 + 2]
    if (z >= 0 || z <= -KEYS.whiteLength) continue
    const x = W[i * 3]
    const keys = BUCKETS[Math.floor(x)]
    if (!keys) continue
    const part = skin.part[i]
    for (const p of keys) {
      const d = insideKey(p, down.get(p) ?? 0, x, y, z)
      if (d <= 0) continue
      const mine = part.finger !== 0 && pressing[part.finger] === p
      if (mine) {
        if (!own || d > own.depth) own = { depth: d, pitch: p, part }
      } else if (!worst || d > worst.depth) worst = { depth: d, pitch: p, part }
    }
  }
  return { worst, own }
}

export interface FingerAngles {
  /** Root joint swing from rest: flexion (+ towards the palm) and spread (+ towards the little finger). */
  flex: number
  spread: number
  /**
   * Turn about the root bone left over once that flexion and spread (as a universal joint, flexion then
   * spread about the bent bone's dorsal axis, the way the IK limits them) are taken out: an MCP joint has
   * almost none of its own.
   */
  twist: number
  /** Hinge angles from rest, proximal first. */
  hinge: number[]
}

const _q = new Quaternion()
const _d = new Vector3()
const _s = new Quaternion()
const _x = new Vector3(1, 0, 0)
const _z = new Vector3(0, 0, 1)

/** Joint angles of one finger (degrees), relative to the rest pose. */
export function anglesOf(rig: HandRig, f: Finger): FingerAngles {
  const spec = CHAINS[f]
  const rel = (name: string) => _q.copy(rig.rest.get(name)!).invert().multiply(rig.bones.get(name)!.quaternion)
  const r = rel(spec.root)
  const dir = _d.set(0, 1, 0).applyQuaternion(r)
  const sideSign = rig.side === 'right' ? 1 : -1
  const spreadLocal = Math.asin(Math.max(-1, Math.min(1, -dir.x)))
  const flex = Math.atan2(dir.z, dir.y)
  const swing = new Quaternion().setFromAxisAngle(_x, flex).multiply(_s.setFromAxisAngle(_z, spreadLocal))
  const twistQ = swing.invert().multiply(r)
  const twist = 2 * Math.atan2(twistQ.y, twistQ.w)
  const hinge = spec.hinge.map(([name]) => {
    const h = rel(name)
    return (2 * Math.atan2(h.x, h.w) * 180) / Math.PI
  })
  const deg = 180 / Math.PI
  return { flex: flex * deg, spread: spreadLocal * sideSign * deg, twist: (((twist * deg + 540) % 360) - 180), hinge }
}
