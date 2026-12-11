import { Matrix4, Quaternion, Vector3, type Bone } from 'three'
import { shoulderOf } from './arm'
import { CHAINS, chainOf, contactPoint, maxReach, minReach, resetPose, setFinger, solveFinger } from './ik'
import type { ChainModel, ChainModels } from './reach'
import { KEYS } from './keyboard'
import { KEY_POSTURE } from './limits'
import type { Finger, HandRig } from './rig'
import type { HandSpec } from './spec'
import { placeHand, type WristPose } from './scene'

/**
 * How one hand sits on the keys in its playing posture, measured from the rig once it has loaded (and again
 * when its size changes). The motion planner works from these numbers alone, so it stays a pure function of
 * the score and the profile.
 *
 * The posture is a moderately curved hand played from the knuckles (limits.ts, KEY_POSTURE): the wrist about
 * 10° extended with the forearm level (Goebl & Palmer 2013), so the knuckles stand a little higher than the
 * wrist, and the long fingers meet the white keys well in front of the black keys, the middle finger deepest
 * (Taubman, via Sabo 2020). All values are for the right hand in keyboard millimetres; the left hand is the
 * mirror image (x negated).
 */
export interface HandProfile {
  /** The hand's size (the arm's proportions follow it). */
  spec: HandSpec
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
  /**
   * How far the thumb's contact (the lowest point of its pad, on one side of it) lies from the middle of the
   * part of the thumb on the key, along x, mm: the planner aims that far off the key's middle so the thumb
   * sits on its own key and not over the next.
   */
  thumbShift: number
  pitch: number
  /** Each finger's chain, for the planner's reach (reach.ts). */
  chains: ChainModels
}

const deg = Math.PI / 180
/**
 * Hand pitch in the posture: the wrist-to-MCP3 line tipped up 10°. With the forearm level (arm.ts) that is
 * 10° of wrist extension in the ISB's joint-centre terms (measured on the model: the line is level at pitch 0),
 * the mean Goebl & Palmer (2013) measured in 12 pianists (10.8°).
 */
const POSTURE_PITCH = -10 * deg
/** Where the middle finger meets a white key, mm back from the front edge (white-key passages: 30–50 mm). */
const MIDDLE_DEPTH = 42

/** A fixed profile for tests and for planning before the model has loaded (the medium hand, as measured). */
export { DEFAULT_PROFILE } from './profileDefault'

/** Model units → mm: the model is built in metres. */
export function handScale(_rig?: HandRig): number {
  return 1000
}

/** Measures a rig (use the right hand) in its playing posture. Leaves the rig at rest. */
export function measureProfile(rig: HandRig, scale = 1000, pitch = POSTURE_PITCH): HandProfile {
  const s = shoulderOf(rig.side, rig.spec)
  const pose: WristPose = { x: s.x, y: 120, z: 60, yaw: 0, pitch, roll: 0 }
  const curl = () => {
    resetPose(rig)
    placeHand(rig, pose, scale)
    for (const f of [2, 3, 4, 5] as const) {
      const p = KEY_POSTURE[f]
      setFinger(rig, f, { flex: p.mcp, spread: 0, pip: p.pip, dip: p.dip })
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
  const want = new Vector3(pads[2].x - KEYS.whitePitch * 1.0, 0, pads[2].z + 38)
  const cmc = rig.bones.get(CHAINS[1].root)!.getWorldPosition(new Vector3())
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
  // The thumb's footprint: its tip skin within 6 mm of the lowest point, centred.
  const last = rig.bones.get(CHAINS[1].hinge[CHAINS[1].hinge.length - 1][0])!
  const pts = rig.tipSkin[1]
  let sum = 0
  let count = 0
  const q = new Vector3()
  for (let i = 0; i < pts.length; i += 3) {
    q.set(pts[i], pts[i + 1], pts[i + 2]).applyMatrix4(last.matrixWorld)
    if (q.y - pads[1].y < 6) {
      sum += q.x
      count++
    }
  }
  const thumbShift = count ? Math.round((pads[1].x - sum / count) * 10) / 10 : 0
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
    // How far the tip swings sideways in the palm's plane: a finger's spread; the thumb's swing across the palm
    // (its spread is palmar abduction, out of the palm's plane).
    const lateral = f === 1 ? CHAINS[f].flex : CHAINS[f].spread
    spread[f] = [-lateral[0], lateral[1]]
  }
  const tipHalf = {} as HandProfile['tipHalf']
  for (const f of [1, 2, 3, 4, 5] as Finger[]) {
    const pts = rig.tipSkin[f]
    let lo = Infinity
    let hi = -Infinity
    // In the bone frame, local X runs across the width of the fingertip.
    for (let i = 0; i < pts.length; i += 3) {
      lo = Math.min(lo, pts[i])
      hi = Math.max(hi, pts[i])
    }
    tipHalf[f] = Math.round(((hi - lo) / 2) * scale * 10) / 10
  }
  // The chains, each finger in its posture (the thumb where it was measured above).
  curl()
  solveFinger(rig, 1, toward(bestK))
  const chains = {} as ChainModels
  for (const f of [1, 2, 3, 4, 5] as Finger[]) chains[f] = measureChain(rig, f, pose, scale)
  resetPose(rig)
  return { spec: rig.spec, scale, wristHeight: Math.round(pose.y), reference, whiteDepth, root, reach, fold, spread, tipHalf, thumbShift, pitch, chains }
}

/** A finger's chain in the hand's frame with the hand placed at `pose` (yaw 0), mm. */
function measureChain(rig: HandRig, f: Finger, pose: WristPose, scale: number): ChainModel {
  const spec = CHAINS[f]
  const root = rig.bones.get(spec.root)!
  const parent = root.parent as Bone
  parent.updateWorldMatrix(true, false)
  const m = new Matrix4().multiplyMatrices(parent.matrixWorld, new Matrix4().compose(root.position, rig.rest.get(spec.root)!, new Vector3(1, 1, 1)))
  const at = new Vector3()
  const q = new Quaternion()
  m.decompose(at, q, new Vector3())
  const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map((a) => a.applyQuaternion(q))
  const d = chainOf(rig, f)
  const r4 = (x: number) => Math.round(x * 1e4) / 1e4
  const r2 = (x: number) => Math.round(x * 100) / 100
  // The tip's skin, thinned to about 60 points (its lowest point moves by well under a millimetre).
  const step = Math.max(1, Math.ceil(d.skin.length / 3 / 60))
  const skin: number[] = []
  for (let i = 0; i < d.skin.length; i += 3 * step) skin.push(r2(d.skin[i] * scale), r2(d.skin[i + 1] * scale), r2(d.skin[i + 2] * scale))
  return {
    root: [r2(at.x - pose.x), r2(at.y - pose.y), r2(at.z - pose.z)],
    basis: axes.flatMap((a) => [r4(a.x), r4(a.y), r4(a.z)]),
    hinges: d.hinges.map((h) => ({ pos: [r2(h.pos.x * scale), r2(h.pos.y * scale), r2(h.pos.z * scale)], rest: [r4(h.rest.x), r4(h.rest.y), r4(h.rest.z), r4(h.rest.w)], share: h.share })),
    skin,
    soft: r2(d.soft * scale),
    pad: [r4(d.pad[0]), r4(d.pad[1])],
    curl: [r4(d.curl[0]), r4(d.curl[1])],
    flex: [r4(d.flex[0]), r4(d.flex[1])],
    spread: [r4(d.spread[0]), r4(d.spread[1])],
    spreadSign: d.spreadSign,
    rollSign: d.rollSign,
    thumb: d.thumb,
  }
}
