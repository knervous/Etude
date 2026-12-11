import { Vector3 } from 'three'
import { anglesOf } from './audit'
import { BAKE_CHUNK, BAKE_STEP } from './bake'
import { CHAINS, contactPoint, phaseWeights, setFinger, solveAtWrist, solveHand, type SolveInfo, type WristRefinement } from './ik'
import { ENSLAVING, FINGER_LIMITS, HOVER_POSTURE } from './limits'
import { minJerk, sampleHand, type Contact, type HandFrame, type HandTrack } from './motion'
import type { Finger, HandRig } from './rig'
import type { WristPose } from './scene'
import type { KeyState } from './clearance'

interface Grip {
  on: number
  off: number
  start: number
  end: number
  octave: boolean
}

/** A stretch of score the wrist follows between fits: from one time and octave amount to another. */
interface Segment {
  from: number
  to: number
  /** Path index of its first fit; it has `steps + 1` of them (one when it has no length). */
  first: number
  steps: number
}

/** Where the wrist is fitted: every 25 ms of a grip's approach, hold, and release or move to the next grip. */
interface Landmark {
  time: number
  octave: number
  /** Continues the landmark before it (the same run of grips), so its fit starts from that one's. */
  linked: boolean
}

interface GripTrack {
  grips: Grip[]
  /** Each grip's stretches: its approach (when it starts a run), its hold, and what follows. */
  parts: Array<{ approach?: Segment; hold: Segment; after: Segment }>
  path: Landmark[]
  /** For each landmark: the first of its run, the first of its window, and the first of the next window. */
  run: Int32Array
  window: Int32Array
  next: Int32Array
  /** Each window's chain of fits (keyed by its window's first landmark), as far as it has been solved. */
  chains: Map<number, { start: number; fits: Fitted[] }>
  fits: Map<number, WristRefinement>
}

const AXES = ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'arch'] as const
const FINGERS: Finger[] = [1, 2, 3, 4, 5]
const support = new Vector3()
const fitsByTrack = new WeakMap<HandTrack, GripTrack>()
/** Score ms in a window of fits: one baked chunk (bake.ts), so a worker solves the fits of the chunks it bakes. */
const WINDOW = BAKE_STEP * BAKE_CHUNK
/** Fits a window's chain starts before its window, and over which the window before eases into it. */
const LEAD = 4

/** Separate wide grips from ordinary fingering. Their playing contacts give the wrist stable landmarks. */
function gripLandmarks(track: HandTrack): Grip[] {
  const onsets: Contact[][] = []
  for (const contact of track.contacts) {
    const last = onsets.at(-1)
    if (last?.[0].on === contact.on) last.push(contact)
    else onsets.push([contact])
  }
  return onsets.flatMap((contacts, i) => {
    const notes = contacts.map(c => c.pitch)
    if (Math.max(...notes) - Math.min(...notes) < 12) return []
    const on = contacts[0].on
    const prev = onsets[i - 1]?.[0].on ?? -Infinity
    const next = onsets[i + 1]?.[0].on ?? Infinity
    const off = Math.min(next, ...contacts.map(c => c.off))
    const octave = contacts[0].octave
    const lead = octave ? Math.min(...contacts.map(c => c.start)) : on - 190 * track.tempo
    return [{
      on,
      off,
      start: Math.max(lead, (prev + on) / 2),
      end: Math.min(off + 110 * track.tempo, (off + next) / 2),
      octave,
    }]
  })
}

/** The keys at score time t: which are down, and which each finger is playing (from setting off to letting go). */
function keyState(track: HandTrack, t: number, frame: HandFrame): KeyState {
  const own: KeyState['own'] = {}
  for (const f of FINGERS) {
    const c = track.byFinger[f].find((c) => c.start <= t && t <= c.up)
    if (c) own[f] = c.pitch
  }
  return { down: new Map(frame.down.map((d) => [d.pitch, d.depth])), own }
}

