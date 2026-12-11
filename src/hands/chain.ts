import { Quaternion, Vector3 } from 'three'
import { spreadScale, THUMB_ROLL_GAIN } from './limits'

/**
 * One finger's solve, on plain data, shared by the IK (ik.ts, on the live rig) and the motion planner
 * (reach.ts, on the chain measured into the hand's profile), so that what the planner asks of a finger is
 * what the animation can do.
 *
 * Everything is in the root joint's rest frame (MCP; the thumb's CMC), in one unit of length. The root turns
 * q = Rz(spread) · Rx(flex) · Ry(twist); each hinge then flexes about its X by its share of the curl. The
 * contact is the tip's lowest point along `down`, found again after each solve (the first from the pad).
 */
export interface Hinge {
  /** The joint in its parent's frame (the first hinge's parent is the root). */
  pos: Vector3
  rest: Quaternion
  share: number
}

export interface ChainData {
  hinges: Hinge[]
  /** The tip's skin points in the last hinge's frame, x y z each. */
  skin: ArrayLike<number>
  /** How smooth the lowest point is (a length). */
  soft: number
  /** The pad's direction in the last hinge's frame (y, z), for the first solve. */
  pad: [number, number]
  /** Ranges, radians: curl of the first hinge, root flexion and spread. */
  curl: [number, number]
  flex: [number, number]
  spread: [number, number]
  /** Turn + spread into a turn about the root's Z, and + thumb roll about its Y. */
  spreadSign: number
  rollSign: number
  thumb: boolean
}

export interface ChainPose {
  flex: number
  spread: number
  curl: number
  twist: number
  /** Distance left between the contact and the target. */
  miss: number
  /** Distance to the target, the reach at the most and least curl, and whether a range stopped the solve. */
  want: number
  reachMin: number
  reachMax: number
  clamped: boolean
}

const X = new Vector3(1, 0, 0)
const Y = new Vector3(0, 1, 0)
const Z = new Vector3(0, 0, 1)
const _q = new Quaternion()
const _r = new Quaternion()

/**
 * The thumb metacarpal's axial roll for a swing across the palm (`across`, +) and out of it (`palmar`, +),
 * radians, + internal rotation (pronation: the nail turns towards the palm's side, the pad to the fingers).
 * Crisco et al. (2015, 44 subjects) fit the CMC's screw axes: a swing of θ in direction azi (0 adduction, 90°
 * flexion, 180° abduction, −90° extension) turns about an axis tilted out of the joint's plane by
 * ele(azi) = 36.57°·cos(azi − 134.5°) + 7.5°, which rolls the metacarpal by θ·tan(ele), times
 * THUMB_ROLL_GAIN (limits.ts).
 */
export function thumbRoll(across: number, palmar: number): number {
  const theta = Math.hypot(across, palmar)
  if (theta < 1e-9) return 0
  const deg = Math.PI / 180
  const azi = Math.atan2(across, -palmar)
  return THUMB_ROLL_GAIN * theta * Math.tan(36.57 * deg * Math.cos(azi - 134.5 * deg) + 7.5 * deg)
}

/**
 * The point of the tip lowest along `dir` (last hinge's frame), smoothed: a weighted mean of the skin points
 * pushed out to their log-sum-exp height, so it moves continuously as the finger turns and never sits above
 * the true lowest point.
 */
export function support(d: Pick<ChainData, 'skin' | 'soft'>, dir: Vector3, out: Vector3): Vector3 {
  const pts = d.skin
  let top = -Infinity
  for (let i = 0; i < pts.length; i += 3) top = Math.max(top, pts[i] * dir.x + pts[i + 1] * dir.y + pts[i + 2] * dir.z)
  let sum = 0
  let x = 0
  let y = 0
  let z = 0
  // Points more than 30 softness lengths (12 mm) above the lowest weigh under e⁻³⁰: left out.
  const cut = top - 30 * d.soft
  for (let i = 0; i < pts.length; i += 3) {
    const dot = pts[i] * dir.x + pts[i + 1] * dir.y + pts[i + 2] * dir.z
    if (dot < cut) continue
    const w = Math.exp((dot - top) / d.soft)
    sum += w
    x += w * pts[i]
    y += w * pts[i + 1]
    z += w * pts[i + 2]
  }
  out.set(x / sum, y / sum, z / sum)
  const lse = top + d.soft * Math.log(sum)
  return out.addScaledVector(dir, lse - out.dot(dir))
}

