import { Quaternion, Vector3 } from 'three'
import { CHAINS, contactPoint, maxReach, minReach, resetPose, solveFinger } from './ik'
import { KEYS } from './keyboard'
import { FINGER_BONES, WRIST_BONE, type Finger, type HandRig } from './rig'
import { placeHand, type WristPose } from './scene'

/**
 * How one hand model sits on the keys in its playing posture, measured from the rig once it has loaded.
 * The motion planner works from these numbers alone, so it stays a pure function of the score and the
 * profile, and a different hand model or size only changes the profile.
 *
 * All values are for the right hand in keyboard millimetres; the left hand is the mirror image (x negated).
 */
export interface HandProfile {
  /** Model units → mm. */
  scale: number
  /** Wrist joint height above the white key tops with the long fingers resting on the keys. */
  wristHeight: number
  /** Fingertip contact offsets from the wrist joint in the key plane (x along the keys, z towards the player). */
  reference: Record<Finger, { x: number; z: number }>
  /** How far back from the front edge each finger meets a white key when the hand sits in its posture. */
  whiteDepth: Record<Finger, number>
  /** Each finger's root joint (MCP; CMC for the thumb) from the wrist joint, in the posture. */
  root: Record<Finger, { x: number; y: number; z: number }>
  /** Longest reach from the root joint to the fingertip contact, mm, and the shortest (finger curled up). */
  reach: Record<Finger, number>
  fold: Record<Finger, number>
  /** How far each finger can turn sideways at its root, towards the thumb and towards the little finger, radians. */
  spread: Record<Finger, [number, number]>
  /** Half the width of each fingertip, mm: how far beside a key a finger must keep to pass it. */
  tipHalf: Record<Finger, number>
  pitch: number
}

const deg = Math.PI / 180
const zAxis = new Vector3(0, 0, 1)

/** The playing posture: a relaxed curve (MCP, PIP; DIP follows at 0.7 of the PIP). */
const POSTURE = { mcp: 28 * deg, pip: 48 * deg }
/** Where the middle finger meets a white key, mm back from the front edge. */
const MIDDLE_DEPTH = 48

/** A fixed profile for tests and for planning before the model has loaded (close to the bundled model). */
export const DEFAULT_PROFILE: HandProfile = {
  scale: 7.93,
  wristHeight: 54,
  pitch: 4 * deg,
  reference: {
    1: { x: -63, z: -83 },
    2: { x: -52, z: -126 },
    3: { x: -26, z: -128 },
    4: { x: -4, z: -120 },
    5: { x: 25, z: -103 },
  },
  whiteDepth: { 1: 10, 2: 46, 3: 48, 4: 40, 5: 23 },
  root: {
    1: { x: -13, y: 0, z: -28 },
    2: { x: -45, y: -12, z: -89 },
    3: { x: -27, y: -14, z: -90 },
    4: { x: -8, y: -12, z: -88 },
    5: { x: 7, y: -12, z: -85 },
  },
  reach: { 1: 105, 2: 84, 3: 91, 4: 81, 5: 59 },
  fold: { 1: 64, 2: 27, 3: 31, 4: 25, 5: 19 },
  spread: { 1: [55 * deg, 55 * deg], 2: [20 * deg, 15 * deg], 3: [12 * deg, 12 * deg], 4: [15 * deg, 15 * deg], 5: [10 * deg, 30 * deg] },
  tipHalf: { 1: 6.4, 2: 5.9, 3: 6.1, 4: 6.2, 5: 4.3 },
}

/** Model units → mm for a hand of the given length (wrist joint to middle fingertip). */
export function handScale(rig: HandRig, handLength: number): number {
  resetPose(rig)
  rig.root.updateMatrixWorld(true)
  const inv = rig.root.matrixWorld.clone().invert()
  const wrist = rig.bones.get(WRIST_BONE)!.getWorldPosition(new Vector3()).applyMatrix4(inv)
  const tip = rig.bones.get(FINGER_BONES[3][3])!.localToWorld(new Vector3(0, rig.tipLength[3], 0)).applyMatrix4(inv)
  return handLength / tip.distanceTo(wrist)
}

