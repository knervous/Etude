import { Matrix4, Quaternion, Vector3 } from 'three'
import { keyCenter } from './keyboard'
import { FOREARM_TWIST, WRIST_LIMITS, clamp } from './limits'
import type { HandRig, Side } from './rig'
import { armFor, type HandSpec } from './spec'

/**
 * The arm behind each hand. The planner says where the wrist is and how the hand is turned; the arm decides
 * where the elbow goes, so the forearm points the way a seated pianist's does, and what is left over becomes
 * forearm rotation and wrist flexion and deviation, each kept inside its range (limits.ts).
 *
 * The player sits centred on middle C. The shoulder joint centres are 0.95 hand lengths either side of the
 * middle (ANSUR II half biacromial breadth less 17 mm to the joint centre), about 290 mm above the white keys for
 * a medium hand (in proportion to the upper arm) and 420 mm in front of them (Ortmann's 737 mm from shoulder to
 * the top key, scaled). The elbow goes where the forearm is level with the keys (Taubman; Ortmann's horizontal
 * forearm), outside rather than inside; where no level forearm is possible it goes as low as the arm allows,
 * so it rises and swings out towards the ends of the keyboard. Beyond the arm's reach the trunk leans towards
 * the hand (Ortmann 1929; Turner 2022).
 */

const deg = Math.PI / 180
const CENTRE = keyCenter(60)

/** Shoulder joint centre for one side, keyboard mm. */
export function shoulderOf(side: Side, spec: HandSpec, out = new Vector3()): Vector3 {
  const half = 0.95 * spec.length
  return out.set(CENTRE + (side === 'right' ? half : -half), (290 * armFor(spec).upper) / 271, 420)
}

const _s = new Vector3()
const _u = new Vector3()
const _p = new Vector3()
const _c = new Vector3()

/** Elbow position for a wrist position (keyboard mm): two-bone IK, the forearm level where it can be. */
export function elbowFor(side: Side, spec: HandSpec, wrist: Vector3, out = new Vector3()): Vector3 {
  const { upper, fore } = armFor(spec)
  const s = shoulderOf(side, spec, _s)
  const d = _u.subVectors(wrist, s)
  let dist = d.length()
  // Out of reach: the trunk leans and shifts towards the hand until it is just in reach.
  const reach = 0.97 * (upper + fore)
  if (dist > reach) {
    s.addScaledVector(d, (dist - reach) / dist)
    d.subVectors(wrist, s)
    dist = reach
  }
  d.normalize()
  const a = (upper * upper - fore * fore + dist * dist) / (2 * dist)
  const h = Math.sqrt(Math.max(0, upper * upper - a * a))
  // The elbow lies on a circle about the shoulder–wrist line (centre c, radius h, in the plane normal to d).
  // Down that plane is u; across it, v (outwards for this side). The level forearm is the point at the wrist's
  // height: u·cos θ for the drop, the outer of the two such points; below the circle's reach, its lowest point.
  const c = _c.copy(s).addScaledVector(d, a)
  const u = _p.set(0, -1, 0).addScaledVector(d, d.y)
  const ul = u.length()
  if (h < 1e-6 || ul < 1e-6) return out.copy(c)
  u.divideScalar(ul)
  const v = _v.crossVectors(d, u)
  if (v.x * (side === 'right' ? 1 : -1) < 0) v.negate()
  // Height along u per unit: u.y = −ul (u is the steepest way down in the plane).
  const drop = (c.y - wrist.y) / (h * ul)
  const cos = Math.max(-1, Math.min(1, drop))
  const sin = Math.sqrt(Math.max(0, 1 - cos * cos))
  return out.copy(c).addScaledVector(u, h * cos).addScaledVector(v, h * sin)
}
const _v = new Vector3()

const _w = new Vector3()
const _e = new Vector3()

/** Turn of the forearm about the vertical for a wrist position (radians, + towards higher keys), as `HandPose.yaw`. */
export function forearmYaw(side: Side, spec: HandSpec, x: number, y: number, z: number): number {
  const w = _w.set(x, y, z)
  const e = elbowFor(side, spec, w, _e)
  return Math.atan2(w.x - e.x, e.z - w.z)
}

/** Where a hand is: its wrist joint in keyboard millimetres and its orientation (radians). */
export interface HandPose {
  x: number
  y: number
  z: number
  /** Turn about the vertical: positive turns the fingers towards higher keys. */
  yaw: number
  /** Positive tips the fingers down. */
  pitch: number
  /** Positive lifts the thumb side. */
  roll: number
}

const X = new Vector3(1, 0, 0)
const Y = new Vector3(0, 1, 0)
const Z = new Vector3(0, 0, 1)
const _m = new Matrix4()
const _q = new Quaternion()