/** The root's turn for a pose: Rz(spread · sign) · Rx(flex) · Ry(twist). */
export function rootTurn(d: ChainData, flex: number, spread: number, twist: number, out: Quaternion): Quaternion {
  out.setFromAxisAngle(Z, spread * d.spreadSign).multiply(_r.setFromAxisAngle(X, flex))
  if (twist) out.multiply(_q.setFromAxisAngle(Y, twist))
  return out
}

/**
 * A chain as flat numbers for the solve: per hinge its position, rest rotation (3×3, row-major) and share; the
 * skin; the nominal pad contact; and the hinges' composite transform at the 13 curls the curl search scans.
 * Built once per chain.
 */
interface Flat {
  nh: number
  /** Per hinge: pos x y z, rest 3×3 row-major, share (13 numbers). */
  h: Float64Array
  /** 12 numbers per scan curl: the 3×3 (row-major) and translation taking the contact to the root frame. */
  scan: Float64Array
  /** The contact before the pose is known: the tip's lowest point along the pad's direction. */
  pad: [number, number, number]
}

const HINGE = 13
const SCANS = 12
const flats = new WeakMap<ChainData, Flat>()

// Scratch registers: the contact (last hinge's frame), a point in the root frame and the root's turn (row-major).
let cx = 0
let cy = 0
let cz = 0
let vx = 0
let vy = 0
let vz = 0
let r0 = 1
let r1 = 0
let r2 = 0
let r3 = 0
let r4 = 1
let r5 = 0
let r6 = 0
let r7 = 0
let r8 = 1
const _scan = new Float64Array(SCANS + 1)
const _dir = new Vector3()
const _sup = new Vector3()

function flatOf(d: ChainData): Flat {
  let f = flats.get(d)
  if (f) return f
  const nh = d.hinges.length
  const h = new Float64Array(nh * HINGE)
  d.hinges.forEach((hi, i) => {
    const { x, y, z, w } = hi.rest
    h.set([
      hi.pos.x, hi.pos.y, hi.pos.z,
      1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
      2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
      2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
      hi.share,
    ], i * HINGE)
  })
  const pad = support(d, _dir.set(0, d.pad[0], d.pad[1]).normalize(), _sup)
  f = { nh, h, scan: new Float64Array((SCANS + 1) * 12), pad: [pad.x, pad.y, pad.z] }
  for (let i = 0; i <= SCANS; i++) affineAt(f, d.curl[0] + ((d.curl[1] - d.curl[0]) * i) / SCANS, f.scan, i * 12)
  flats.set(d, f)
  return f
}

