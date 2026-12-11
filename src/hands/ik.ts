import { Matrix4, Quaternion, Vector3, type Bone } from 'three'
import { placeArm } from './arm'
import { rootTurn, solveChain, support, thumbRoll, type ChainData } from './chain'
import { bodyClearance, type KeyState } from './clearance'
import { DIP_PER_PIP, FINGER_LIMITS, THUMB_LIMITS } from './limits'
import { CUP_BONE, FINGER_BONES, distalBone, type Finger, type HandRig } from './rig'
import type { WristPose } from './scene'

/**
 * Finger and whole-hand IK on the piano-hand rig (`tools/build-hands-mhr.py`).
 *
 * Bone frames (both hands): local +Y along the bone, local +Z palmar, local +X = Y × Z, so a positive turn
 * about +X flexes. The rest pose is anatomical zero (straight fingers in the plane of the palm), so joint angles
 * here are the anatomical ones and the limits in `limits.ts` apply directly.
 *
 * A finger's MCP turns as flexion about its X axis followed by spread about the metacarpal's palmar axis
 * (abduction about an axis fixed in the metacarpal, so spread becomes axial turn as the finger flexes, as it
 * does in a real hand); its PIP flexes, and its DIP follows the PIP at a playing ratio (a straighter end
 * joint, the finger working from the knuckle). The thumb's CMC is the same universal joint about its own
 * axes (across the palm about the MCP's flexion axis; palmar abduction about the pad's axis), close to the
 * in-plane axes of Crisco et al. (2015), with the axial roll of opposition coupled in by their screw-axis
 * model, then MCP and IP flexion.
 *
 * `solveHand` adds a small, deterministic wrist and palm-cup refinement for when a finger falls short.
 */

export interface ChainSpec {
  /** Bone whose rotation swings the finger (its rest frame is the solve frame). */
  root: string
  /** The flexing joints, proximal first, each with its share of the curl. */
  hinge: Array<[string, number]>
  /** Curl range (radians) of the first hinge (PIP; the thumb's MCP). */
  curl: [number, number]
  /** Root flexion range (MCP; the thumb's CMC across the palm), radians. */
  flex: [number, number]
  /** Root spread range at zero flexion, radians, + towards the little finger (for the thumb, adduction). */
  spread: [number, number]
  /** Nominal tip contact direction in the last bone's frame: [along +y, palmar +z]. */
  pad: [number, number]
}

const deg = Math.PI / 180
const FINGERS: Finger[] = [1, 2, 3, 4, 5]
const r2 = (r: [number, number]): [number, number] => [r[0] * deg, r[1] * deg]

function fingerChain(f: 2 | 3 | 4 | 5): ChainSpec {
  const [prox, midd, dist] = FINGER_BONES[f]
  const l = FINGER_LIMITS[f]
  return {
    root: prox,
    hinge: [[midd, 1], [dist, DIP_PER_PIP.playing]],
    curl: r2([Math.max(l.pip.hard[0], 0), l.pip.hard[1] - 15]),
    flex: r2(l.mcp.hard),
    spread: r2(l.spread.hard),
    pad: [0.85, 0.52],
  }
}

export const CHAINS: Record<Finger, ChainSpec> = {
  1: {
    root: 'thumb_cmc',
    hinge: [['thumb_mcp', 1], ['thumb_ip', 0.7]],
    // Playing, the thumb's MCP and IP barely bend back: the tip stays the lowest point of the thumb.
    curl: r2([-8, THUMB_LIMITS.mcp.hard[1] - 15]),
    flex: r2(THUMB_LIMITS.across.hard),
    // The thumb's spread is palmar abduction (+ away from the palm's plane).
    spread: r2(THUMB_LIMITS.palmar.hard),
    pad: [0.6, 0.8],
  },
  2: fingerChain(2),
  3: fingerChain(3),
  4: fingerChain(4),
  5: fingerChain(5),
}

const ONE = new Vector3(1, 1, 1)
const DOWN = new Vector3(0, -1, 0)
const xAxis = new Vector3(1, 0, 0)
const yAxis = new Vector3(0, 1, 0)
const zAxis = new Vector3(0, 0, 1)
/** Softness of the fingertip's lowest point, model units (0.4 mm). */
const SOFT = 0.0004

const _q = new Quaternion()
const _r = new Quaternion()
const _t = new Quaternion()
const _n = new Matrix4()
const _inv = new Matrix4()
const _fwd = new Matrix4()
const _v = new Vector3()
const _w = new Vector3()
const _d = new Vector3()