function interpolate(a: WristRefinement, b: WristRefinement, amount: number): WristRefinement {
  const out = { ...a }
  for (const axis of AXES) out[axis] += (b[axis] - a[axis]) * amount
  return out
}

function weightsFor(frame: HandFrame, octave: number): Record<Finger, number> {
  const weights = phaseWeights(frame.phase)
  if (octave) {
    // Let up on the wrist gradually as the keys rise or fall. Hovering fingers follow the hand.
    for (const f of FINGERS) {
      const weight = frame.phase[f] === 'idle' ? 0 : 0.15 + 1.4 * frame.engagement[f] + 14 * minJerk(frame.pressure[f])
      weights[f] += octave * (weight - weights[f])
    }
  }
  return weights
}

/** A wrist correction (an offset from the planned wrist, and the palm's cup) applied to a planned wrist. */
function shifted(wrist: WristPose, by: WristRefinement): WristRefinement {
  const out = { ...wrist, arch: by.arch }
  for (const axis of AXES) if (axis !== 'arch') out[axis] += by[axis]
  return out
}

/**
 * The landmarks of a track's grips, in order. A stretch that starts where the last one ended (a grip's hold after
 * its approach, the move on to the next grip) shares its first landmark, so the fits run on through a run of grips.
 */
function gripTrack(track: HandTrack): GripTrack {
  const grips = gripLandmarks(track)
  const path: Landmark[] = []
  const spacing = 25 * track.tempo
  const segment = (from: number, to: number, fromOctave: number, toOctave: number): Segment => {
    const steps = to > from ? Math.ceil((to - from) / spacing) : 0
    const step = steps ? (to - from) / steps : 0
    const at = (i: number) => ({
      time: i === steps ? (steps ? to : from) : from + step * i,
      octave: steps ? fromOctave + (toOctave - fromOctave) * minJerk(i / steps) : toOctave,
    })
    const last = path.at(-1)
    const start = at(0)
    const shared = last !== undefined && last.time === start.time && last.octave === start.octave
    const first = shared ? path.length - 1 : path.length
    for (let i = shared ? 1 : 0; i <= steps; i++) path.push({ ...at(i), linked: i > 0 || shared })
    return { from, to, first, steps }
  }
  const parts = grips.map((g, i) => {
    const prev = grips[i - 1]
    const next = grips[i + 1]
    const octave = Number(g.octave)
    const approach = prev && g.start <= prev.end ? undefined : segment(g.start, g.on, 0, octave)
    const hold = segment(g.on, g.off, octave, octave)
    const after = next && next.start <= g.end ? segment(g.off, next.on, octave, Number(next.octave)) : segment(g.off, g.end, octave, 0)
    return { approach, hold, after }
  })
  const n = path.length
  const run = new Int32Array(n)
  const window = new Int32Array(n)
  const next = new Int32Array(n)
  const windowOf = (i: number) => Math.floor(path[i].time / WINDOW)
  for (let i = 0; i < n; i++) {
    run[i] = path[i].linked && i > 0 ? run[i - 1] : i
    window[i] = i > 0 && windowOf(i - 1) === windowOf(i) ? window[i - 1] : i
  }
  for (let i = n - 1; i >= 0; i--) next[i] = i + 1 < n && window[i + 1] === window[i] ? next[i + 1] : i + 1
  return { grips, parts, path, run, window, next, chains: new Map(), fits: new Map() }
}

/** A landmark's fit, and what it answered to: which fingers drew the wrist, and the keys they play. */
interface Fitted {
  fit: WristRefinement
  task: string
}

/**
 * The wrist fitted at a landmark. Its search starts from the fit before it; where a finger has come onto its key or
 * left it since, it searches from the planned wrist as well and keeps whichever lands better.
 */