/** The hinges' composite transform at a curl (contact frame → root frame), into out at o. */
function affineAt(f: Flat, curl: number, out: Float64Array, o: number): void {
  let R0 = 1, R1 = 0, R2 = 0, R3 = 0, R4 = 1, R5 = 0, R6 = 0, R7 = 0, R8 = 1, T0 = 0, T1 = 0, T2 = 0
  const h = f.h
  for (let i = f.nh - 1; i >= 0; i--) {
    const b = i * HINGE
    const th = curl * h[b + 12]
    const c = Math.cos(th)
    const s = Math.sin(th)
    // rest · Rx(th)
    const m0 = h[b + 3], m1 = h[b + 4] * c + h[b + 5] * s, m2 = -h[b + 4] * s + h[b + 5] * c
    const m3 = h[b + 6], m4 = h[b + 7] * c + h[b + 8] * s, m5 = -h[b + 7] * s + h[b + 8] * c
    const m6 = h[b + 9], m7 = h[b + 10] * c + h[b + 11] * s, m8 = -h[b + 10] * s + h[b + 11] * c
    const n0 = m0 * R0 + m1 * R3 + m2 * R6, n1 = m0 * R1 + m1 * R4 + m2 * R7, n2 = m0 * R2 + m1 * R5 + m2 * R8
    const n3 = m3 * R0 + m4 * R3 + m5 * R6, n4 = m3 * R1 + m4 * R4 + m5 * R7, n5 = m3 * R2 + m4 * R5 + m5 * R8
    const n6 = m6 * R0 + m7 * R3 + m8 * R6, n7 = m6 * R1 + m7 * R4 + m8 * R7, n8 = m6 * R2 + m7 * R5 + m8 * R8
    const u0 = m0 * T0 + m1 * T1 + m2 * T2 + h[b], u1 = m3 * T0 + m4 * T1 + m5 * T2 + h[b + 1], u2 = m6 * T0 + m7 * T1 + m8 * T2 + h[b + 2]
    R0 = n0; R1 = n1; R2 = n2; R3 = n3; R4 = n4; R5 = n5; R6 = n6; R7 = n7; R8 = n8; T0 = u0; T1 = u1; T2 = u2
  }
  out[o] = R0; out[o + 1] = R1; out[o + 2] = R2; out[o + 3] = R3; out[o + 4] = R4; out[o + 5] = R5
  out[o + 6] = R6; out[o + 7] = R7; out[o + 8] = R8; out[o + 9] = T0; out[o + 10] = T1; out[o + 11] = T2
}

/** Where the contact sits in the root's frame at a curl, into (vx, vy, vz). */
function contactInRoot(f: Flat, curl: number): void {
  let x = cx
  let y = cy
  let z = cz
  const h = f.h
  for (let i = f.nh - 1; i >= 0; i--) {
    const b = i * HINGE
    const th = curl * h[b + 12]
    const c = Math.cos(th)
    const s = Math.sin(th)
    const ry = y * c - z * s
    const rz = y * s + z * c
    const nx = h[b + 3] * x + h[b + 4] * ry + h[b + 5] * rz + h[b]
    const ny = h[b + 6] * x + h[b + 7] * ry + h[b + 8] * rz + h[b + 1]
    const nz = h[b + 9] * x + h[b + 10] * ry + h[b + 11] * rz + h[b + 2]
    x = nx
    y = ny
    z = nz
  }
  vx = x
  vy = y
  vz = z
}

function reach(f: Flat, curl: number): number {
  contactInRoot(f, curl)
  return Math.sqrt(vx * vx + vy * vy + vz * vz)
}

/**
 * The least curl in [lo, hi] at which the contact's reach equals `want`, or the curl of longest reach if none
 * does. Reach usually shrinks as the finger curls, but a contact towards the back of the tip (a rolled thumb's)
 * first moves out: it rises (if at all) to one longest point and falls after it; sampled at 12 steps for the turn
 * (from the chain's table over its full range), then found by false position (Illinois). The least curl keeps the
 * thumb straight where it can be (Ortmann; Taubman). Leaves the 13 sampled reaches in `_scan`.
 */