/** The hand's orientation for a pose, in keyboard space (the model's rest orientation is the identity). */
export function handQuaternion(side: Side, pose: HandPose, out = new Quaternion()): Quaternion {
  const thumbSign = side === 'left' ? 1 : -1
  out.setFromAxisAngle(Y, -pose.yaw)
  out.multiply(_q.setFromAxisAngle(X, -pose.pitch))
  return out.multiply(_q.setFromAxisAngle(Z, pose.roll * thumbSign))
}

export interface ArmInfo {
  elbow: Vector3
  /** Wrist flexion (+) / extension (−) and deviation (+ ulnar), anatomical (ISB), and forearm rotation (+ pronation), degrees. */
  flex: number
  deviation: number
  twist: number
  /** A joint was held at its limit, or left its playing range. */
  clamped: boolean
}

interface RestFrames {
  /** Forearm direction, elbow to wrist, in the model at rest. */
  axis: Vector3
  /**
   * The wrist's anatomical flexion and deviation (degrees) with the wrist bone at rest: the joint-centre angles
   * of the ISB (Wu et al. 2005), the forearm's long axis (elbow to wrist) against the third metacarpal's (wrist
   * to MCP3), about the wrist's flexion axis and the palm's normal. The bone's own angles add to these.
   */
  restFlex: number
  restDev: number
  /** Rest orientations in the model of the bones the arm turns. */
  twist1: Quaternion
  twist2: Quaternion
  wrist: Quaternion
}
const restFrames = new WeakMap<HandRig, RestFrames>()

function framesOf(rig: HandRig): RestFrames {
  let r = restFrames.get(rig)
  if (r) return r
  const save = rig.root.matrix.clone()
  const quats = new Map<string, Quaternion>()
  for (const [name, b] of rig.bones) quats.set(name, b.quaternion.clone())
  for (const [name, q] of rig.rest) rig.bones.get(name)!.quaternion.copy(q)
  rig.root.matrix.identity()
  rig.root.updateMatrixWorld(true)
  const inv = new Quaternion()
  const world = (name: string) => rig.bones.get(name)!.getWorldQuaternion(new Quaternion()).premultiply(inv)
  const head = rig.bones.get('forearm')!.getWorldPosition(new Vector3())
  const wristAt = rig.bones.get('wrist')!.getWorldPosition(new Vector3())
  const axis = wristAt.clone().sub(head).normalize()
  // In the wrist bone's rest frame: the hand's axis to MCP3 against the forearm's, as the bone measures them.
  const toWrist = world('wrist').invert()
  const hand = rig.bones.get('midd_prox')!.getWorldPosition(new Vector3()).sub(wristAt).normalize().applyQuaternion(toWrist)
  const fore = axis.clone().applyQuaternion(toWrist)
  const dsign = rig.side === 'right' ? 1 : -1
  const restFlex = (Math.atan2(hand.z, hand.y) - Math.atan2(fore.z, fore.y)) / deg
  const restDev = ((Math.asin(clamp(-hand.x, -1, 1)) - Math.asin(clamp(-fore.x, -1, 1))) / deg) * dsign
  r = { axis, restFlex, restDev, twist1: world('forearm_twist'), twist2: world('wrist_twist'), wrist: world('wrist') }
  for (const [name, q] of quats) rig.bones.get(name)!.quaternion.copy(q)
  rig.root.matrix.copy(save)
  rig.root.updateMatrixWorld(true)
  restFrames.set(rig, r)
  return r
}

/** Rotation q expressed in the frame of a bone whose rest orientation in the model is b: b⁻¹ q b. */
function inBone(q: Quaternion, b: Quaternion, out: Quaternion): Quaternion {
  return out.copy(b).invert().multiply(q).multiply(b)
}

/** The twist of q about unit axis a, so that q = swing · twist. */
function twistAbout(q: Quaternion, a: Vector3, out: Quaternion): Quaternion {
  const p = q.x * a.x + q.y * a.y + q.z * a.z
  out.set(a.x * p, a.y * p, a.z * p, q.w)
  const n = Math.hypot(out.x, out.y, out.z, out.w)
  return n < 1e-9 ? out.identity() : out.set(out.x / n, out.y / n, out.z / n, out.w / n)
}

const _hand = new Quaternion()
const _root = new Quaternion()
const _rel = new Quaternion()
const _tw = new Quaternion()
const _sw = new Quaternion()
const _half = new Quaternion()
const _far = new Quaternion()
const _loc = new Quaternion()
const _d = new Vector3()
const _dir = new Vector3()
const _scale = new Vector3()

/**
 * Places a hand and its forearm. The rig's root goes to the wrist joint, turned so the forearm points from the
 * elbow; the forearm takes the forearm rotation in its twist bones, 0.6 at forearm_twist (60 % of the way to the
 * wrist) and the rest at wrist_twist, so the skin turns in proportion to its distance from the elbow as MHR's
 * does, and the wrist bone the flexion and deviation that turn the hand the rest of the way,
 * each clamped to its range. `scale` is model units to millimetres.
 */