/**
 * The point of a fingertip that is lowest along `dir` (in the last bone's frame), smoothed: a weighted mean
 * of the tip's skin points pushed out to their log-sum-exp height, so it moves continuously as the finger
 * turns and never sits above the true lowest point.
 */
export function tipSupport(rig: HandRig, f: Finger, dir: Vector3, out: Vector3): Vector3 {
  return support({ skin: rig.tipSkin[f], soft: SOFT }, dir, out)
}

/** The contact before the pose is known: the tip's lowest point along the chain's nominal direction. */
function nominalContact(rig: HandRig, f: Finger, out: Vector3): Vector3 {
  const [y, z] = CHAINS[f].pad
  return tipSupport(rig, f, _d.set(0, y, z).normalize(), out)
}

/** Where a contact point (last bone's frame) sits in the root bone's rest frame for a given curl. */
function contactInRoot(rig: HandRig, spec: ChainSpec, curl: number, contact: Vector3, out: Vector3): Vector3 {
  out.copy(contact)
  for (let i = spec.hinge.length - 1; i >= 0; i--) {
    const [name, share] = spec.hinge[i]
    const bone = rig.bones.get(name)!
    out.applyQuaternion(_q.copy(rig.rest.get(name)!).multiply(_r.setFromAxisAngle(xAxis, curl * share)))
    out.add(bone.position)
  }
  return out
}


export interface SolveInfo {
  want: number
  reachMin: number
  reachMax: number
  curl: number
  flex: number
  spread: number
  clamped: boolean
}

/**
 * Signs that turn + spread into a turn about the bone's +Z, and + thumb roll (pronation) into a turn about +Y.
 * The left hand's frames mirror the right's and stay right-handed, so turns about Y and Z run the other way.
 */
function spreadSign(rig: HandRig, f: Finger): number {
  // The thumb's +Z turns it away from the fingers (its frame faces its pad, across the palm).
  const s = rig.side === 'right' ? 1 : -1
  return f === 1 ? -s : s
}
const rollSign = (rig: HandRig) => (rig.side === 'right' ? -1 : 1)

const chains = new WeakMap<HandRig, Partial<Record<Finger, ChainData>>>()

/** The finger's chain on the live rig, for the shared solve (chain.ts), in model units. */
export function chainOf(rig: HandRig, f: Finger): ChainData {
  let mine = chains.get(rig)
  if (!mine) chains.set(rig, (mine = {}))
  const known = mine[f]
  if (known?.skin === rig.tipSkin[f]) return known
  const spec = CHAINS[f]
  return (mine[f] = {
    hinges: spec.hinge.map(([name, share]) => ({ pos: rig.bones.get(name)!.position, rest: rig.rest.get(name)!, share })),
    skin: rig.tipSkin[f],
    soft: SOFT,
    pad: spec.pad,
    curl: spec.curl,
    flex: spec.flex,
    spread: spec.spread,
    spreadSign: spreadSign(rig, f),
    rollSign: rollSign(rig),
    thumb: f === 1,
  })
}

/**
 * Turns one finger so the lowest point of its tip lands on `target` (in world space), by the shared solve
 * (chain.ts). The hand root must be placed; `placed` says the arm has just been placed (placeArm updates every
 * world matrix), else the finger's parents are brought up to date first. Returns the distance left over, in world
 * units.
 */
export function solveFinger(rig: HandRig, f: Finger, target: Vector3, info?: SolveInfo, octave = 0, placed = false): number {
  const spec = CHAINS[f]
  const root = rig.bones.get(spec.root)!
  const parent = root.parent as Bone
  if (!placed) parent.updateWorldMatrix(true, false)
  // The target, and straight down, in the root joint's rest frame.
  _fwd.multiplyMatrices(parent.matrixWorld, _n.compose(root.position, rig.rest.get(spec.root)!, ONE))
  _inv.copy(_fwd).invert()
  const local = _v.copy(target).applyMatrix4(_inv)
  const down = _d.copy(DOWN).transformDirection(_inv)
  const chain = chainOf(rig, f)
  const pose = solveChain(chain, local, down, octave, _w)
  if (info) {
    Object.assign(info, {
      want: pose.want, reachMin: pose.reachMin, reachMax: pose.reachMax,
      curl: pose.curl / deg, flex: pose.flex / deg, spread: pose.spread / deg, clamped: pose.clamped,
    })
  }
  root.quaternion.copy(rig.rest.get(spec.root)!).multiply(rootTurn(chain, pose.flex, pose.spread, pose.twist, _t))
  for (const [name, share] of spec.hinge) {
    rig.bones.get(name)!.quaternion.copy(rig.rest.get(name)!).multiply(_q.setFromAxisAngle(xAxis, pose.curl * share))
  }
  root.updateWorldMatrix(false, true)
  // Where the solve landed the contact (the final pose's lowest point), in world space.
  return _w.applyMatrix4(_fwd).distanceTo(target)
}