function curlFor(f: Flat, d: ChainData, lo: number, hi: number, want: number): number {
  const full = lo === d.curl[0] && hi === d.curl[1]
  const A = f.scan
  for (let i = 0; i <= SCANS; i++) {
    if (full) {
      const o = i * 12
      const x = A[o] * cx + A[o + 1] * cy + A[o + 2] * cz + A[o + 9]
      const y = A[o + 3] * cx + A[o + 4] * cy + A[o + 5] * cz + A[o + 10]
      const z = A[o + 6] * cx + A[o + 7] * cy + A[o + 8] * cz + A[o + 11]
      _scan[i] = Math.sqrt(x * x + y * y + z * z)
    } else _scan[i] = reach(f, lo + ((hi - lo) * i) / SCANS)
  }
  let top = lo
  let best = _scan[0]
  for (let i = 1; i <= SCANS; i++) {
    if (_scan[i] > best) {
      best = _scan[i]
      top = lo + ((hi - lo) * i) / SCANS
    }
  }
  if (want >= best) return top
  const rising = _scan[0] <= want
  if (!rising && _scan[SCANS] >= want) return hi
  // A sign change of reach − want in [a, b].
  let a = rising ? lo : top
  let b = rising ? top : hi
  let fa = reach(f, a) - want
  let fb = reach(f, b) - want
  let side = 0
  for (let i = 0; i < 30; i++) {
    const c = (a * fb - b * fa) / (fb - fa)
    const fc = reach(f, c) - want
    if (Math.abs(fc) < 1e-10 || Math.abs(b - a) < 1e-9) return c
    if (fc < 0 === fa < 0) {
      a = c
      fa = fc
      if (side === -1) fb /= 2
      side = -1
    } else {
      b = c
      fb = fc
      if (side === 1) fa /= 2
      side = 1
    }
  }
  return (a + b) / 2
}

/** The root's turn Rz(spread · sign) · Rx(flex) · Ry(twist) into (r0 … r8). */
function rootMatrix(d: ChainData, flex: number, spread: number, twist: number): void {
  const a = spread * d.spreadSign
  const ca = Math.cos(a)
  const sa = Math.sin(a)
  const cb = Math.cos(flex)
  const sb = Math.sin(flex)
  const m0 = ca, m1 = -sa * cb, m2 = sa * sb
  const m3 = sa, m4 = ca * cb, m5 = -ca * sb
  const m6 = 0, m7 = sb, m8 = cb
  if (twist) {
    const cc = Math.cos(twist)
    const sc = Math.sin(twist)
    r0 = m0 * cc - m2 * sc; r1 = m1; r2 = m0 * sc + m2 * cc
    r3 = m3 * cc - m5 * sc; r4 = m4; r5 = m3 * sc + m5 * cc
    r6 = m6 * cc - m8 * sc; r7 = m7; r8 = m6 * sc + m8 * cc
    return
  }
  r0 = m0; r1 = m1; r2 = m2; r3 = m3; r4 = m4; r5 = m5; r6 = m6; r7 = m7; r8 = m8
}