const lastInfo = new WeakMap<HandRig, ArmInfo>()

/** What the arm did the last time a rig was placed (for the lab page and the tests). */
export function lastArm(rig: HandRig): ArmInfo {
  return lastInfo.get(rig) ?? { elbow: new Vector3(), flex: 0, deviation: 0, twist: 0, clamped: false }
}

export function placeArm(rig: HandRig, pose: HandPose, scale: number, info: ArmInfo = infoFor(rig)): void {
  const side = rig.side
  const f = framesOf(rig)
  const wrist = _w.set(pose.x, pose.y, pose.z)
  const elbow = elbowFor(side, rig.spec, wrist, info.elbow)
  const hand = handQuaternion(side, pose, _hand)
  // Swing the model so its forearm lies along the arm, from the elbow to the wrist.
  _dir.subVectors(wrist, elbow).normalize()
  const root = _root.setFromUnitVectors(_d.copy(f.axis).applyQuaternion(_q.identity()), _dir)
  // The hand relative to the swung model: forearm rotation about the forearm axis, then wrist swing.
  const rel = _rel.copy(root).invert().multiply(hand)
  const tw = twistAbout(rel, f.axis, _tw)
  let angle = 2 * Math.atan2(tw.x * f.axis.x + tw.y * f.axis.y + tw.z * f.axis.z, tw.w)
  angle = Math.atan2(Math.sin(angle), Math.cos(angle))
  // Pronation turns the thumb side down: about the distal forearm axis, clockwise seen from behind on the
  // right hand and the other way on the left.
  const pronSign = side === 'right' ? -1 : 1
  const pron = clamp((angle * pronSign) / deg, FOREARM_TWIST.hard[0], FOREARM_TWIST.hard[1])
  const used = pron * deg * pronSign
  const near = _half.setFromAxisAngle(f.axis, used * 0.6)
  const far = _far.setFromAxisAngle(f.axis, used * 0.4)
  // Wrist swing in the model: what is left once the forearm has turned by `used`.
  const swing = _sw.setFromAxisAngle(f.axis, -used).multiply(rel)
  _m.compose(wrist, root, _scale.set(scale, scale, scale))
  rig.root.matrixAutoUpdate = false
  rig.root.matrix.copy(_m)
  const ft = rig.bones.get('forearm_twist')!
  const wt = rig.bones.get('wrist_twist')!
  const wb = rig.bones.get('wrist')!
  rig.bones.get('forearm')!.quaternion.copy(rig.rest.get('forearm')!)
  ft.quaternion.copy(rig.rest.get('forearm_twist')!).multiply(inBone(near, f.twist1, _loc))
  wt.quaternion.copy(rig.rest.get('wrist_twist')!).multiply(inBone(far, f.twist2, _loc))
  // Wrist bone: flexion about its X, deviation about its Z (the palm's normal), clamped in anatomical terms
  // (the bone's angle plus the model's own at rest); no twist of its own.
  const local = inBone(swing, f.wrist, _loc)
  const y = _d.set(0, 1, 0).applyQuaternion(local)
  const dsign = side === 'right' ? 1 : -1
  let flex = Math.atan2(y.z, y.y) / deg + f.restFlex
  let dev = (Math.asin(clamp(-y.x, -1, 1)) / deg) * dsign + f.restDev
  const play = WRIST_LIMITS.playing
  const cf = clamp(flex, WRIST_LIMITS.flex.hard[0], WRIST_LIMITS.flex.hard[1])
  const cd = clamp(dev, WRIST_LIMITS.deviation.hard[0], WRIST_LIMITS.deviation.hard[1])
  const clamped = cf !== flex || cd !== dev || cf < play.flex[0] || cf > play.flex[1] || cd < play.deviation[0] || cd > play.deviation[1]
  if (cf === flex && cd === dev) {
    // Within range the hand takes exactly the turn asked of it (the few degrees about the hand's own axis that
    // flexion and deviation together leave are kept, rather than rolling the hand off its plan).
    wb.quaternion.copy(rig.rest.get('wrist')!).multiply(local)
  } else {
    flex = cf
    dev = cd
    wb.quaternion
      .copy(rig.rest.get('wrist')!)
      .multiply(_q.setFromAxisAngle(Z, (dev - f.restDev) * deg * dsign))
      .multiply(_loc.setFromAxisAngle(X, (flex - f.restFlex) * deg))
  }
  rig.root.updateMatrixWorld(true)
  info.flex = flex
  info.deviation = dev
  info.twist = pron
  info.clamped = clamped
}

function infoFor(rig: HandRig): ArmInfo {
  let i = lastInfo.get(rig)
  if (!i) lastInfo.set(rig, (i = { elbow: new Vector3(), flex: 0, deviation: 0, twist: 0, clamped: false }))
  return i
}
