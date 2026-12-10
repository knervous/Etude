import { Vector3 } from 'three'
import { contactPoint, phaseWeights, solveAtWrist, solveHand, type SolveInfo, type WristRefinement } from './ik'
import { minJerk, sampleHand, type Contact, type HandFrame, type HandTrack } from './motion'
import type { Finger, HandRig } from './rig'

interface Grip {
  on: number
  off: number
  start: number
  end: number
  octave: boolean
}

const AXES = ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'arch'] as const
const FINGERS: Finger[] = [1, 2, 3, 4, 5]
const support = new Vector3()
interface GripTrack {
  grips: Grip[]
  samples: Map<string, WristRefinement>
}
const fitsByTrack = new WeakMap<HandTrack, GripTrack>()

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
      const weight = 0.15 + 1.4 * frame.engagement[f] + 14 * minJerk(frame.pressure[f])
      weights[f] += octave * (weight - weights[f])
    }
  }
  return weights
}

function atLandmark(rig: HandRig, track: HandTrack, samples: GripTrack['samples'], time: number, octave: number): WristRefinement {
  const key = `${time}:${octave}`
  const saved = samples.get(key)
  if (saved) return saved
  const frame = sampleHand(track, time)
  const result = { ...frame.wrist, arch: 0 }
  solveHand(rig, frame.wrist, track.profile.scale, frame.tips, weightsFor(frame, octave), { refined: result, octave })
  for (const axis of AXES) if (axis !== 'arch') result[axis] -= frame.wrist[axis]
  samples.set(key, result)
  return result
}

/** Interpolate the corrections with limited tangents so they cannot overshoot either fit. */
function follow(
  rig: HandRig, track: HandTrack, samples: GripTrack['samples'], from: number, to: number, time: number,
  fromOctave: number, toOctave = fromOctave,
): WristRefinement {
  if (to <= from) return atLandmark(rig, track, samples, from, toOctave)
  const steps = Math.ceil((to - from) / (25 * track.tempo))
  const step = (to - from) / steps
  const i = Math.min(steps - 1, Math.floor((time - from) / step))
  const at = (index: number) => atLandmark(
    rig, track, samples, index === steps ? to : from + step * index,
    fromOctave + (toOctave - fromOctave) * minJerk(index / steps),
  )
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
  rig: HandRig, track: HandTrack, t: number, frame: HandFrame, infos?: Partial<Record<Finger, SolveInfo>>,
): Record<Finger, number> {
  let fit = fitsByTrack.get(track)
  if (!fit) {
    fit = { grips: gripLandmarks(track), samples: new Map() }
    fitsByTrack.set(track, fit)
  }
  const { grips, samples } = fit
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
    fitted = follow(rig, track, samples, prev.on, prev.off, t, octave)
  } else if (prev && next && next.start <= prev.end) {
    const from = Number(prev.octave)
    const to = Number(next.octave)
    octave = from + (to - from) * minJerk((t - prev.off) / (next.on - prev.off))
    fitted = follow(rig, track, samples, prev.off, next.on, t, from, to)
  } else if (prev && t < prev.end) {
    const amount = 1 - minJerk((t - prev.off) / (prev.end - prev.off))
    octave = prev.octave ? amount : 0
    fitted = follow(rig, track, samples, prev.off, prev.end, t, Number(prev.octave), 0)
    if (!prev.octave) blend = amount
  } else if (next && t > next.start) {
    const amount = minJerk((t - next.start) / (next.on - next.start))
    octave = next.octave ? amount : 0
    fitted = follow(rig, track, samples, next.start, next.on, t, 0, Number(next.octave))
    if (!next.octave) blend = amount
  } else {
    return solveHand(rig, frame.wrist, scale, frame.tips, phaseWeights(frame.phase), { info: infos })
  }
  const pose = { ...frame.wrist, arch: 0 }
  for (const axis of AXES) pose[axis] += fitted[axis]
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
  const free = { ...frame.wrist, arch: 0 }
  solveHand(rig, frame.wrist, scale, frame.tips, weightsFor(frame, octaveAmount), { refined: free, octave: octaveAmount })
  return solveAtWrist(rig, interpolate(free, pose, blend), scale, frame.tips, options)
}
