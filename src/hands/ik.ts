import { Matrix4, Quaternion, Vector3, type Bone } from 'three'
import { FINGER_BONES, type Finger, type HandRig } from './rig'

/**
 * Deterministic finger IK on the normalised rig (see rig.ts).
 *
 * Each finger is a root joint that swings within limits, followed by hinge joints that flex together in
 * fixed ratios, as the DIP follows the PIP in a real finger (θDIP ≈ 0.67–0.76 θPIP: Rijpkema & Girard
 * 1991; Hahn et al. 1995). With the ratios fixed, how far the fingertip reaches from the root joint falls
 * steadily as the finger curls, so one bisection finds the curl that matches the distance to the target.
 * The root then turns as a universal joint, flexion about its own axis and then sideways about the bent
 * bone's dorsal axis (no turn about the bone, which an MCP joint barely allows), solved in closed form and
 * clamped angle by angle, so a target beyond a limit leaves the finger at the limit without a jump.
 *
 * Where a finger meets a key is not a fixed point of the bone: a curved finger lands near its tip, a flat
 * one on its pad, and the thumb on the side of its tip. The contact is the lowest point of the fingertip's
 * skin (`HandRig.tipSkin`) in the pose the finger ends up in, found by solving again from it a fixed
 * number of times, so no part of the tip sinks into the key it touches.
 *
 * The root joint carries most of a keystroke, as the MCP does in pianists (Goebl & Palmer 2013), rather
 * than the fingertip joints a CCD solver would move first. There is no iteration state and no warm start:
 * the same target always gives the same pose, so the pose is a pure function of score time.
 *
 * The thumb's bones in this model are named one step off from anatomy: `thumb_trapez` spans the first
 * metacarpal (46 mm, cf. 46.2 mm in Buryanov & Kotiuk 2010) and swings at the CMC joint, `thumb_meta` is
 * the proximal phalanx (MCP), and so on. The thumb chain is rooted at `thumb_trapez` accordingly.
 */

export interface ChainSpec {
  /** Bone whose rotation swings the finger (its rest frame is the solve frame). */
  root: string
  /** The flexing joints, proximal first, each with its share of the curl. */
  hinge: Array<[string, number]>
  /** Curl range (radians) of the first hinge. */
  curl: [number, number]
  /** Root swing limits in radians: flexion about local Z, abduction about local X. */
  flex: [number, number]
  spread: [number, number]
  /** Where the finger first meets a key before the pose is known: the tip skin lowest along this direction in the last bone's frame (palmar −x, along +y). */
  pad: [number, number]
}

const deg = Math.PI / 180

// Root limits from rest (close to anatomical neutral), within typical active ranges: MCP flexion to 90°,
// extension to 30° (a lifted finger uses it); spread is + towards the little finger: index 20° radial and
// 15° ulnar, middle ±12°, ring ±15°, little finger 30° abduction and 10° back. Beyond these the finger
// stops at the limit.
export const CHAINS: Record<Finger, ChainSpec> = {
  1: { root: 'thumb_trapez', hinge: [['thumb_meta', 1], ['thumb_prox', 0.8], ['thumb_dist', 0.4]], curl: [-10 * deg, 55 * deg], flex: [-30 * deg, 75 * deg], spread: [-55 * deg, 55 * deg], pad: [-0.94, 0.34] },
  2: { root: 'index_prox', hinge: [['index_midd', 1], ['index_dist', 0.7]], curl: [0, 100 * deg], flex: [-30 * deg, 90 * deg], spread: [-20 * deg, 15 * deg], pad: [-0.5, 0.87] },
  3: { root: 'midd_prox', hinge: [['midd_midd', 1], ['midd_dist', 0.7]], curl: [0, 100 * deg], flex: [-30 * deg, 90 * deg], spread: [-12 * deg, 12 * deg], pad: [-0.5, 0.87] },
  4: { root: 'ring_prox', hinge: [['ring_midd', 1], ['ring_dist', 0.7]], curl: [0, 100 * deg], flex: [-30 * deg, 90 * deg], spread: [-15 * deg, 15 * deg], pad: [-0.5, 0.87] },
  5: { root: 'pinky_prox', hinge: [['pinky_midd', 1], ['pinky_dist', 0.7]], curl: [0, 100 * deg], flex: [-30 * deg, 90 * deg], spread: [-10 * deg, 30 * deg], pad: [-0.5, 0.87] },
}

const ONE = new Vector3(1, 1, 1)
const DOWN = new Vector3(0, -1, 0)
const zAxis = new Vector3(0, 0, 1)
const xAxis = new Vector3(1, 0, 0)
/** Softness of the fingertip's lowest point, model units (about 0.4 mm at the usual scale). */
const SOFT = 0.05
/** Solves per finger: the first from the nominal contact, then from the contact of the last pose. */
const PASSES = 3

const _q = new Quaternion()
const _r = new Quaternion()
const _m = new Matrix4()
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
  const [x, y] = CHAINS[f].pad
  return tipSupport(rig, f, _d.set(x, y, 0).normalize(), out)
}