function solveLandmark(rig: HandRig, track: HandTrack, { time, octave }: Landmark, before?: Fitted): Fitted {
  const frame = sampleHand(track, time)
  const weights = weightsFor(frame, octave)
  const keys = keyState(track, time, frame)
  const task = FINGERS.map((f) => (weights[f] > 0 ? (keys.own[f] ?? 0) : -1)).join()
  const fit = { ...frame.wrist, arch: 0 }
  const start = before && shifted(frame.wrist, before.fit)
  const fresh = before !== undefined && before.task !== task
  solveHand(rig, frame.wrist, track.profile.scale, frame.tips, weights, { refined: fit, octave, keys, start, fresh })
  for (const axis of AXES) if (axis !== 'arch') fit[axis] -= frame.wrist[axis]
  return { fit, task }
}

/** Fit `i` in the chain of the window starting at landmark `first`. */
function chainFit(rig: HandRig, track: HandTrack, fit: GripTrack, first: number, i: number): WristRefinement {
  let chain = fit.chains.get(first)
  if (!chain) {
    chain = { start: Math.max(fit.run[first], first - LEAD), fits: [] }
    fit.chains.set(first, chain)
  }
  while (chain.start + chain.fits.length <= i) {
    const j = chain.start + chain.fits.length
    chain.fits.push(solveLandmark(rig, track, fit.path[j], j > chain.start && fit.path[j].linked ? chain.fits.at(-1) : undefined))
  }
  return chain.fits[i - chain.start].fit
}

/**
 * The wrist's correction at a landmark. Each fit starts its search from the one before, so the wrist keeps to one
 * solution through a run of grips instead of each landmark finding its own. The chains restart every window (one
 * baked chunk), which keeps every fit a pure function of the plan (the same in any worker, after any seek), and
 * a window's last few fits ease into the next window's chain, which starts that much early.
 */
function landmarkFit(rig: HandRig, track: HandTrack, fit: GripTrack, i: number): WristRefinement {
  const saved = fit.fits.get(i)
  if (saved) return saved
  let value = chainFit(rig, track, fit, fit.window[i], i)
  const next = fit.next[i]
  if (next < fit.path.length) {
    const start = Math.max(fit.run[next], next - LEAD)
    if (i >= start) value = interpolate(value, chainFit(rig, track, fit, next, i), minJerk((i - start + 1) / (next - start + 1)))
  }
  fit.fits.set(i, value)
  return value
}

/** Interpolate the corrections with limited tangents so they cannot overshoot either fit. */
function follow(rig: HandRig, track: HandTrack, fit: GripTrack, { from, to, first, steps }: Segment, time: number): WristRefinement {
  const at = (index: number) => landmarkFit(rig, track, fit, first + index)
  if (!steps) return at(0)
  const step = (to - from) / steps
  const i = Math.max(0, Math.min(steps - 1, Math.floor((time - from) / step)))
  const a = at(i)
  const b = at(i + 1)
  const before = i > 0 ? at(i - 1) : a
  const after = i + 2 <= steps ? at(i + 2) : b
  const u = Math.max(0, Math.min(1, (time - (from + step * i)) / step))
  const edge = u * (1 - u)
  const tangent = (left: number, right: number) => left * right > 0 ? (2 * left * right) / (left + right) : 0
  const out = { ...a }
  for (const axis of AXES) {
    const d = b[axis] - a[axis]
    const va = tangent(a[axis] - before[axis], d)
    const vb = tangent(d, after[axis] - b[axis])
    out[axis] += d * u * u * (3 - 2 * u) + edge * ((1 - u) * va - u * vb)
  }
  return out
}

/**
 * An octave's wrist is fitted at its playing contacts, then follows a continuous path between them.
 * The fingers still solve against the current key surface, including during seeks and slow practice.
 */
