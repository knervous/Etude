import { Matrix4, Quaternion, Vector3, type Bone } from 'three'
import { distalBone, type Finger, type HandRig } from './rig'
import { placeHand, type WristPose } from './scene'

/**
 * Deterministic finger & whole-hand IK on the bespoke piano-hand rig (`tools/build-hands.py`).
 *
 * Bone frame convention (identical on both true Left and Right armatures):
 *   local +Y : distal along bone
 *   local +Z : palmar (flexion direction)
 *   local +X : Y × Z  (so +rotation about local +X always flexes toward the palm!)
 *   local +Z : spread axis (+rotation about +Z swings toward +X_world: ulnar on right, radial on left)
 *
 * Each finger is a root joint that swings within anatomical limits (`Rx(flex) · Rz(spread)`), followed by
 * hinge joints flexing together in physiological ratios (θDIP ≈ 0.7 θPIP). On the thumb's CMC saddle joint,
 * axial pronation (`Ry`) couples smoothly with adduction/flexion (opposition), so during thumb-under passages
 * the thumb rolls cleanly onto its radial pad instead of dragging its shaft through adjacent keys.
 *
 * `solveHand` adds a fast, deterministic, closed-loop wrist + palmar-arch refinement: when any active finger
 * would otherwise fall short or clamp against a knuckle limit, the wrist smoothly yields in (x, y, z, yaw,
 * pitch, roll) and the 4th/5th metacarpals flatten slightly so every playing finger lands accurately on its key.
 */

export interface ChainSpec {
  /** Bone whose rotation swings the finger (its rest frame is the solve frame). */
  root: string
  /** The flexing joints, proximal first, each with its share of the curl. */
  hinge: Array<[string, number]>
  /** Curl range (radians) of the first hinge, relative to the gently curved rest pose. */
  curl: [number, number]
  /** Root swing limits in radians, relative to rest: flexion about local +X, ulnar spread (+ towards pinky). */
  flex: [number, number]
  spread: [number, number]
  /** Nominal tip contact direction in the last bone's frame: [along +y, palmar +z]. */
  pad: [number, number]
}

const deg = Math.PI / 180
const FINGERS: Finger[] = [1, 2, 3, 4, 5]

// Limits are relative to the gently curved rest pose (~15° MCP, ~23° PIP, ~15° DIP on F2–F5;
// ~10° MCP, ~12° IP on thumb), so negative curl/flex straightens cleanly to anatomical 0° (or
// slight active extension at MCP) and positive flex curls within physiological active range.
export const CHAINS: Record<Finger, ChainSpec> = {
  1: { root: 'thumb_cmc', hinge: [['thumb_mcp', 1], ['thumb_ip', 0.85]], curl: [-18 * deg, 55 * deg], flex: [-35 * deg, 55 * deg], spread: [-56 * deg, 55 * deg], pad: [0.55, 0.84] },
  2: { root: 'index_prox', hinge: [['index_midd', 1], ['index_dist', 0.7]], curl: [-28 * deg, 74 * deg], flex: [-44 * deg, 76 * deg], spread: [-26 * deg, 16 * deg], pad: [0.85, 0.52] },
  3: { root: 'midd_prox', hinge: [['midd_midd', 1], ['midd_dist', 0.7]], curl: [-28 * deg, 74 * deg], flex: [-45 * deg, 75 * deg], spread: [-15 * deg, 15 * deg], pad: [0.85, 0.52] },
  4: { root: 'ring_prox', hinge: [['ring_midd', 1], ['ring_dist', 0.7]], curl: [-28 * deg, 74 * deg], flex: [-46 * deg, 74 * deg], spread: [-16 * deg, 16 * deg], pad: [0.85, 0.52] },
  5: { root: 'pinky_prox', hinge: [['pinky_midd', 1], ['pinky_dist', 0.7]], curl: [-28 * deg, 74 * deg], flex: [-45 * deg, 75 * deg], spread: [-12 * deg, 36 * deg], pad: [0.85, 0.52] },
}

const ONE = new Vector3(1, 1, 1)
const DOWN = new Vector3(0, -1, 0)
const xAxis = new Vector3(1, 0, 0)
const yAxis = new Vector3(0, 1, 0)
const zAxis = new Vector3(0, 0, 1)
/** Softness of the fingertip's lowest point, model units (0.4 mm at 1 m = 1000 mm). */
const SOFT = 0.0004
/** Solves per finger: the first from the nominal contact, then from the lowest point of the last pose. */
const PASSES = 3