/** Palm cupping at the little finger's CMC joint (radians, + cups), with the hypothenar turning in a little. */
function applyPalmArch(rig: HandRig, arch: number): void {
  const cup = rig.bones.get(CUP_BONE)
  if (!cup) return
  const sideSign = rig.side === 'right' ? 1 : -1
  cup.quaternion
    .copy(rig.rest.get(CUP_BONE)!)
    .multiply(_q.setFromAxisAngle(zAxis, -arch * 0.3 * sideSign))
    .multiply(_r.setFromAxisAngle(xAxis, arch))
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
  /** The keys, to keep every finger's body out of those it is not playing (clearance.ts). */
  keys?: KeyState
  /**
   * Where to begin the search (a nearby moment's result: bake.ts solves moments in order), with fine steps only;
   * the full search if the planned wrist does better.
   */
  start?: WristRefinement
  /** Search only about `start`, even where the planned wrist does better: a refinement that keeps to its solution. */
  near?: boolean
  /**
   * What is asked has changed since `start` was found (a finger has come onto its key or left it): search from the
   * planned wrist as well, and keep whichever lands better.
   */
  fresh?: boolean
}

const _targets: Record<Finger, Vector3> = {
  1: new Vector3(),
  2: new Vector3(),
  3: new Vector3(),
  4: new Vector3(),
  5: new Vector3(),
}

/** Re-solves finger contact after placing the wrist on an already fitted trajectory. */
export function solveAtWrist(
  rig: HandRig, pose: WristRefinement, scale: number, tips: Record<Finger, PointLike>,
  { info, octave }: Omit<HandFit, 'refined'> = {},
): Record<Finger, number> {
  applyPalmArch(rig, pose.arch)
  placeArm(rig, pose, scale)
  const solve = (f: Finger) => solveFinger(rig, f, _targets[f].set(tips[f].x, tips[f].y, tips[f].z), info?.[f], octave, true)
  return { 1: solve(1), 2: solve(2), 3: solve(3), 4: solve(4), 5: solve(5) }
}

/**
 * Only a finger on its key moves the wrist. A finger on its way to a key or leaving one aims where it can reach
 * (motion.ts, sampleHand), and an idle finger holds a posture of its own (pose.ts).
 */
const PHASE_WEIGHT: Record<string, number> = { key: 6, reach: 0, release: 0, idle: 0 }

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

/**
 * Whole-hand closed-loop IK: places the wrist at `wrist`, solves all five fingers, and whenever any weighted
 * finger falls short of its target (a wide chord, an octave, a tight spread), refines a small bounded wrist
 * adjustment (x, y, z, yaw, pitch, roll) and the palm's cup to close the residual, deterministically.
 *
 * Pure function of (wrist, tips, weights): no cross-frame state, seek-safe; returns per-finger misses (mm).
 */