export function poseHand(
  rig: HandRig, track: HandTrack, t: number, frame: HandFrame, infos?: Partial<Record<Finger, SolveInfo>>, quick = false,
  warm?: Warm,
): Record<Finger, number> {
  // Quick (while a baked pose has not arrived, bake.ts): the fingers solved at the planned wrist, without the
  // search that moves the wrist to close a miss or clear a key.
  const misses = quick
    ? solveAtWrist(rig, { ...frame.wrist, arch: 0 }, track.profile.scale, frame.tips, { info: infos })
    : solvePose(rig, track, t, frame, infos, warm)
  relaxIdle(rig, track, t, frame)
  return misses
}

const LONG: Array<2 | 3 | 4 | 5> = [2, 3, 4, 5]
const _tip = new Vector3()

/**
 * Fingers with nothing to do hold a relaxed hover posture in the joints (limits.ts, HOVER_POSTURE) rather
 * than whatever pose reaches a point: knuckles bent a little, the middle joints more, never a claw. A free
 * finger's knuckle also moves with a pressing neighbour's knuckle by the gains measured in expert pianists
 * (limits.ts, ENSLAVING; Furuya et al. 2011), from the first degree. The posture eases in over the
 * first 300 ms after a release, and gives way to the planner's pose wherever it would sit lower than the
 * planned fingertip (the planner keeps free fingertips clear of the keys).
 */
function relaxIdle(rig: HandRig, track: HandTrack, t: number, frame: HandFrame): void {
  const knuckle: Partial<Record<Finger, number>> = {}
  for (const f of LONG) knuckle[f] = anglesOf(rig, f).flex
  for (const f of LONG) {
    if (frame.phase[f] !== 'idle') continue
    const list = track.byFinger[f]
    let up = -Infinity
    for (const c of list) if (c.up <= t && c.up > up) up = c.up
    const ease = minJerk((t - up) / (300 * track.tempo)) * (1 - minJerk(frame.engagement[f] / 0.6))
    if (ease <= 0.001) continue
    let extra = 0
    for (const g of LONG) {
      if (g === f || frame.phase[g] === 'idle') continue
      extra += (ENSLAVING[g][f] ?? 0) * (knuckle[g]! - HOVER_POSTURE[g].mcp)
    }
    const p = HOVER_POSTURE[f]
    // Blend in joint angles (not rotations), so the finger never picks up a twist of its own.
    const ik = anglesOf(rig, f)
    const [lo, hi] = FINGER_LIMITS[f].mcp.hard
    const pose = { flex: Math.max(lo, Math.min(hi, p.mcp + extra)), spread: p.spread, pip: p.pip, dip: p.dip }
    const height = (mcp: number) => {
      setFinger(rig, f, { ...pose, flex: mcp })
      rig.bones.get(CHAINS[f].root)!.updateWorldMatrix(false, true)
      return contactPoint(rig, f, _tip).y
    }
    // Lower than the planned (clear) fingertip: lift it from the knuckle, keeping the curve of the finger.
    const want = frame.tips[f].y
    let mcp = pose.flex
    if (height(mcp) < want) {
      let lo = Math.max(FINGER_LIMITS[f].mcp.hard[0], mcp - 50)
      let hi = mcp
      if (height(lo) < want) hi = lo
      else for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2
        if (height(mid) < want) hi = mid
        else lo = mid
      }
      mcp = (lo + hi) / 2
    }
    // What lifting cannot clear, the planner's pose does: fade the posture out over 4 mm.
    const w = ease * (1 - minJerk((want - height(mcp)) / 4))
    const mix = (a: number, b: number) => a + (b - a) * w
    setFinger(rig, f, { flex: mix(ik.flex, mcp), spread: mix(ik.spread, pose.spread), pip: mix(ik.hinge[0], pose.pip), dip: mix(ik.hinge[1], pose.dip) })
    rig.bones.get(CHAINS[f].root)!.updateWorldMatrix(false, true)
  }
}

/**
 * The last moment's wrist search, for solving moments in order (the bake): the next search starts there, as an
 * offset from that moment's planned wrist. Start each run with `{ last: null }`.
 */