const _q = new Quaternion()
const _r = new Quaternion()
const _t = new Quaternion()
const _n = new Matrix4()
const _inv = new Matrix4()
const _v = new Vector3()
const _w = new Vector3()
const _c = new Vector3()
const _d = new Vector3()

/**
 * The point of a fingertip that is lowest along `dir` (in the last bone's frame), smoothed: a weighted mean
 * of the tip's skin points pushed out to their log-sum-exp height, so it moves continuously as the finger
 * turns and never sits above the true lowest point.
 */
export function tipSupport(rig: HandRig, f: Finger, dir: Vector3, out: Vector3): Vector3 {
  const pts = rig.tipSkin[f]
  let top = -Infinity
  for (let i = 0; i < pts.length; i += 3) top = Math.max(top, pts[i] * dir.x + pts[i + 1] * dir.y + pts[i + 2] * dir.z)
  let sum = 0
  let x = 0
  let y = 0
  let z = 0
  for (let i = 0; i < pts.length; i += 3) {
    const w = Math.exp((pts[i] * dir.x + pts[i + 1] * dir.y + pts[i + 2] * dir.z - top) / SOFT)
    sum += w
    x += w * pts[i]
    y += w * pts[i + 1]
    z += w * pts[i + 2]
  }
  out.set(x / sum, y / sum, z / sum)
  const lse = top + SOFT * Math.log(sum)
  return out.addScaledVector(dir, lse - out.dot(dir))
}

/** The contact before the pose is known: the tip's lowest point along the chain's nominal direction. */
function nominalContact(rig: HandRig, f: Finger, out: Vector3): Vector3 {
  const [y, z] = CHAINS[f].pad
  return tipSupport(rig, f, _d.set(0, y, z).normalize(), out)
}

