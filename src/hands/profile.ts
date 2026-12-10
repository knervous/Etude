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
const xAxis = new Vector3(1, 0, 0)

/**
 * Extra flex added on top of the gently curved bind pose (~15° MCP, ~23° PIP, ~15° DIP) to reach a
 * natural piano playing posture (~25° MCP, ~40° PIP, ~27° DIP), keeping the wrist level and knuckles
 * comfortably behind the fingertips so middle phalanges clear the black-key fronts.
 */
const POSTURE = { mcp: 10 * deg, pip: 17 * deg }
/** Where the middle finger meets a white key, mm back from the front edge. */
const MIDDLE_DEPTH = 48

/** A fixed profile for tests and for planning before the model has loaded (matches the bundled model). */
export const DEFAULT_PROFILE: HandProfile = {
  scale: 1007.02,
  wristHeight: 56,
  pitch: 4 * deg,
  reference: {
    1: { x: -42, z: -83 },
    2: { x: -21, z: -122 },
    3: { x: 3, z: -133 },
    4: { x: 21, z: -121 },
    5: { x: 33, z: -102 },
  },
  whiteDepth: { 1: 10, 2: 37, 3: 48, 4: 36, 5: 17 },
  root: {
    1: { x: -17, y: -9, z: -16 },
    2: { x: -22, y: -6, z: -92 },
    3: { x: 0, y: -6, z: -91 },
    4: { x: 17, y: -4, z: -85 },
    5: { x: 34, y: -5, z: -76 },
  },
  reach: { 1: 94, 2: 82, 3: 93, 4: 88, 5: 68 },
  fold: { 1: 62, 2: 32, 3: 36, 4: 35, 5: 27 },
  spread: {
    1: [56 * deg, 55 * deg],
    2: [26 * deg, 16 * deg],
    3: [15 * deg, 15 * deg],
    4: [16 * deg, 16 * deg],
    5: [12 * deg, 36 * deg],
  },
  tipHalf: { 1: 6.6, 2: 6.1, 3: 6.1, 4: 6, 5: 5 },
}

/** Model units → mm for a hand of the given straight length (wrist joint to middle fingertip). */
export function handScale(rig: HandRig, handLength: number): number {
  resetPose(rig)
  rig.root.updateMatrixWorld(true)
  const inv = rig.root.matrixWorld.clone().invert()
  const posOf = (name: string) => rig.bones.get(name)!.getWorldPosition(new Vector3()).applyMatrix4(inv)
  const wrist = posOf(WRIST_BONE)
  const [, prox, midd, dist] = FINGER_BONES[3]
  const pMcp = posOf(prox)
  const pPip = posOf(midd)
  const pDip = posOf(dist)
  const straight = wrist.distanceTo(pMcp) + pMcp.distanceTo(pPip) + pPip.distanceTo(pDip) + rig.tipLength[3]
  return handLength / straight
}

/** Measures a rig (use the right hand) at a given scale. Leaves the rig at rest. */
export function measureProfile(rig: HandRig, scale: number, pitch = 4 * deg): HandProfile {
  const pose: WristPose = { x: 0, y: 100, z: 0, yaw: 0, pitch, roll: 0 }
  const curl = () => {
    resetPose(rig)
    placeHand(rig, pose, scale)
    for (const f of [2, 3, 4, 5] as Finger[]) {
      const [, prox, midd, dist] = FINGER_BONES[f]
      rig.bones.get(prox)!.quaternion.copy(rig.rest.get(prox)!).multiply(new Quaternion().setFromAxisAngle(xAxis, POSTURE.mcp))
      rig.bones.get(midd)!.quaternion.copy(rig.rest.get(midd)!).multiply(new Quaternion().setFromAxisAngle(xAxis, POSTURE.pip))
      rig.bones.get(dist)!.quaternion.copy(rig.rest.get(dist)!).multiply(new Quaternion().setFromAxisAngle(xAxis, POSTURE.pip * 0.7))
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
  // towards the hand only as far as needed to reach the bottom of the key travel too.
  const want = new Vector3(pads[2].x - KEYS.whitePitch * 0.95, 0, pads[2].z + 36)
  const cmc = rig.bones.get(FINGER_BONES[1][0])!.getWorldPosition(new Vector3())
  const toward = (k: number) => new Vector3(want.x + (cmc.x - want.x) * k, 0, want.z + (cmc.z - want.z) * k)
  let bestK = 0
  let bestErr = solveFinger(rig, 1, toward(0).setY(bottom))
  if (bestErr > 0.5) {
    for (let i = 1; i <= 20; i++) {
      const k = (i / 20) * 0.45
      const err = solveFinger(rig, 1, toward(k).setY(bottom))
      if (err < bestErr) {
        bestErr = err
        bestK = k
      }
      if (err <= 0.5) break
    }
  }
  solveFinger(rig, 1, toward(bestK))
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
    // In our bone frame, local X runs across the width of the fingertip.
    for (let i = 0; i < pts.length; i += 3) {
      lo = Math.min(lo, pts[i])
      hi = Math.max(hi, pts[i])
    }
    tipHalf[f] = Math.round(((hi - lo) / 2) * scale * 10) / 10
  }
  resetPose(rig)
  return { scale, wristHeight: Math.round(pose.y), reference, whiteDepth, root, reach, fold, spread, tipHalf, pitch }
}