/** The tip's lowest point along `down` (root rest frame) for the root's turn and a curl, into (cx, cy, cz). */
function lowest(d: ChainData, f: Flat, curl: number, down: Vector3): void {
  let x = r0 * down.x + r3 * down.y + r6 * down.z
  let y = r1 * down.x + r4 * down.y + r7 * down.z
  let z = r2 * down.x + r5 * down.y + r8 * down.z
  const h = f.h
  for (let i = 0; i < f.nh; i++) {
    const b = i * HINGE
    // (rest · Rx(th))⁻¹ = Rx(−th) · restᵀ
    const tx = h[b + 3] * x + h[b + 6] * y + h[b + 9] * z
    const ty = h[b + 4] * x + h[b + 7] * y + h[b + 10] * z
    const tz = h[b + 5] * x + h[b + 8] * y + h[b + 11] * z
    const th = curl * h[b + 12]
    const c = Math.cos(th)
    const s = Math.sin(th)
    x = tx
    y = ty * c + tz * s
    z = -ty * s + tz * c
  }
  const n = Math.sqrt(x * x + y * y + z * z)
  support(d, _dir.set(x / n, y / n, z / n), _sup)
  cx = _sup.x
  cy = _sup.y
  cz = _sup.z
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

/**
 * The same solve compiled to WebAssembly (kernel.ts): flex, spread, curl, twist, miss, want, reachMin, reachMax,
 * clamped (0/1) and where the contact landed (x y z), for a target and down in the root's rest frame.
 */
export type ChainKernel = (d: ChainData, tx: number, ty: number, tz: number, dx: number, dy: number, dz: number, octave: number) => ArrayLike<number>
let kernel: ChainKernel | null = null

/** Routes `solveChain` through the WebAssembly kernel, or back to TypeScript (null). */
export function setChainKernel(k: ChainKernel | null): void {
  kernel = k
}

/** The kernel `solveChain` goes through, if any. */
export function chainKernel(): ChainKernel | null {
  return kernel
}

/**
 * Turns one finger so its contact lands on `target` (root rest frame): curl from the distance, then the
 * root's flexion and spread from the direction (flexion first, keeping x; then spread about Z, keeping z), each
 * within its range; spread narrows as the MCP flexes (limits.ts). The thumb's root rolls with its swing
 * (`thumbRoll`). `octave` (0–1) keeps the thumb from bending back: an octave reaches with it straight. Three
 * passes: the first from the pad, then from the lowest point of the last pose. `at` receives where the contact
 * lands.
 */
export function solveChain(d: ChainData, target: Vector3, down: Vector3, octave = 0, at?: Vector3): ChainPose {
  if (kernel) {
    const o = kernel(d, target.x, target.y, target.z, down.x, down.y, down.z, octave)
    if (at) at.set(o[9], o[10], o[11])
    return { flex: o[0], spread: o[1], curl: o[2], twist: o[3], miss: o[4], want: o[5], reachMin: o[6], reachMax: o[7], clamped: o[8] !== 0 }
  }
  const f = flatOf(d)
  const want = target.length()
  const curlMin = d.thumb ? d.curl[0] * (1 - octave) : d.curl[0]
  cx = f.pad[0]
  cy = f.pad[1]
  cz = f.pad[2]
  const pose: ChainPose = { flex: 0, spread: 0, curl: 0, twist: 0, miss: 0, want, reachMin: 0, reachMax: 0, clamped: false }
  for (let pass = 0; pass < 3; pass++) {
    const curl = curlFor(f, d, curlMin, d.curl[1], want)
    contactInRoot(f, curl)
    let px = vx
    const py = vy
    let pz = vz
    if (pose.twist) {
      const c = Math.cos(pose.twist)
      const s = Math.sin(pose.twist)
      const nx = c * px + s * pz
      pz = -s * px + c * pz
      px = nx
    }
    const scale = Math.sqrt(px * px + py * py + pz * pz) / Math.max(1e-12, want)
    const tx = target.x * scale
    const ty = target.y * scale
    const tz = target.z * scale
    const r = Math.hypot(py, pz)
    const phi = Math.atan2(pz, py)
    const flexRaw = Math.asin(clamp(tz / Math.max(1e-12, r), -1, 1)) - phi
    const flex = clamp(flexRaw, d.flex[0], d.flex[1])
    const yz = r * Math.cos(flex + phi)
    const local = Math.atan2(ty, tx) - Math.atan2(yz, px)
    const spreadRaw = Math.atan2(Math.sin(local), Math.cos(local)) * d.spreadSign
    const k = d.thumb ? 1 : spreadScale((flex * 180) / Math.PI)
    const spread = clamp(spreadRaw, d.spread[0] * k, d.spread[1] * k)
    pose.flex = flex
    pose.spread = spread
    pose.curl = curl
    pose.clamped = flex !== flexRaw || spread !== spreadRaw || curl === curlMin || curl === d.curl[1]
    if (pass === 2) {
      // The last pass's scan, from this contact over [curlMin, curl max].
      pose.reachMin = _scan[SCANS]
      pose.reachMax = _scan[0]
      break
    }
    if (d.thumb) pose.twist = thumbRoll(flex, spread) * d.rollSign
    rootMatrix(d, flex, spread, pose.twist)
    lowest(d, f, curl, down)
  }
  // Where the contact (the lowest point of the final pose) lands.
  rootMatrix(d, pose.flex, pose.spread, pose.twist)
  lowest(d, f, pose.curl, down)
  contactInRoot(f, pose.curl)
  const ax = r0 * vx + r1 * vy + r2 * vz
  const ay = r3 * vx + r4 * vy + r5 * vz
  const az = r6 * vx + r7 * vy + r8 * vz
  pose.miss = Math.hypot(ax - target.x, ay - target.y, az - target.z)
  if (at) at.set(ax, ay, az)
  return pose
}