/** Measures a rig (use the right hand) at a given scale. Leaves the rig at rest. */
export function measureProfile(rig: HandRig, scale: number, pitch = 4 * deg): HandProfile {
  const pose: WristPose = { x: 0, y: 100, z: 0, yaw: 0, pitch, roll: 0 }
  const curl = () => {
    resetPose(rig)
    placeHand(rig, pose, scale)
    for (const f of [2, 3, 4, 5] as Finger[]) {
      const [, prox, midd, dist] = FINGER_BONES[f]
      rig.bones.get(prox)!.quaternion.copy(rig.rest.get(prox)!).multiply(new Quaternion().setFromAxisAngle(zAxis, POSTURE.mcp))
      rig.bones.get(midd)!.quaternion.copy(rig.rest.get(midd)!).multiply(new Quaternion().setFromAxisAngle(zAxis, POSTURE.pip))
      rig.bones.get(dist)!.quaternion.copy(rig.rest.get(dist)!).multiply(new Quaternion().setFromAxisAngle(zAxis, POSTURE.pip * 0.7))
    }
    rig.root.updateMatrixWorld(true)
  }
  const tip = (f: Finger) => contactPoint(rig, f, new Vector3())
  // Lower the wrist until the long fingers rest on the keys in the posture.
  curl()
  pose.y -= ([2, 3, 4] as Finger[]).reduce((a, f) => a + tip(f).y, 0) / 3
  // Every finger must reach the bottom of the key travel from there: if one falls short (the little
  // finger is short), lower the hand by the shortfall.
  const bottom = -KEYS.dip - 2
  for (let pass = 0; pass < 4; pass++) {
    curl()
    let short = 0
    for (const f of [2, 3, 4, 5] as Finger[]) {
      const p = tip(f)
      short = Math.max(short, solveFinger(rig, f, new Vector3(p.x, bottom, p.z)))
    }
    if (short < 0.3) break
    pose.y -= short
  }
  curl()
  const pads = {} as Record<Finger, Vector3>
  for (const f of [2, 3, 4, 5] as Finger[]) {
    const p = tip(f)
    solveFinger(rig, f, new Vector3(p.x, 0, p.z))
    pads[f] = tip(f)
  }
  // The thumb: about a white key below the index finger, nearer the player, on the key tops; drawn in
  // towards the hand as far as it must be to reach the bottom of the key travel too.
  const want = new Vector3(pads[2].x - KEYS.whitePitch * 0.95, 0, pads[2].z + 30)
  const cmc = rig.bones.get(FINGER_BONES[1][0])!.getWorldPosition(new Vector3())
  const toward = (k: number) => new Vector3(want.x + (cmc.x - want.x) * k, 0, want.z + (cmc.z - want.z) * k)
  let lo = 0
  let hi = 1
  if (solveFinger(rig, 1, toward(0).setY(bottom)) > 0.3) {
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2
      if (solveFinger(rig, 1, toward(mid).setY(bottom)) > 0.3) lo = mid
      else hi = mid
    }
  } else hi = 0
  solveFinger(rig, 1, toward(hi))
  pads[1] = tip(1)
  const reference = {} as HandProfile['reference']
  for (const f of [1, 2, 3, 4, 5] as Finger[]) reference[f] = { x: Math.round(pads[f].x - pose.x), z: Math.round(pads[f].z - pose.z) }
  const whiteDepth = {} as HandProfile['whiteDepth']
  for (const f of [1, 2, 3, 4, 5] as Finger[]) {
    whiteDepth[f] = Math.round(Math.min(KEYS.whiteLength - 10, Math.max(10, MIDDLE_DEPTH - (reference[f].z - reference[3].z))))
  }
  const root = {} as HandProfile['root']
  const reach = {} as HandProfile['reach']
  const fold = {} as HandProfile['fold']
  const spread = {} as HandProfile['spread']
  for (const f of [1, 2, 3, 4, 5] as Finger[]) {
    const p = rig.bones.get(CHAINS[f].root)!.getWorldPosition(new Vector3())
    root[f] = { x: Math.round(p.x - pose.x), y: Math.round(p.y - pose.y), z: Math.round(p.z - pose.z) }
    reach[f] = Math.round(maxReach(rig, f) * scale)
    fold[f] = Math.round(minReach(rig, f) * scale)
    spread[f] = [-CHAINS[f].spread[0], CHAINS[f].spread[1]]
  }
  const tipHalf = {} as HandProfile['tipHalf']
  for (const f of [1, 2, 3, 4, 5] as Finger[]) {
    const pts = rig.tipSkin[f]
    let lo = Infinity
    let hi = -Infinity
    for (let i = 2; i < pts.length; i += 3) {
      lo = Math.min(lo, pts[i])
      hi = Math.max(hi, pts[i])
    }
    tipHalf[f] = Math.round(((hi - lo) / 2) * scale * 10) / 10
  }
  resetPose(rig)
  return { scale, wristHeight: Math.round(pose.y), reference, whiteDepth, root, reach, fold, spread, tipHalf, pitch }
}