/** Where a contact point (last bone's frame) sits in the root bone's rest frame for a given curl, with the root at rest. */
function contactInRoot(rig: HandRig, spec: ChainSpec, curl: number, contact: Vector3, out: Vector3): Vector3 {
  _m.identity()
  for (const [name, share] of spec.hinge) {
    const bone = rig.bones.get(name)!
    _q.copy(rig.rest.get(name)!).multiply(_r.setFromAxisAngle(zAxis, curl * share))
    _m.multiply(_n.compose(bone.position, _q, ONE))
  }
  return out.copy(contact).applyMatrix4(_m)
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

export interface SolveInfo { want: number; reachMin: number; reachMax: number; curl: number; flex: number; spread: number; clamped: boolean }

/**
 * Turns one finger so the lowest point of its tip lands on `target` (in world space). The hand root must be
 * placed and its world matrices up to date. Returns the distance left over, in world units.
 */
export function solveFinger(rig: HandRig, f: Finger, target: Vector3, info?: SolveInfo): number {
  const contact = nominalContact(rig, f, _c)
  for (let pass = 0; pass < PASSES; pass++) {
    solveFor(rig, f, target, contact, pass === PASSES - 1 ? info : undefined)
    if (pass < PASSES - 1) lowestPoint(rig, f, contact)
  }
  return contactPoint(rig, f, _w).distanceTo(target)
}

/** Poses the finger so that `contact` (last bone's frame) lands on the target. */
function solveFor(rig: HandRig, f: Finger, target: Vector3, contact: Vector3, info?: SolveInfo): void {
  const spec = CHAINS[f]
  const root = rig.bones.get(spec.root)!
  const parent = root.parent as Bone
  parent.updateWorldMatrix(true, false)
  // The target in the root joint's rest frame.
  _inv.multiplyMatrices(parent.matrixWorld, _n.compose(root.position, rig.rest.get(spec.root)!, ONE)).invert()
  const local = _v.copy(target).applyMatrix4(_inv)
  const want = local.length()

  // Reach shrinks as the finger curls: bisect the curl that matches the distance.
  let [lo, hi] = spec.curl
  const reach = (c: number) => contactInRoot(rig, spec, c, contact, _w).length()
  let curl: number
  if (reach(lo) <= want) curl = lo
  else if (reach(hi) >= want) curl = hi
  else {
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2
      if (reach(mid) > want) lo = mid
      else hi = mid
    }
    curl = (lo + hi) / 2
  }
  // The swing q = Rz(flex)·Rx(spread) that takes the curled contact p onto the target's direction:
  // spread from the sideways component, then flex within the bent plane.
  const p = contactInRoot(rig, spec, curl, contact, _w)
  const scale = p.length() / Math.max(1e-9, want)
  const tx = local.x * scale
  const ty = local.y * scale
  const tz = local.z * scale
  const side = Math.hypot(p.y, p.z)
  const spreadRaw = Math.asin(Math.max(-1, Math.min(1, tz / Math.max(1e-9, side)))) - Math.atan2(p.z, p.y)
  const inPlane = p.y * Math.cos(spreadRaw) - p.z * Math.sin(spreadRaw)
  const flexRaw = wrap(Math.atan2(ty, tx) - Math.atan2(inPlane, p.x))
  const flex = Math.min(Math.max(flexRaw, spec.flex[0]), spec.flex[1])
  const spread = Math.min(Math.max(spreadRaw, spec.spread[0]), spec.spread[1])
  if (info) {
    Object.assign(info, {
      want, reachMin: reach(spec.curl[1]), reachMax: reach(spec.curl[0]), curl: curl / deg, flex: flex / deg, spread: spread / deg,
      clamped: flex !== flexRaw || spread !== spreadRaw || curl === spec.curl[0] || curl === spec.curl[1],
    })
  }
  root.quaternion.copy(rig.rest.get(spec.root)!).multiply(_q.setFromAxisAngle(zAxis, flex)).multiply(_r.setFromAxisAngle(xAxis, spread))
  for (const [name, share] of spec.hinge) {
    rig.bones.get(name)!.quaternion.copy(rig.rest.get(name)!).multiply(_q.setFromAxisAngle(zAxis, curl * share))
  }
  root.updateWorldMatrix(false, true)
}

/** The lowest point of the fingertip in its current pose, in the last bone's frame. */
function lowestPoint(rig: HandRig, f: Finger, out: Vector3): Vector3 {
  const last = rig.bones.get(FINGER_BONES[f][3])!
  last.updateWorldMatrix(true, false)
  const dir = _d.copy(DOWN).transformDirection(_inv.copy(last.matrixWorld).invert())
  return tipSupport(rig, f, dir, out)
}

/** Longest reach from the finger's root joint to its contact (finger straight), in model units. */
export function maxReach(rig: HandRig, f: Finger): number {
  return contactInRoot(rig, CHAINS[f], CHAINS[f].curl[0], nominalContact(rig, f, new Vector3()), new Vector3()).length()
}

/** Shortest reach from the finger's root joint to its contact (finger curled as far as it goes), in model units. */
export function minReach(rig: HandRig, f: Finger): number {
  return contactInRoot(rig, CHAINS[f], CHAINS[f].curl[1], nominalContact(rig, f, new Vector3()), new Vector3()).length()
}

/** World position of the lowest point of a finger's tip in its current pose. */
export function contactPoint(rig: HandRig, f: Finger, out: Vector3): Vector3 {
  const last = rig.bones.get(FINGER_BONES[f][3])!
  return lowestPoint(rig, f, out).applyMatrix4(last.matrixWorld)
}

/** Puts every bone back to its rest rotation. */
export function resetPose(rig: HandRig): void {
  for (const [name, q] of rig.rest) rig.bones.get(name)!.quaternion.copy(q)
}