export interface Warm {
  last: WristRefinement | null
}

/** Wrist and fingers solved to the planned targets. */
function solvePose(
  rig: HandRig, track: HandTrack, t: number, frame: HandFrame, infos?: Partial<Record<Finger, SolveInfo>>, warm?: Warm,
): Record<Finger, number> {
  let fit = fitsByTrack.get(track)
  if (!fit) {
    fit = gripTrack(track)
    fitsByTrack.set(track, fit)
  }
  const { grips, parts } = fit
  let lo = 0
  let hi = grips.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (grips[mid].on <= t) lo = mid + 1
    else hi = mid
  }
  const prev = grips[lo - 1]
  const next = grips[lo]
  const scale = track.profile.scale
  let fitted: WristRefinement
  let blend = 1
  let octave: number
  if (prev && t < prev.off) {
    octave = Number(prev.octave)
    fitted = follow(rig, track, fit, parts[lo - 1].hold, t)
  } else if (prev && next && next.start <= prev.end) {
    const from = Number(prev.octave)
    const to = Number(next.octave)
    octave = from + (to - from) * minJerk((t - prev.off) / (next.on - prev.off))
    fitted = follow(rig, track, fit, parts[lo - 1].after, t)
  } else if (prev && t < prev.end) {
    const amount = 1 - minJerk((t - prev.off) / (prev.end - prev.off))
    octave = prev.octave ? amount : 0
    fitted = follow(rig, track, fit, parts[lo - 1].after, t)
    if (!prev.octave) blend = amount
  } else if (next && t > next.start) {
    const amount = minJerk((t - next.start) / (next.on - next.start))
    octave = next.octave ? amount : 0
    fitted = follow(rig, track, fit, parts[lo].approach!, t)
    if (!next.octave) blend = amount
  } else {
    if (!warm) return solveHand(rig, frame.wrist, scale, frame.tips, phaseWeights(frame.phase), { info: infos, keys: keyState(track, t, frame) })
    const start = warm.last ? shifted(frame.wrist, warm.last) : undefined
    const refined = { ...frame.wrist, arch: 0 }
    const misses = solveHand(rig, frame.wrist, scale, frame.tips, phaseWeights(frame.phase), { info: infos, keys: keyState(track, t, frame), refined, start })
    for (const axis of AXES) if (axis !== 'arch') refined[axis] -= frame.wrist[axis]
    warm.last = refined
    return misses
  }
  const pose = shifted(frame.wrist, fitted)
  const octaveAmount = octave * blend
  const options = { info: infos, octave: octaveAmount }
  const misses = solveAtWrist(rig, pose, scale, frame.tips, options)
  let error = 0
  for (const f of FINGERS) {
    let miss = misses[f] * octave * minJerk(frame.pressure[f])
    if (octave < 1 && frame.phase[f] === 'key') {
      const tip = frame.tips[f]
      contactPoint(rig, f, support)
      // Height determines contact. Small shifts down the length of the key are much less visible.
      miss += (1 - octave) * Math.max(Math.abs(support.y - tip.y), 0.65 * Math.abs(support.x - tip.x), 0.25 * Math.abs(support.z - tip.z))
    }
    error = Math.max(error, miss)
  }
  blend *= 1 - minJerk((error - (0.45 - 0.1 * octave)) / (2.8 - 1.9 * octave))
  if (blend >= 0.999) return misses
  // Where the fitted wrist misses, a search of its own takes over, starting from the fitted wrist so that it keeps
  // to the same solution.
  const free = { ...frame.wrist, arch: 0 }
  solveHand(rig, frame.wrist, scale, frame.tips, weightsFor(frame, octaveAmount), { refined: free, octave: octaveAmount, keys: keyState(track, t, frame), start: pose, near: true })
  return solveAtWrist(rig, interpolate(free, pose, blend), scale, frame.tips, options)
}