/** Where a contact point (last bone's frame) sits in the root bone's rest frame for a given curl and axial twist. */
function contactInRoot(rig: HandRig, spec: ChainSpec, curl: number, twist: number, contact: Vector3, out: Vector3): Vector3 {
  out.copy(contact)
  for (let i = spec.hinge.length - 1; i >= 0; i--) {
    const [name, share] = spec.hinge[i]
    const bone = rig.bones.get(name)!
    out.applyQuaternion(_q.copy(rig.rest.get(name)!).multiply(_r.setFromAxisAngle(xAxis, curl * share)))
    out.add(bone.position)
  }
  if (twist !== 0) out.applyQuaternion(_q.setFromAxisAngle(yAxis, twist))
  return out
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

export interface SolveInfo {
  want: number
  reachMin: number
  reachMax: number
  curl: number
  flex: number
  spread: number
  clamped: boolean
}

/** Coupled axial pronation (opposition) on the thumb CMC joint as it sweeps ulnarly or flexes under the palm. */
function thumbOpposition(side: HandRig['side'], flex: number, spread: number): number {
  const sideSign = side === 'right' ? 1 : -1
  // Positive spread = ulnar (under palm), positive flex = palmar: pronate smoothly onto the radial pad.
  const opp = clamp(0.38 * Math.max(0, spread) + 0.18 * Math.max(0, flex) - 0.18 * Math.max(0, -spread), -20 * deg, 30 * deg)
  return opp * sideSign
}

/**
 * Turns one finger so the lowest point of its tip lands on `target` (in world space). The hand root must be
 * placed and its world matrices up to date. Returns the distance left over, in world units.
 */
export function solveFinger(rig: HandRig, f: Finger, target: Vector3, info?: SolveInfo, octave = 0): number {
  const contact = nominalContact(rig, f, _c)
  // An octave reaches with the thumb nearly straight. Bending back past that point reduces its reach
  // and lets the solver jump between a backward bend and a curled pose.
  const curlMin = CHAINS[f].curl[0] + (f === 1 ? 14 * deg * octave : 0)
  let twist = 0
  for (let pass = 0; pass < PASSES; pass++) {
    const out = solveFor(rig, f, target, contact, twist, curlMin, pass === PASSES - 1 ? info : undefined)
    if (f === 1) twist = thumbOpposition(rig.side, out.flex, out.spread)
    if (pass < PASSES - 1) lowestPoint(rig, f, contact)
  }
  return contactPoint(rig, f, _w).distanceTo(target)
}

/** Poses the finger so that `contact` (last bone's frame) lands on the target. */
function solveFor(
  rig: HandRig,
  f: Finger,
  target: Vector3,
  contact: Vector3,
  twist: number,
  curlMin: number,
  info?: SolveInfo,
): { flex: number; spread: number; curl: number } {
  const spec = CHAINS[f]
  const root = rig.bones.get(spec.root)!
  const parent = root.parent as Bone
  parent.updateWorldMatrix(true, false)
  // The target in the root joint's rest frame.
  _inv.multiplyMatrices(parent.matrixWorld, _n.compose(root.position, rig.rest.get(spec.root)!, ONE)).invert()
  const local = _v.copy(target).applyMatrix4(_inv)
  const want = local.length()

  // Reach shrinks monotonically as the finger curls: bisect the curl that matches the distance.
  let lo = curlMin
  let hi = spec.curl[1]
  const reach = (c: number) => contactInRoot(rig, spec, c, twist, contact, _w).length()
  let curl: number
  if (reach(lo) <= want) curl = lo
  else if (reach(hi) >= want) curl = hi
  else {
    for (let i = 0; i < 17; i++) {
      const mid = (lo + hi) / 2
      if (reach(mid) > want) lo = mid
      else hi = mid
    }
    curl = (lo + hi) / 2
  }

  // Closed-form universal swing q = Rx(flex) · Rz(spreadLocal) taking curled contact p onto target's direction:
  // Rx(flex) leaves x unchanged, so spreadLocal solves p.x*cos(s) - p.y*sin(s) = tx, then flex rotates (p1.y, p.z) -> (ty, tz).
  const p = contactInRoot(rig, spec, curl, twist, contact, _w)
  const scale = p.length() / Math.max(1e-9, want)
  const tx = local.x * scale
  const ty = local.y * scale
  const tz = local.z * scale
  const side = Math.hypot(p.x, p.y)
  const spreadLocalRaw = Math.asin(clamp(-tx / Math.max(1e-9, side), -1, 1)) + Math.atan2(p.x, p.y)
  const sideSign = rig.side === 'right' ? 1 : -1
  const spreadRaw = spreadLocalRaw * sideSign
  const spread = clamp(spreadRaw, spec.spread[0], spec.spread[1])
  const spreadLocal = spread * sideSign
  const inPlane = p.x * Math.sin(spreadLocal) + p.y * Math.cos(spreadLocal)
  const flexRaw = wrap(Math.atan2(tz, ty) - Math.atan2(p.z, inPlane))
  const flex = clamp(flexRaw, spec.flex[0], spec.flex[1])

  if (info) {
    Object.assign(info, {
      want,
      reachMin: reach(spec.curl[1]),
      reachMax: reach(curlMin),
      curl: curl / deg,
      flex: flex / deg,
      spread: spread / deg,
      clamped: flex !== flexRaw || spread !== spreadRaw || curl === curlMin || curl === spec.curl[1],
    })
  }

  root.quaternion
    .copy(rig.rest.get(spec.root)!)
    .multiply(_q.setFromAxisAngle(xAxis, flex))
    .multiply(_r.setFromAxisAngle(zAxis, spreadLocal))
  if (twist !== 0) root.quaternion.multiply(_t.setFromAxisAngle(yAxis, twist))
  for (const [name, share] of spec.hinge) {
    rig.bones.get(name)!.quaternion.copy(rig.rest.get(name)!).multiply(_q.setFromAxisAngle(xAxis, curl * share))
  }
  root.updateWorldMatrix(false, true)
  return { flex, spread, curl }
}

/** Subtle palmar arch flattening/cupping on the 4th and 5th metacarpals. */
function applyPalmArch(rig: HandRig, arch: number): void {
  const sideSign = rig.side === 'right' ? 1 : -1
  const ring = rig.bones.get('ring_meta')
  const pinky = rig.bones.get('pinky_meta')
  if (ring) {
    ring.quaternion.copy(rig.rest.get('ring_meta')!).multiply(_q.setFromAxisAngle(xAxis, arch * 0.45))
  }
  if (pinky) {
    pinky.quaternion
      .copy(rig.rest.get('pinky_meta')!)
      .multiply(_q.setFromAxisAngle(xAxis, arch))
      .multiply(_r.setFromAxisAngle(zAxis, -arch * 0.35 * sideSign))
  }
}

export interface PointLike {
  x: number
  y: number
  z: number
}

export interface WristRefinement extends WristPose {
  arch: number
}

interface HandFit {
  info?: Partial<Record<Finger, SolveInfo>>
  refined?: WristRefinement
  /** 0–1 preference for translation and a steady palm during a thumb octave. */
  octave?: number
}

/** Re-solves finger contact after placing the wrist on an already fitted trajectory. */
export function solveAtWrist(
  rig: HandRig, pose: WristRefinement, scale: number, tips: Record<Finger, PointLike>,
  { info, octave }: Omit<HandFit, 'refined'> = {},
): Record<Finger, number> {
  applyPalmArch(rig, pose.arch)
  placeHand(rig, pose, scale)
  const solve = (f: Finger) => solveFinger(rig, f, _targets[f].copy(tips[f]), info?.[f], octave)
  return { 1: solve(1), 2: solve(2), 3: solve(3), 4: solve(4), 5: solve(5) }
}

const PHASE_WEIGHT: Record<string, number> = { key: 6, reach: 1.5, release: 1.5, idle: 0.1 }

/** Converts per-finger motion phases into whole-hand IK weights so active keystrokes take priority. */
export function phaseWeights(phase: Record<Finger, string>): Record<Finger, number> {
  return {
    1: PHASE_WEIGHT[phase[1]] ?? 1,
    2: PHASE_WEIGHT[phase[2]] ?? 1,
    3: PHASE_WEIGHT[phase[3]] ?? 1,
    4: PHASE_WEIGHT[phase[4]] ?? 1,
    5: PHASE_WEIGHT[phase[5]] ?? 1,
  }
}

const _targets: Record<Finger, Vector3> = {
  1: new Vector3(),
  2: new Vector3(),
  3: new Vector3(),
  4: new Vector3(),
  5: new Vector3(),
}

/**
 * Whole-hand closed-loop IK: places the wrist at `wrist`, solves all five fingers, and whenever any weighted
 * finger falls short of its target (e.g. a wide chord, octave, or tight spread), deterministically refines a
 * small bounded wrist adjustment `(x, y, z, yaw, pitch, roll)` + 4th/5th metacarpal arch to close the residual.
 *
 * Pure function of `(wrist, tips, weights)`: no cross-frame state, fully seek-safe, returns per-finger misses (mm).
 */
export function solveHand(
  rig: HandRig,
  wrist: WristPose,
  scale: number,
  tips: Record<Finger, PointLike>,
  weights?: Partial<Record<Finger, number>>,
  { info, refined, octave = 0 }: HandFit = {},
): Record<Finger, number> {
  for (const f of FINGERS) _targets[f].set(tips[f].x, tips[f].y, tips[f].z)
  const w: Record<Finger, number> = {
    1: weights?.[1] ?? 1,
    2: weights?.[2] ?? 1,
    3: weights?.[3] ?? 1,
    4: weights?.[4] ?? 1,
    5: weights?.[5] ?? 1,
  }

  const misses: Record<Finger, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
  const evalPose = (p: WristPose, arch: number, recordInfo: boolean): number => {
    applyPalmArch(rig, arch)
    placeHand(rig, p, scale)
    let cost = 0
    for (const f of FINGERS) {
      const m = solveFinger(rig, f, _targets[f], recordInfo ? info?.[f] : undefined, octave)
      misses[f] = m
      cost += w[f] * m * m
    }
    return cost
  }

  // Fast path: if every weighted finger already lands within 0.35 mm, keep the exact planned wrist.
  const baseErr = evalPose(wrist, 0, true)
  let worstWeighted = 0
  for (const f of FINGERS) if (w[f] > 0.2) worstWeighted = Math.max(worstWeighted, misses[f])
  if (worstWeighted <= 0.35) {
    if (refined) Object.assign(refined, wrist, { arch: 0 })
    return misses
  }

  // Bounded coordinate refinement on wrist delta + palmar arch (purely deterministic, fixed steps).
  const cur: WristPose = { ...wrist }
  let arch = 0
  const reg = (p: WristPose, a: number) => {
    const dx = p.x - wrist.x
    const dy = p.y - wrist.y
    const dz = p.z - wrist.z
    const dyaw = (p.yaw - wrist.yaw) / deg
    const dpitch = (p.pitch - wrist.pitch) / deg
    const droll = (p.roll - wrist.roll) / deg
    const da = a / deg
    // Small quadratic tether keeps the wrist close to the smooth C2 planned path unless needed to close a miss.
    const slideCost = 0.008 + 0.018 * octave
    const turnCost = 0.015 + 0.105 * octave
    return slideCost * (dx * dx + dz * dz + 1.5 * dy * dy) + turnCost * (dyaw * dyaw + dpitch * dpitch + 0.6 * droll * droll + 0.4 * da * da)
  }
  const allowed = (p: WristPose, a: number) =>
    Math.abs(p.x - wrist.x) <= 14 + 8 * octave &&
    p.y - wrist.y >= -14 &&
    p.y - wrist.y <= 10 &&
    Math.abs(p.z - wrist.z) <= 16 + 8 * octave &&
    Math.abs(p.yaw - wrist.yaw) <= (12 - 7 * octave) * deg &&
    Math.abs(p.pitch - wrist.pitch) <= (10 - 5 * octave) * deg &&
    Math.abs(p.roll - wrist.roll) <= (18 - 12 * octave) * deg &&
    a >= (-10 + 5 * octave) * deg &&
    a <= (14 - 8 * octave) * deg

  let best = baseErr + reg(cur, arch)
  const axes: Array<['x' | 'y' | 'z' | 'yaw' | 'pitch' | 'roll' | 'arch', number]> = [
    ['x', 1],
    ['z', 1],
    ['y', 1],
    ['yaw', 0.9 * deg],
    ['roll', 1.2 * deg],
    ['pitch', 0.8 * deg],
    ['arch', 1.0 * deg],
  ]

  for (const step of [4, 1.5, 0.5]) {
    for (let pass = 0; pass < 3; pass++) {
      let moved = false
      for (const [axis, unit] of axes) {
        for (const sgn of [1, -1]) {
          const trial: WristPose = { ...cur }
          let ta = arch
          if (axis === 'arch') ta += sgn * step * unit
          else trial[axis] += sgn * step * unit
          if (!allowed(trial, ta)) continue
          const c = evalPose(trial, ta, false) + reg(trial, ta)
          if (c < best - 1e-4) {
            best = c
            Object.assign(cur, trial)
            arch = ta
            moved = true
            break
          }
        }
      }
      if (!moved) break
    }
  }

  evalPose(cur, arch, true)
  if (refined) Object.assign(refined, cur, { arch })
  return misses
}

/** The lowest point of the fingertip in its current pose, in the last bone's frame. */
function lowestPoint(rig: HandRig, f: Finger, out: Vector3): Vector3 {
  const last = rig.bones.get(distalBone(f))!
  last.updateWorldMatrix(true, false)
  const dir = _d.copy(DOWN).transformDirection(_inv.copy(last.matrixWorld).invert())
  return tipSupport(rig, f, dir, out)
}

/** Longest reach from the finger's root joint to its contact (finger straight), in model units. */
export function maxReach(rig: HandRig, f: Finger): number {
  return contactInRoot(rig, CHAINS[f], CHAINS[f].curl[0], 0, nominalContact(rig, f, new Vector3()), new Vector3()).length()
}

/** Shortest reach from the finger's root joint to its contact (finger curled as far as it goes), in model units. */
export function minReach(rig: HandRig, f: Finger): number {
  return contactInRoot(rig, CHAINS[f], CHAINS[f].curl[1], 0, nominalContact(rig, f, new Vector3()), new Vector3()).length()
}

/** World position of the lowest point of a finger's tip in its current pose. */
export function contactPoint(rig: HandRig, f: Finger, out: Vector3): Vector3 {
  const last = rig.bones.get(distalBone(f))!
  return lowestPoint(rig, f, out).applyMatrix4(last.matrixWorld)
}

/** Puts every bone back to its rest rotation. */
export function resetPose(rig: HandRig): void {
  for (const [name, q] of rig.rest) rig.bones.get(name)!.quaternion.copy(q)
}