export function solveHand(
  rig: HandRig,
  wrist: WristPose,
  scale: number,
  tips: Record<Finger, PointLike>,
  weights?: Partial<Record<Finger, number>>,
  { info, refined, octave = 0, keys, start, near = false, fresh = false }: HandFit = {},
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
  let inside = 0
  const evalPose = (p: WristPose, arch: number, recordInfo: boolean): number => {
    applyPalmArch(rig, arch)
    placeArm(rig, p, scale)
    let cost = 0
    inside = 0
    for (const f of FINGERS) {
      const m = solveFinger(rig, f, _targets[f], recordInfo ? info?.[f] : undefined, octave, true)
      misses[f] = m
      cost += w[f] * m * m
    }
    // A finger's body inside a key it is not playing counts as much as a fingertip off its key, mm for mm.
    if (keys) {
      for (const f of FINGERS) {
        const d = bodyClearance(rig, f, keys)
        inside = Math.max(inside, d)
        cost += d * d
      }
    }
    return cost
  }

  // Fast path: if every weighted finger already lands within 0.35 mm, and no finger is in a key it is not
  // playing, keep the exact planned wrist.
  const baseErr = evalPose(wrist, 0, true)
  let worstWeighted = inside
  for (const f of FINGERS) if (w[f] > 0.2) worstWeighted = Math.max(worstWeighted, misses[f])
  if (worstWeighted <= 0.35) {
    if (refined) Object.assign(refined, wrist, { arch: 0 })
    return misses
  }

  const reg = (p: WristPose, a: number) => {
    const dx = p.x - wrist.x
    const dy = p.y - wrist.y
    const dz = p.z - wrist.z
    const dyaw = (p.yaw - wrist.yaw) / deg
    const dpitch = (p.pitch - wrist.pitch) / deg
    const droll = (p.roll - wrist.roll) / deg
    const da = a / deg
    // A small quadratic tether keeps the wrist near the planned path unless needed to close a miss.
    const slideCost = 0.008 + 0.018 * octave
    const turnCost = 0.015 + 0.105 * octave
    return slideCost * (dx * dx + dz * dz + 1.5 * dy * dy) + turnCost * (dyaw * dyaw + dpitch * dpitch + 0.6 * droll * droll + 0.4 * da * da)
  }
  const allowed = (p: WristPose, a: number) =>
    Math.abs(p.x - wrist.x) <= 14 + 8 * octave &&
    p.y - wrist.y >= -14 &&
    Math.abs(p.z - wrist.z) <= 16 + 8 * octave &&
    Math.abs(p.yaw - wrist.yaw) <= (12 - 7 * octave) * deg &&
    Math.abs(p.pitch - wrist.pitch) <= (10 - 5 * octave) * deg &&
    Math.abs(p.roll - wrist.roll) <= (18 - 12 * octave) * deg &&
    a >= -6 * deg &&
    a <= (14 - 8 * octave) * deg

  const axes: Array<['x' | 'y' | 'z' | 'yaw' | 'pitch' | 'roll' | 'arch', number]> = [
    ['x', 1],
    ['z', 1],
    ['y', 1],
    ['yaw', 0.9 * deg],
    ['roll', 1.2 * deg],
    ['pitch', 0.8 * deg],
    ['arch', 1.0 * deg],
  ]
  /** Coordinate descent from `from` (cost `cost`): each step size in turn, up to three passes of single-axis moves. */
  const descend = (from: WristPose, fromArch: number, cost: number, steps: number[]) => {
    const cur: WristPose = { ...from }
    let arch = fromArch
    let best = cost
    for (const step of steps) {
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
    return { cur, arch, best }
  }

  const full = [4, 1.5, 0.5]
  const planned = baseErr + reg(wrist, 0)
  let found: ReturnType<typeof descend> | undefined
  if (start && allowed(start, start.arch)) {
    const c = evalPose(start, start.arch, false) + reg(start, start.arch)
    if (c < planned || near) {
      found = descend(start, start.arch, c, [1.5, 0.5])
      if (fresh) {
        const afresh = descend(wrist, 0, planned, full)
        if (afresh.best < found.best) found = afresh
      }
    }
  }
  const { cur, arch } = found ?? descend(wrist, 0, planned, full)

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
  return contactInRoot(rig, CHAINS[f], CHAINS[f].curl[0], nominalContact(rig, f, new Vector3()), new Vector3()).length()
}

/** Shortest reach from the finger's root joint to its contact (finger curled as far as it goes), in model units. */
export function minReach(rig: HandRig, f: Finger): number {
  return contactInRoot(rig, CHAINS[f], CHAINS[f].curl[1], nominalContact(rig, f, new Vector3()), new Vector3()).length()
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

/**
 * Sets a finger's joints directly (degrees): MCP flexion and spread (+ towards the little finger), PIP and DIP;
 * for the thumb, CMC flexion and abduction, MCP and IP. Used for postures and the lab's pose gallery.
 */
export function setFinger(rig: HandRig, f: Finger, a: { flex: number; spread?: number; pip: number; dip: number }): void {
  const spec = CHAINS[f]
  const s = spreadSign(rig, f)
  const twist = f === 1 ? thumbRoll(a.flex * deg, (a.spread ?? 0) * deg) * rollSign(rig) : 0
  const root = rig.bones.get(spec.root)!
  root.quaternion
    .copy(rig.rest.get(spec.root)!)
    .multiply(_q.setFromAxisAngle(zAxis, (a.spread ?? 0) * deg * s))
    .multiply(_r.setFromAxisAngle(xAxis, a.flex * deg))
  if (twist) root.quaternion.multiply(_t.setFromAxisAngle(yAxis, twist))
  const [[h1], [h2]] = spec.hinge
  rig.bones.get(h1)!.quaternion.copy(rig.rest.get(h1)!).multiply(_q.setFromAxisAngle(xAxis, a.pip * deg))
  rig.bones.get(h2)!.quaternion.copy(rig.rest.get(h2)!).multiply(_q.setFromAxisAngle(xAxis, a.dip * deg))
}
