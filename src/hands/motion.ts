import type { Score } from '../score/types'
import { etude, type HandSize } from './cost'
import { fingerHand, type Candidate, type FingerSource } from './fingering'
import { BLACK_FRONT, isBlack, keyCenter, keyDrop, KEYS } from './keyboard'
import { slicesOf, splitHands, type HandNote, type Slice } from './notes'
import { Quaternion, Vector3 } from 'three'
import { forearmYaw, handQuaternion } from './arm'
import { WRIST_LIMITS } from './limits'
import { reachMiss } from './reach'
import { DEFAULT_PROFILE, type HandProfile } from './profile'
import type { Finger, Side } from './rig'
import type { WristPose } from './scene'

/**
 * Turns a part into hand motion. Everything here is a pure function of the score, the hand profile and
 * these parameters: the same piece always gives the same fingering, hand positions and trajectories, and
 * sampling depends on score time alone, so seeking, looping and waiting all show the right pose.
 *
 *  1. Fingering: an exact second-order Viterbi per hand under ergonomic rules (fingering.ts, cost.ts).
 *  2. Hand positions: runs of onsets the hand can play without moving, split where it must shift or
 *     where a rest lets it lift.
 *  3. Placement: one wrist pose per position, a weighted least-squares fit of the hand's measured posture
 *     (profile.ts) to the keys it plays, the thumb and little finger counting most (after Zhu et al. 2013),
 *     then moved to where every finger reaches its key within its knuckle's range. Black keys pull the
 *     hand in; keys are then touched wherever each finger naturally falls, a white key clear of the black
 *     keys' fronts or midway between them.
 *  4. Wrist path: the hand holds each position while it plays it and moves between positions along a
 *     minimum-jerk path (Flash & Hogan 1985), rising in a low arc (Zhu et al. 2013), taking as much of the
 *     time between positions as reach allows rather than darting. When positions follow too quickly to
 *     stop at each, the hand glides through them: the path is a C2 quintic spline through the positions,
 *     with velocities at the ones passed through.
 *  5. Fingers: a released finger rises from its key and keeps its place in the hand, settling back into the
 *     posture after a while, and heads for its next key as soon as it is free (rather than returning to a
 *     neutral pose, the failing named by the reviewers of Tipiano, Bae et al. 2026), aiming at the key as
 *     the hand will hold it so that the hand carries it there. It rises to a peak above the key about one
 *     inter-onset interval before the note (Dalla Bella & Palmer 2011), lifting about the knuckle as a
 *     finger does, strikes down through the key to its bottom at the onset (contact to key-bottom 60–80 ms,
 *     Goebl & Palmer 2008), holds it, and lifts at the release. The key moves with the finger, so they
 *     always agree. Each part blends into the next with minimum-jerk weights, so position, velocity and
 *     acceleration are continuous. The lowest point of a fingertip keeps clear of the keys it is not
 *     playing (`floorAt`), with heights checked along the way each finger actually takes (`clearWays`).
 */

export interface MotionParams {
  /** How far into a black key a finger meets it at least, from its front, mm (further where the finger falls further in). */
  blackContact: number
  /** A released fingertip rises this far above its key, and idle fingertips float this far above the white keys, mm (14 mm in FürElise, via Tipiano). */
  hover: number
  /** Highest a fingertip rises above the key before a strike when there is time, mm (12–16 mm). */
  lift: number
  /** Finger on the key to key-bottom, real ms (Goebl & Palmer 2008: 60–80 ms at moderate rates). */
  pressMs: number
  /** Key and finger rising after a release, real ms. */
  releaseMs: number
  /** A free finger starts towards its next key at most this long ahead, real ms (Engel et al. 1997: up to 500). */
  anticipateMs: number
  /** After this long without a note a finger settles back into the hand's posture, real ms. */
  settleMs: number
  /** The hand reaches a new position this long before its first note, real ms. */
  handLeadMs: number
  minShiftMs: number
  maxShiftMs: number
  /** Wrist rise during a shift: mm per 100 mm travelled, and at most. */
  shiftArc: number
  maxShiftArc: number
  /** Lateral room (mm) within which onsets count as one hand position. */
  positionSlack: number
  /** A rest this long (score ms) between notes lets the hand lift and start a new position. */
  restMs: number
  /** Wrist rise when a position plays black keys, mm (black tops are 12.7 mm higher). */
  blackRise: number
  /** Roll of the hand towards the side that plays black keys when the other side plays white ones, radians. */
  blackTilt: number
  /** Most the wrist drops below its posture height to reach a wide span, mm. */
  maxDrop: number
  /** How much further into the keys the hand goes when the thumb or little finger plays a black key, mm. */
  outerBlackIn: number
  /** Least room between a moving fingertip's lowest point and any key it is not playing, mm. */
  clearance: number
  /** A hand position held for less than this (real ms) is passed through without stopping. */
  glideMs: number
}

const deg = Math.PI / 180

export const DEFAULT_PARAMS: MotionParams = {
  blackContact: 6,
  hover: 12,
  lift: 15,
  pressMs: 55,
  releaseMs: 70,
  anticipateMs: 500,
  settleMs: 1200,
  handLeadMs: 80,
  minShiftMs: 110,
  maxShiftMs: 450,
  shiftArc: 10,
  maxShiftArc: 22,
  positionSlack: 30,
  restMs: 350,
  blackRise: 7,
  blackTilt: 6 * deg,
  maxDrop: 15,
  outerBlackIn: 25,
  clearance: 2.5,
  glideMs: 160,
}

type Fingers = ReadonlyMap<string, Finger>

export interface Point {
  x: number
  y: number
  z: number
}

/** One key press by one finger. Times are score ms. */
export interface Contact {
  id: string
  pitch: number
  finger: Finger
  octave: boolean
  on: number
  off: number
  /** Where the finger meets the key (top surface). */
  at: Point
  /** How far the key goes down there (keys pivot, so less than the dip at the front edge), mm. */
  drop: number
  /** A white key played between its black neighbours. */
  between: boolean
  /** The hand position it is played from. */
  position: number
  /** Time from the hand's previous onset (score ms): sets how early the finger peaks. */
  ioi: number
  /** The finger heads for the key from `start`, is at `ready` (`lift` above it) at `peak`, and is over it by `over`; it rises first and only sets off across after `delay` of the way to the peak. */
  start: number
  delay: number
  peak: number
  over: number
  lift: number
  ready: Point
  /** `at` and `ready` in the frame of the hand as it is at the onset: until the stroke the finger aims at the key as the hand will hold it, and the hand carries it there. */
  atIn: Point
  readyIn: Point
  /** Off the key: the finger rises for `rise` ms (to at least `high`, at most `cap`), is clear of the keys beside it and on its way at `clear`, and has caught up with the hand at `up`. */
  rise: number
  high: number
  cap: number
  clear: number
  up: number
  /** Where the finger rests once off the key, in the hand's frame (see `inHand`), and when it begins settling back into the posture. */
  rest: Point
  /** `at` in the frame of the hand as it is when the finger lets go: once off, the finger goes with the hand. */
  offIn: Point
  settle: number
}

/** A hand position: onsets played from one wrist placement. */
export interface Position {
  from: number
  /** Last onset in the position. */
  to: number
  wrist: WristPose
  /** The move into this position: the hand leaves the previous one at `leave` and arrives at `arrive`. */
  leave: number
  arrive: number
}

/** The wrist's path: quintic Hermite segments between knots (pose, velocity; acceleration zero). */
interface Knot {
  t: number
  p: number[]
  v: number[]
  /** Height of the arc on the segment that starts here, mm. */
  arc: number
  /** The position this knot holds or passes through. */
  k: number
}

export interface HandTrack {
  side: Side
  staves: number[]
  positions: Position[]
  /** Contacts per finger, in time order. */
  byFinger: Record<Finger, Contact[]>
  contacts: Contact[]
  /** Fingertip offsets of the hand's posture from the wrist, for this side. */
  reference: Record<Finger, { x: number; z: number }>
  profile: HandProfile
  tempo: number
  params: MotionParams
  knots: Knot[]
  /** Each idle fingertip in the hand's frame (see `inHand`): the posture, lifted `hover` off the keys. */
  idle: Record<Finger, Point>
  /** The hand's pose at each position's first onset where notes of the last one are held across it (`bridgeFor`). */
  bridges?: Array<WristPose | null>
}

export interface PerformancePlan {
  hands: Record<Side, HandTrack | null>
  /** The finger in force for each note id: the player's, else the printed one, else the suggestion. */
  fingering: Map<string, Finger>
  /** Each note's near-optimal fingers with their extra cost (fingering.ts), cheapest first. */
  candidates: Map<string, Candidate[]>
  source: Map<string, FingerSource>
  /** Notes whose pinned finger could not be kept. */
  conflicts: string[]
}

export interface PlanOptions {
  tempo?: number
  hand?: HandSize
  profile?: HandProfile
  params?: MotionParams
  /** Fingers the player chose, by note id. */
  pins?: ReadonlyMap<string, Finger>
  /** The hand that plays a part on one staff, when the player chose one. */
  single?: Side
  /**
   * Plan the motion of the notes starting in this span of score time only (ms), for a first look at a long piece
   * while the whole is planned: the fingering is still the whole piece's. A hand with no notes there plays the
   * nearest one either side.
   */
  window?: [number, number]
}

const FINGERS: Finger[] = [1, 2, 3, 4, 5]

export function planPerformance(score: Score, partIndex: number, options: PlanOptions = {}): PerformancePlan {
  const { tempo = 1, hand = 'medium', profile = DEFAULT_PROFILE, params = DEFAULT_PARAMS, pins, window, single } = options
  const rules = etude(hand)
  const split = splitHands(score, partIndex, single)
  const part = score.parts[partIndex]
  const fingering = new Map<string, Finger>()
  const candidates = new Map<string, Candidate[]>()
  const source = new Map<string, FingerSource>()
  const conflicts: string[] = []
  const hands: Record<Side, HandTrack | null> = { left: null, right: null }
  for (const side of ['left', 'right'] as const) {
    const notes = pins?.size ? split[side].map((n) => (pins.has(n.id) ? { ...n, user: pins.get(n.id)! } : n)) : split[side]
    if (!notes.length) continue
    const solved = fingerHand(side, notes, rules)
    for (const [id, f] of solved.fingers) if (f) fingering.set(id, f)
    for (const [id, list] of solved.candidates) candidates.set(id, list)
    for (const [id, from] of solved.source) source.set(id, from)
    conflicts.push(...solved.conflicts)
    const staves = part ? (part.staves.length === 2 ? [part.staves[side === 'right' ? 0 : 1]] : part.staves) : []
    hands[side] = planHand(side, staves, window ? within(notes, window) : notes, fingering, { tempo, profile, params })
  }
  return { hands, fingering, candidates, source, conflicts }
}

/** The notes starting in [from, to] (ms), or else the last before and the first after. */
function within(notes: HandNote[], [from, to]: [number, number]): HandNote[] {
  const inside = notes.filter((n) => n.onMs >= from && n.onMs <= to)
  if (inside.length) return inside
  const before = notes.filter((n) => n.onMs < from).at(-1)
  const after = notes.find((n) => n.onMs > to)
  return [before, after].filter((n): n is HandNote => !!n)
}

/** The posture's fingertip offsets for one side (the profile is measured on the right hand). */
export function referenceFor(side: Side, profile: HandProfile): Record<Finger, { x: number; z: number }> {
  const out = {} as Record<Finger, { x: number; z: number }>
  for (const f of FINGERS) out[f] = { x: side === 'right' ? profile.reference[f].x : -profile.reference[f].x, z: profile.reference[f].z }
  return out
}

/** Plans one hand from its fingered notes. */
export function planHand(side: Side, staves: number[], notes: HandNote[], fingers: Fingers, options: { tempo: number; profile: HandProfile; params: MotionParams }): HandTrack {
  const { tempo, profile, params } = options
  const reference = referenceFor(side, profile)
  const slices = slicesOf(notes)
  const groups = groupPositions(slices, fingers, reference, profile, params)
  const positions: Position[] = []
  const contacts: Contact[] = []
  const byFinger: Record<Finger, Contact[]> = { 1: [], 2: [], 3: [], 4: [], 5: [] }
  let lastOnset = -Infinity
  groups.forEach((g, k) => {
    const played = g.map((i) => slices[i])
    const wrist = fitWrist(played, fingers, reference, profile, params)
    positions.push({ from: played[0].onMs, to: played[played.length - 1].onMs, wrist, leave: played[0].onMs, arrive: played[0].onMs })
    for (const s of played) {
      const octave = thumbOctave(s, fingers)
      for (const n of s.notes) {
        const finger = fingers.get(n.id)
        if (!finger) continue
        const at = octave
          ? octaveTouch(n.pitch, finger, octave, profile, params)
          : touchPoint(n.pitch, finger, wrist, reference, profile, params)
        const c: Contact = {
          id: n.id, pitch: n.pitch, finger, octave: octave !== undefined, on: n.onMs, off: n.offMs, at, drop: keyDrop(at.z), between: !isBlack(n.pitch) && at.z < WHITE_FRONT, position: k, ioi: s.onMs - lastOnset,
          start: 0, delay: 0, peak: 0, over: 0, lift: 0, ready: { x: 0, y: 0, z: 0 }, atIn: { x: 0, y: 0, z: 0 }, readyIn: { x: 0, y: 0, z: 0 }, rise: 0, high: 0, cap: Infinity, clear: 0, up: 0, rest: { x: 0, y: 0, z: 0 }, offIn: { x: 0, y: 0, z: 0 }, settle: 0,
        }
        contacts.push(c)
        byFinger[finger].push(c)
      }
      lastOnset = s.onMs
    }
  })
  // A finger must be off a key before it strikes again: repeated notes release at about 60% of the
  // interval (Bresin & Battel 2000), and any note frees its finger in time to cross to its next key
  // (at 0.6 m/s on average) and strike it.
  for (const list of Object.values(byFinger)) {
    for (let i = 0; i + 1 < list.length; i++) {
      const c = list[i]
      const next = list[i + 1]
      const gap = next.on - c.on
      const need = (1.5 * params.pressMs + 20 + Math.hypot(next.at.x - c.at.x, next.at.z - c.at.z) / 0.6) * tempo
      const latest = c.pitch === next.pitch ? c.on + gap * 0.6 : next.on - Math.min(need, gap * 0.45)
      if (c.off > latest) c.off = Math.max(c.on + gap * 0.3, latest)
    }
  }
  const idle = {} as Record<Finger, Point>
  const sign = side === 'right' ? 1 : -1
  for (const f of FINGERS) {
    const root = profile.root[f]
    idle[f] = liftAbout({ x: reference[f].x, y: -profile.wristHeight, z: reference[f].z }, { x: sign * root.x, y: root.y, z: root.z }, params.hover, { x: 0, y: 0, z: 0 })
  }
  const track: HandTrack = { side, staves, positions, byFinger, contacts, reference, profile, tempo, params, knots: [], idle }
  // Moves borrow time from the positions either side and the hand glides through short ones; where that
  // leaves a key out of reach at its onset, the position lends half as much (fixed passes: 1, ½, ¼, 0).
  const lend = positions.map(() => 1)
  track.bridges = positions.map((_, k) => (k ? bridgeFor(track, k) : null))
  // Lending less from one position can make its neighbour lend more, so every pass is checked again, up to
  // the point where the positions short of time lend nothing.
  for (let pass = 0; ; pass++) {
    planWrist(track, lend)
    const short = new Set<number>()
    for (const c of contacts) {
      if (!lend[c.position]) continue
      const fit = strain(track, positions[c.position].wrist, c.finger, bottomOf(c))
      if (strain(track, wristAt(track, c.on), c.finger, bottomOf(c)) > Math.max(4, fit + 3)) short.add(c.position)
    }
    if (!short.size || pass === 8) break
    for (const k of short) lend[k] = pass >= 3 ? 0 : lend[k] / 2
  }
  // A held note is let go once the hand has moved too far on to keep the finger on it (or has advanced so
  // far inward past a front white key that the finger's PIP knuckle would overhang into the black keys):
  // the note may sound on (in the score or on the pedal) but the finger cannot stay behind.
  for (const c of contacts) {
    const fit = strain(track, positions[c.position].wrist, c.finger, bottomOf(c))
    const frontWhite = !isBlack(c.pitch) && !c.between && c.finger !== 1
    const step = 8 * tempo
    for (let t = c.on + step; t < c.off; t += step) {
      const w = wristAt(track, t)
      const root = rootOf(track, w, c.finger, { x: 0, y: 0, z: 0 })
      // The outside fingers of an octave are already aiming at the front of the key, near its
      // inside edge. Keep contact while the finger still points forward from its knuckle.
      const crowded = frontWhite && c.at.z - root.z > (c.octave ? -5 : -20)
      if (crowded || strain(track, w, c.finger, bottomOf(c)) > Math.max(4, fit + 3)) {
        c.off = Math.max(c.on + 20 * tempo, t - step)
        break
      }
    }
  }
  for (const f of FINGERS) timeFinger(track, byFinger[f])
  for (const f of FINGERS) clearWays(track, f)
  return track
}

const bottomOf = (c: Contact): Point => ({ x: c.at.x, y: c.at.y - c.drop, z: c.at.z })

/** Where the wrist would sit along the keys if one onset alone set it. */
function impliedX(slice: Slice, fingers: Fingers, reference: Record<Finger, { x: number }>): number | null {
  let sum = 0
  let n = 0
  for (const note of slice.notes) {
    const f = fingers.get(note.id)
    if (!f) continue
    sum += keyCenter(note.pitch) - reference[f].x
    n++
  }
  return n ? sum / n : null
}

/**
 * Splits the onsets into hand positions: a new one starts where the hand must shift or may lift, or where
 * one finger would have to play keys further apart than it can swing to from one place (see `sideways`).
 *
 * Broken chords, arpeggios and rocking octaves (e.g. left-hand 5–1–5–1 or 5–2–1–2) stay in ONE stationary
 * stretched position without bouncing the wrist back and forth, provided fingers remain in anatomical pitch
 * order (no thumb-under/finger crossing) and one fitted wrist reaches every key in the group comfortably.
 */
function groupPositions(slices: Slice[], fingers: Fingers, reference: Record<Finger, { x: number; z: number }>, profile: HandProfile, params: MotionParams): number[][] {
  const side: Side = reference[5].x > reference[1].x ? 'right' : 'left'
  const sign = side === 'right' ? 1 : -1
  const hand = { profile, reference, side }
  const swing = {} as Record<Finger, number>
  for (const f of FINGERS) {
    const r = profile.root[f]
    const length = Math.hypot(Math.hypot(profile.reference[f].x - r.x, profile.reference[f].z - r.z), profile.wristHeight + r.y)
    swing[f] = sideways(profile, f, length) * (Math.sin(profile.spread[f][0]) + Math.sin(profile.spread[f][1]))
  }

  /** True when the candidate finger->[minX, maxX] ranges keep natural anatomical finger order (no crossing). */
  const inOrder = (map: Map<Finger, [number, number]>): boolean => {
    const ordered = [...map.entries()].sort((a, b) => sign * (a[0] - b[0]))
    for (let i = 0; i + 1 < ordered.length; i++) {
      // Lower-side finger's rightmost key must stay strictly left of higher-side finger's leftmost key.
      if (ordered[i][1][1] >= ordered[i + 1][1][0] - 4) return false
    }
    return true
  }

  /** True when one stationary stretched wrist reaches every unique (finger, pitch) in `indices` comfortably. */
  const fitsStretched = (indices: number[]): boolean => {
    const played = indices.map((idx) => slices[idx])
    const w = fitWrist(played, fingers, reference, profile, params)
    const checked = new Set<string>()
    for (const s of played) {
      const octave = thumbOctave(s, fingers)
      for (const n of s.notes) {
        const f = fingers.get(n.id)
        if (!f) continue
        // A key played again by the same finger is the same check.
        const k = `${f}|${n.pitch}|${octave}`
        if (checked.has(k)) continue
        checked.add(k)
        const at = octave ? octaveTouch(n.pitch, f, octave, profile, params) : nominalTouch(n.pitch, f, profile, params, sideOf(reference))
        // Reach is the finger's own solve (reach.ts), good to about 2 mm for the thumb against the model.
        if (strain(hand, w, f, { x: at.x, y: at.y - keyDrop(at.z), z: at.z }) > 2) return false
      }
    }
    return true
  }

  const groups: number[][] = []
  let lo = Infinity
  let hi = -Infinity
  let keys = new Map<Finger, [number, number]>()
  let current: number[] = []
  slices.forEach((s, i) => {
    const x = impliedX(s, fingers, reference)
    if (x === null) return
    const prev = current.length ? slices[current[current.length - 1]] : null
    const rested = prev !== null && prev.notes.every((n) => n.offMs <= s.onMs - params.restMs) && s.held.length === 0
    const oldOctave = prev && thumbOctave(prev, fingers)
    const newOctave = thumbOctave(s, fingers)
    const changesDepth = oldOctave && newOctave && isBlack(oldOctave) !== isBlack(newOctave)
    const nlo = Math.min(lo, x)
    const nhi = Math.max(hi, x)
    const nkeys = new Map(keys)
    let spread = false
    for (const n of s.notes) {
      const f = fingers.get(n.id)
      if (!f) continue
      const [a, b] = nkeys.get(f) ?? [Infinity, -Infinity]
      const k = keyCenter(n.pitch)
      nkeys.set(f, [Math.min(a, k), Math.max(b, k)])
      if (Math.max(b, k) - Math.min(a, k) > swing[f]) spread = true
    }
    let split = false
    if (current.length) {
      if (rested || changesDepth || spread || !inOrder(nkeys)) {
        split = true
      } else if (nhi - nlo <= params.positionSlack) {
        // Close together, but one wrist must still reach them all (two chords a step apart may not share one).
        split = !fitsStretched([...current, i])
      } else {
        // Beyond relaxed slack: still keep in one stationary position (e.g. broken octaves / arpeggios)
        // if every finger stays on its own key zone (no whole-hand shift) and one wrist reaches all keys.
        const maxFingerDrift = Math.max(...[...nkeys.values()].map(([a, b]) => b - a))
        const spanAll = Math.max(...[...nkeys.values()].map(([, b]) => b)) - Math.min(...[...nkeys.values()].map(([a]) => a))
        split = maxFingerDrift > 28 || spanAll > 195 || !fitsStretched([...current, i])
      }
    }
    if (split) {
      groups.push(current)
      current = []
      lo = hi = x
      keys = new Map()
      for (const n of s.notes) {
        const f = fingers.get(n.id)
        if (f) keys.set(f, [keyCenter(n.pitch), keyCenter(n.pitch)])
      }
    } else {
      lo = nlo
      hi = nhi
      keys = nkeys
    }
    current.push(i)
  })
  if (current.length) groups.push(current)
  return groups
}

/** Turns a key-plane offset by the hand's yaw, the same way the scene turns the hand (about +y by -yaw). */
export function turn(x: number, z: number, yaw: number): { x: number; z: number } {
  const c = Math.cos(yaw)
  const s = Math.sin(yaw)
  return { x: x * c - z * s, z: x * s + z * c }
}

/** +1 for a right hand's reference posture, -1 for a left hand's. */
const sideOf = (reference: Record<Finger, { x: number }>) => (reference[5].x > reference[1].x ? 1 : -1)

/**
 * The default touch point of a key for a finger, before the hand is placed. The thumb meets a key with the
 * radial side of its pad (its lowest point there), so its contact sits that far off the key's middle, towards
 * the thumb's own side, and the breadth of the thumb lies over its key rather than over the next one.
 */
function nominalTouch(pitch: number, f: Finger, profile: HandProfile, params: MotionParams, sign = 1): Point {
  const black = isBlack(pitch)
  const x = keyCenter(pitch) + (f === 1 ? sign * profile.thumbShift : 0)
  return { x, y: black ? KEYS.blackHeight : 0, z: black ? BLACK_FRONT - params.blackContact : -profile.whiteDepth[f] }
}

function thumbOctave(slice: Slice, fingers: Fingers): number | undefined {
  if (slice.notes.length !== 2) return
  const [a, b] = slice.notes
  const fa = fingers.get(a.id)
  const fb = fingers.get(b.id)
  if (Math.abs(b.pitch - a.pitch) === 12 && (fa === 1 && (fb === 4 || fb === 5) || fb === 1 && (fa === 4 || fa === 5))) {
    return Math.min(a.pitch, b.pitch)
  }
}

/** Leave room at the sides of each cap and bring the two points of contact closer together. */
function octaveTouch(pitch: number, f: Finger, low: number, profile: HandProfile, params: MotionParams): Point {
  const p = nominalTouch(pitch, f, profile, params)
  const black = isBlack(pitch)
  const inset = black ? 2.8 : Math.min(f === 1 ? 5 : 6.3, (KEYS.whitePitch - KEYS.whiteGap) / 2 - 0.65 * profile.tipHalf[f])
  p.x += (pitch === low ? 1 : -1) * inset
  p.z = black ? p.z - (f === 1 ? 0 : 3) : f === 1 ? -22 : -39
  return p
}

/** How far ahead of its lowest point a fingertip reaches, and the width of the soft edge of a black key in `terrain`, mm. */
const TIP_AHEAD = 4
const EDGE = 3
/** White keys are played at least this far in front of the black keys, or else between them. */
const WHITE_FRONT = BLACK_FRONT + TIP_AHEAD + EDGE + 1

/** The stretch of a white key's top between its black neighbours, as x from and to. */
function whiteGap(pitch: number): [number, number] {
  const half = (KEYS.whitePitch - KEYS.whiteGap) / 2
  const c = keyCenter(pitch)
  const lo = isBlack(pitch - 1) ? keyCenter(pitch - 1) + KEYS.blackWidth / 2 : c - half
  const hi = isBlack(pitch + 1) ? keyCenter(pitch + 1) - KEYS.blackWidth / 2 : c + half
  return [lo, hi]
}

/**
 * Where a finger meets a key once the hand is placed: where the finger naturally falls (further in when the
 * hand has moved in for black keys), kept on the key, and for a black key near its front. A white
 * key is played clear of the black keys' fronts, or, when the finger falls among the black keys and fits
 * between them, midway between them, so the fingertip touches neither.
 */
function touchPoint(pitch: number, f: Finger, wrist: WristPose, reference: Record<Finger, { x: number; z: number }>, profile: HandProfile, params: MotionParams): Point {
  const p = nominalTouch(pitch, f, profile, params, sideOf(reference))
  const r = turn(reference[f].x, reference[f].z, wrist.yaw)
  // A black key too where the finger falls, from near its front to 30 mm along it: a hand moved in among
  // the black keys plays them further along rather than hooking its fingers back to their fronts.
  if (isBlack(pitch)) {
    p.z = Math.min(BLACK_FRONT - params.blackContact, Math.max(BLACK_FRONT - 30, wrist.z + r.z))
    return p
  }
  const z = Math.min(-8, Math.max(-(KEYS.whiteLength - 12), wrist.z + r.z))
  const [lo, hi] = whiteGap(pitch)
  const fits = (hi - lo) / 2 >= profile.tipHalf[f] + 0.3
  const cand = { ...p }
  if (z >= WHITE_FRONT - 6 || !fits) {
    cand.z = Math.max(z, WHITE_FRONT)
  } else {
    cand.z = z
    cand.x = (lo + hi) / 2
  }
  // Never push a stretched finger (e.g. pinky/thumb in an octave) deeper onto a white key if that increases reach strain.
  const hand = { profile, reference, side: (reference[5].x > reference[1].x ? 'right' : 'left') as Side }
  const sNom = strain(hand, wrist, f, { x: p.x, y: p.y - keyDrop(p.z), z: p.z })
  const sCand = strain(hand, wrist, f, { x: cand.x, y: cand.y - keyDrop(cand.z), z: cand.z })
  return sCand > sNom + 1.5 ? p : cand
}


/** Weights of the fingers in the wrist fit: how little each one gives laterally from its posture. */
const STIFFNESS: Record<Finger, number> = { 1: 1, 2: 1.6, 3: 2, 4: 1.8, 5: 1.4 }

/**
 * How far a finger's knuckle swings its tip sideways at a distance `dist` from it, per unit of the sine of
 * the turn: the tip's distance along the first phalanx, about 0.6 of `dist` when the finger is curled up
 * and 0.9 when it is nearly straight (from the model's phalanges: 0.62 at a 83° PIP curl, 0.89 at 40°).
 */
function sideways(profile: HandProfile, f: Finger, dist: number): number {
  return dist * (0.6 + 0.3 * Math.min(1, Math.max(0, (dist - profile.fold[f]) / (profile.reach[f] - profile.fold[f]))))
}

/**
 * How far (mm) a point is out of a finger's reach from a wrist pose: what the finger's joint ranges leave
 * between its contact and the point when it is solved exactly as the animation solves it (reach.ts).
 */
export function strain(track: Pick<HandTrack, 'profile' | 'side'>, w: WristPose, f: Finger, target: Point): number {
  toProfile(track, w, target, _hp)
  return reachMiss(track.profile.chains[f], _hp.x, _hp.y, _hp.z)
}

const _hp = new Vector3()
const _turn = new Quaternion()
const _meas = new Quaternion()

/**
 * A point (keyboard frame) in the frame the profile was measured in (profile.ts: the right hand, wrist at the
 * origin, square to the keys at the posture's pitch), for a wrist pose with its turn, pitch and roll.
 */
function toProfile(track: Pick<HandTrack, 'profile' | 'side'>, w: WristPose, p: Point, out: Vector3): Vector3 {
  handQuaternion(track.side, w, _turn).invert()
  handQuaternion(track.side, { x: 0, y: 0, z: 0, yaw: 0, pitch: track.profile.pitch, roll: 0 }, _meas)
  out.set(p.x - w.x, p.y - w.y, p.z - w.z).applyQuaternion(_turn).applyQuaternion(_meas)
  if (track.side === 'left') out.x = -out.x
  return out
}


/** Weighted least-squares wrist placement (x, z, yaw) for the keys of one position. */
export function fitWrist(played: Slice[], fingers: Fingers, reference: Record<Finger, { x: number; z: number }>, profile: HandProfile, params: MotionParams): WristPose {
  // The fit depends only on which keys each finger plays (and any thumb octave): the same group again (a
  // position growing note by note, a repeated passage, the same piece at another tempo) is the same fit.
  const parts: string[] = []
  for (const s of played) {
    const octave = thumbOctave(s, fingers)
    for (const n of s.notes) {
      const f = fingers.get(n.id)
      if (f) parts.push(`${n.pitch}:${f}:${octave ?? ''}`)
    }
  }
  const memo = fitMemo(profile, params)
  const key = `${sideOf(reference)}|${parts.sort().join()}`
  const known = memo.get(key)
  if (known) return { ...known }
  const fitted = fitWristNow(played, fingers, reference, profile, params)
  if (memo.size >= FIT_MEMO) memo.clear()
  memo.set(key, { ...fitted })
  return fitted
}

/** Wrist fits remembered, per hand profile and parameters (by content: each plan gets its own copy of them). */
const fitMemos = new Map<string, Map<string, WristPose>>()
const FIT_MEMO = 50000
const printed = new WeakMap<object, string>()
const print = (o: object) => {
  let s = printed.get(o)
  if (s === undefined) printed.set(o, (s = JSON.stringify(o)))
  return s
}

function fitMemo(profile: HandProfile, params: MotionParams): Map<string, WristPose> {
  const key = print(profile) + print(params)
  let memo = fitMemos.get(key)
  if (!memo) {
    // A few hand sizes at most: forget the oldest.
    if (fitMemos.size >= 4) fitMemos.delete(fitMemos.keys().next().value!)
    fitMemos.set(key, (memo = new Map()))
  }
  return memo
}

function fitWristNow(played: Slice[], fingers: Fingers, reference: Record<Finger, { x: number; z: number }>, profile: HandProfile, params: MotionParams): WristPose {
  const src: Array<{ x: number; z: number; w: number; f: Finger; outer: boolean }> = []
  const dst: Array<{ x: number; y: number; z: number }> = []
  let black = 0
  let hasOctave = false
  for (const slice of played) {
    const octave = thumbOctave(slice, fingers)
    hasOctave ||= octave !== undefined
    for (const n of slice.notes) {
      const f = fingers.get(n.id)
      if (!f) continue
      const at = octave ? octaveTouch(n.pitch, f, octave, profile, params) : nominalTouch(n.pitch, f, profile, params, sideOf(reference))
      // Stiffer fingers decide where the hand sits; the thumb, which abducts furthest, gives most in a
      // stretch, so an octave is spread between thumb and little finger by what each can do.
      src.push({ ...reference[f], w: STIFFNESS[f], f, outer: octave !== undefined && f !== 1 })
      dst.push({ x: at.x, y: at.y - keyDrop(at.z), z: at.z })
      if (isBlack(n.pitch)) black++
    }
  }
  let W = 0
  const ms = { x: 0, z: 0 }
  const md = { x: 0, z: 0 }
  src.forEach((p, i) => {
    W += p.w
    ms.x += p.w * p.x
    ms.z += p.w * p.z
    md.x += p.w * dst[i].x
    md.z += p.w * dst[i].z
  })
  ms.x /= W
  ms.z /= W
  md.x /= W
  md.z /= W
  // 2D Procrustes: the turn that best lays the posture's fingertips along the keys they play. How far into its
  // key each finger plays (black keys further in) is the finger's to reach by curling or reaching, not a turn of
  // the hand (Ortmann: knuckles parallel to the keyboard), so each target keeps its posture depth here.
  let dot = 0
  let cross = 0
  src.forEach((p, i) => {
    const a = { x: p.x - ms.x, z: p.z - ms.z }
    const b = { x: dst[i].x - md.x, z: p.z - ms.z }
    dot += p.w * (a.x * b.x + a.z * b.z)
    cross += p.w * (a.x * b.z - a.z * b.x)
  })
  const raw = dot || cross ? Math.atan2(cross, dot) : 0
  // The hand's turn is the one that lays its fingers on their keys (Zhu et al. 2013: the wrist's yaw follows
  // where the fingers land, not the forearm), so a hand on a line of keys stays square to them (Ortmann 1929:
  // knuckles parallel to the keyboard), and the wrist's deviation from the forearm is what is left over, within
  // its range (limits.ts). The public SKY-Piano samples agree: hands within a few degrees of square, forearms
  // about 30° inward.
  const hs = sideOf(reference)
  const sideName: Side = hs > 0 ? 'right' : 'left'
  // The forearm's turn depends on the wrist's height too (the elbow keeps the forearm level), as in `wristAt`.
  const fore = (x: number, z: number, y = profile.wristHeight) => forearmYaw(sideName, profile.spec, x, y, z)
  const [devLo, devHi] = WRIST_LIMITS.deviation.hard
  /** The hand's yaw for a deviation (degrees, + ulnar) from the forearm with the wrist at (x, z). */
  const yawFor = (dev: number, x: number, z: number) => fore(x, z) + hs * dev * deg
  const devOf = (w: WristPose) => (hs * (w.yaw - fore(w.x, w.z, w.y))) / deg
  const r0 = turn(ms.x, ms.z, raw)
  const dev0 = Math.max(devLo, Math.min(devHi, hs * (raw - fore(md.x - r0.x, md.z - r0.z)) / deg))
  const yaw = yawFor(dev0, md.x - r0.x, md.z - r0.z)
  const r = turn(ms.x, ms.z, yaw)
  // Tilt to the keys: black keys stand 12.7 mm higher, so when only one side of the hand plays them, that
  // side rises: the little-finger side for 4 or 5 on black with the thumb on white (a slight pronation),
  // the thumb's side the other way (piano-biomech notes §8; 5–8° over a hand's breadth).
  let radial = 0
  let ulnar = 0
  for (const slice of played) {
    for (const n of slice.notes) {
      const f = fingers.get(n.id)
      if (!f) continue
      const b = isBlack(n.pitch) ? 1 : -1
      if (f <= 2) radial += b
      else if (f >= 4) ulnar += b
    }
  }
  const tilt = radial < 0 && ulnar > 0 ? -params.blackTilt : radial > 0 && ulnar < 0 ? params.blackTilt : 0
  const wrist: WristPose = {
    x: md.x - r.x,
    y: profile.wristHeight + (black / Math.max(1, dst.length)) * params.blackRise,
    z: md.z - r.z,
    yaw,
    pitch: profile.pitch,
    roll: tilt,
  }
  // Reach: the fit centres the hand, but a finger may still be out of reach or need more spread than its
  // knuckle allows (an octave asks a lot of the thumb, whose root is near the wrist, and of the short
  // little finger). A fixed coordinate descent over the wrist's x, z, height and turn then minimises the
  // overreach and overspread, plus a pull back towards the fit. Hands drop a little lower and turn a little
  // for wide spans; fixed steps and a fixed order keep it deterministic.
  // A thumb or little finger on a black key takes the hand into the keys (Parncutt et al. 1997, p.359).
  const outerOnBlack = played.some((s) => s.notes.some((n) => isBlack(n.pitch) && (fingers.get(n.id) === 1 || fingers.get(n.id) === 5)))
  if (outerOnBlack) {
    const inward = turn(0, -params.outerBlackIn * (hasOctave ? 0.35 : 1), wrist.yaw)
    wrist.x += inward.x
    wrist.z += inward.z
  }
  const fit = { ...wrist }
  const hand = { profile, reference, side: (reference[5].x > reference[1].x ? 'right' : 'left') as Side }
  const sign = hand.side === 'right' ? 1 : -1
  // A finger on the same key twice (a repeated note) counts twice, but is solved once.
  const distinct = new Map<string, { i: number; n: number }>()
  dst.forEach((t, i) => {
    const k = `${src[i].f}|${src[i].outer}|${t.x}|${t.y}|${t.z}`
    const seen = distinct.get(k)
    if (seen) seen.n++
    else distinct.set(k, { i, n: 1 })
  })
  const once = [...distinct.values()]
  const cost = (w: WristPose) => {
    let c = 0
    for (const { i, n } of once) {
      const target = dst[i]
      const { f, outer } = src[i]
      c += n * strain(hand, w, f, target) ** 2
      if (outer) {
        // Bring the whole hand out from a black-key octave so the outside finger can point forward.
        const root = profile.root[f]
        const knuckleZ = w.z + turn(sign * root.x, root.z, w.yaw).z
        c += n * Math.max(0, target.z + 7 - knuckleZ) ** 2
      }
    }
    const dyaw = (w.yaw - fit.yaw) * 160
    return c + 0.02 * ((w.x - fit.x) ** 2 + (w.z - fit.z) ** 2 + 4 * (w.y - fit.y) ** 2 + dyaw * dyaw)
  }
  // The wrist may drop for a wide span (Zhu et al. 2013) or rise to reach in among the black keys (Taubman: higher
  // for big chords); reach itself bounds how high.
  const allowed = (w: WristPose) => {
    if (w.y < fit.y - params.maxDrop) return false
    const dev = devOf(w)
    return dev >= devLo && dev <= devHi
  }
  const descend = (from: WristPose, steps: number[]) => {
    const at = { ...from }
    let best = cost(at)
    for (const step of steps) {
      for (let pass = 0; pass < 6; pass++) {
        let moved = false
        for (const [key, k] of [['x', 1], ['z', 1], ['y', 1], ['yaw', Math.PI / 360]] as const) {
          for (const sign of [1, -1]) {
            const trial = { ...at, [key]: at[key] + sign * step * k }
            if (!allowed(trial)) continue
            const c = cost(trial)
            if (c < best - 1e-9) {
              best = c
              Object.assign(at, trial)
              moved = true
            }
          }
        }
        if (!moved) break
      }
    }
    return { at, best }
  }
  const worst = (w: WristPose) => Math.max(...once.map(({ i }) => strain(hand, w, src[i].f, dst[i])))
  let { at, best } = descend(wrist, [16, 8, 4, 2, 1])
  // A descent along the axes can stall in a stretch it could leave by moving two ways at once (a black-key
  // triad with the thumb wants the hand both further in and turned): then damped least squares on the same
  // cost, moving all four at once, from where the descent stopped and from further in among the black keys.
  if (worst(at) > 2) {
    for (const start of [at, { ...fit, z: fit.z - 32 }, { ...fit, z: fit.z - 32, y: fit.y + params.maxDrop / 2 }]) {
      const refined = leastSquares(start, cost, allowed)
      if (refined.best < best) ({ at, best } = refined)
    }
  }
  return at
}

/**
 * A damped Newton descent of the wrist fit's cost over x, z, height and turn together (the turn scaled to mm at
 * 100 mm): gradient and per-axis curvature by central differences, the damping grown when a step fails and
 * shrunk when one succeeds (as Levenberg–Marquardt does). Stays where `allowed`.
 */
function leastSquares(start: WristPose, cost: (w: WristPose) => number, allowed: (w: WristPose) => boolean): { at: WristPose; best: number } {
  const keys = ['x', 'z', 'y', 'yaw'] as const
  const unit = [1, 1, 1, 0.01]
  let at = { ...start }
  if (!allowed(at)) return { at, best: Infinity }
  let best = cost(at)
  let lambda = 1
  const h = 0.25
  for (let iter = 0; iter < 30 && best > 1e-6; iter++) {
    // Gradient and a diagonal curvature estimate by central differences.
    const g = [0, 0, 0, 0]
    const H = [0, 0, 0, 0]
    for (let j = 0; j < 4; j++) {
      const up = { ...at, [keys[j]]: at[keys[j]] + h * unit[j] }
      const dn = { ...at, [keys[j]]: at[keys[j]] - h * unit[j] }
      const cu = allowed(up) ? cost(up) : best
      const cd = allowed(dn) ? cost(dn) : best
      g[j] = (cu - cd) / (2 * h)
      H[j] = Math.max(1e-3, (cu - 2 * best + cd) / (h * h))
    }
    let moved = false
    for (let tries = 0; tries < 6; tries++) {
      const trial = { ...at }
      for (let j = 0; j < 4; j++) trial[keys[j]] -= (g[j] / (H[j] * (1 + lambda))) * unit[j]
      if (allowed(trial)) {
        const c = cost(trial)
        if (c < best - 1e-9) {
          at = trial
          best = c
          lambda = Math.max(1e-3, lambda / 3)
          moved = true
          break
        }
      }
      lambda *= 4
    }
    if (!moved) break
  }
  return { at, best }
}

// ── The wrist path ───────────────────────────────────────────────────────────────────────────────

/**
 * Legato across a change of position (a finger crossing over the thumb, the thumb passing under): where notes
 * of the last position are still held at the first onset of position `k`, the hand's pose at that onset is the
 * least move from the last position's pose that brings the new notes into reach and keeps the held ones in
 * reach. In the public SKY-Piano samples the hand has slid only about 25 mm by the note that crosses over the
 * thumb, and the thumb stays on its key until then. Null when there is nothing held, or the held notes cannot
 * stay (they are let go as the hand moves on, as before).
 */
function bridgeFor(track: HandTrack, k: number): WristPose | null {
  const { positions, contacts, profile, params } = track
  const t = positions[k].from
  const hold = contacts.filter((c) => c.position === k - 1 && c.on < t && c.off >= t)
  const play = contacts.filter((c) => c.position === k && c.on === t)
  if (!hold.length || !play.length) return null
  const from = positions[k - 1].wrist
  const to = positions[k].wrist
  const all = [...play, ...hold]
  // A note that starts the crossing may be played further into its key than the square position would (the thumb
  // passing under plays in under the hand): white keys anywhere on their wide front part. Held notes stay put.
  const depths = new Map(play.map((c) => {
    const zs = [c.at.z]
    if (!isBlack(c.pitch)) for (const dz of [-8, -16, -24, -32]) if (c.at.z + dz >= WHITE_FRONT) zs.push(c.at.z + dz)
    return [c, zs] as const
  }))
  const reachOf = (w: WristPose, c: Contact): [number, number] => {
    const zs = depths.get(c)
    if (!zs) return [strain(track, w, c.finger, bottomOf(c)), c.at.z]
    let best: [number, number] = [Infinity, c.at.z]
    for (const z of zs) {
      const s = strain(track, w, c.finger, { x: c.at.x, y: c.at.y - keyDrop(z), z })
      if (s < best[0]) best = [s, z]
    }
    return best
  }
  const hs = track.side === 'right' ? 1 : -1
  const [devLo, devHi] = WRIST_LIMITS.deviation.hard
  const ok = (w: WristPose) => {
    const dev = (hs * (w.yaw - forearmYaw(track.side, profile.spec, w.x, w.y, w.z))) / deg
    return dev >= devLo && dev <= devHi && w.y >= Math.min(from.y, to.y) - params.maxDrop && w.y <= Math.max(from.y, to.y)
  }
  // Reach first; the move itself only breaks ties (a 30 mm move weighs as much as 1 mm of reach).
  const cost = (w: WristPose) => {
    let c = 0
    for (const n of all) c += reachOf(w, n)[0] ** 2
    const turned = (w.yaw - from.yaw) * 100
    return c + 1e-3 * ((w.x - from.x) ** 2 + (w.z - from.z) ** 2 + (w.y - from.y) ** 2 + turned * turned)
  }
  const descend = (start: WristPose) => {
    const at = { ...start }
    let best = cost(at)
    for (const step of [16, 8, 4, 2, 1, 0.5]) {
      for (let pass = 0; pass < 8; pass++) {
        let moved = false
        for (const [key, s] of [['x', 1], ['z', 1], ['y', 1], ['yaw', Math.PI / 360]] as const) {
          for (const sign of [1, -1]) {
            const trial = { ...at, [key]: at[key] + sign * step * s }
            if (!ok(trial)) continue
            const c = cost(trial)
            if (c < best - 1e-9) {
              best = c
              Object.assign(at, trial)
              moved = true
            }
          }
        }
        if (!moved) break
      }
    }
    return { at, best }
  }
  const half: WristPose = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2, z: (from.z + to.z) / 2, yaw: (from.yaw + to.yaw) / 2, pitch: from.pitch, roll: from.roll }
  const a = descend(from)
  const b = ok(half) ? descend(half) : a
  const at = b.best < a.best ? b.at : a.at
  // Reach is good to about 2 mm for the thumb (reach.ts against the model).
  if (Math.max(...all.map((n) => reachOf(at, n)[0])) > 2) return null
  for (const c of play) {
    const z = reachOf(at, c)[1]
    if (z === c.at.z) continue
    c.at = { ...c.at, z }
    c.drop = keyDrop(z)
    c.between = !isBlack(c.pitch) && z < WHITE_FRONT
  }
  return at
}

const POSE = ['x', 'y', 'z', 'yaw', 'pitch', 'roll'] as const
const poseOf = (w: WristPose) => POSE.map((k) => w[k])

/**
 * Lays the wrist's path through the positions. Each position is held from just before its first note
 * (`handLeadMs`) to its last onset, and the moves between take the minimum-jerk time their distance needs.
 * Where there is less time than that, a move starts during the last notes of one position (at most half of
 * them) and may end as late as the next one's first note, and a position left with less than `glideMs` of stillness
 * is passed through: one knot, with a velocity from its neighbours (a harmonic mean, zero where the hand
 * turns back, which keeps the path from overshooting). `lend` scales how much time each position may
 * give to the moves either side of it; a position that lends nothing is always held.
 */
function planWrist(track: HandTrack, lend: readonly number[]): void {
  const { positions, tempo, params } = track
  const lead = params.handLeadMs * tempo
  const dwell = positions.map((p, k) => {
    const prev = positions[k - 1]
    return { a: Math.max(p.from - lead, prev ? (prev.to + p.from) / 2 : -Infinity), b: p.to }
  })
  for (let k = 1; k < positions.length; k++) {
    const A = dwell[k - 1]
    const B = dwell[k]
    const a = positions[k - 1].wrist
    const b = positions[k].wrist
    // As long as the distance needs, and in quick succession most of the time between the positions, so
    // the hand drifts on rather than sitting still and then darting.
    const centres = (positions[k].from + positions[k].to - positions[k - 1].from - positions[k - 1].to) / 2
    const want = Math.min(Math.max((params.minShiftMs + Math.hypot(b.x - a.x, b.z - a.z) * 1.1) * tempo, 0.6 * centres), params.maxShiftMs * tempo)
    const room = B.a - A.b
    // With time to spare the hand stays and moves late, but never more slowly than half again its pace.
    if (room > want * 1.5) A.b = B.a - want * 1.5
    else if (room < want) {
      // The hand is in place by the next position's first note at the latest; the rest of the time comes
      // from the end of the last one, whose last notes the fingers then reach for as the hand sets off.
      const short = want - room
      const later = Math.max(0, Math.min(short / 2, ((B.b - B.a) / 2) * lend[k], positions[k].from - B.a))
      B.a += later
      A.b -= Math.min(short - later, ((A.b - A.a) / 2) * lend[k - 1])
    }
  }
  const knots: Knot[] = []
  const zero = () => POSE.map(() => 0)
  positions.forEach((p, k) => {
    const d = dwell[k]
    const pose = poseOf(p.wrist)
    const bridge = track.bridges?.[k] ?? null
    if (bridge) {
      // At the bridge for the first onset, then in the position's own pose by its next onset (if any).
      knots.push({ t: p.from, p: poseOf(bridge), v: [], arc: 0, k })
      const next = track.contacts.reduce((m, c) => (c.position === k && c.on > p.from ? Math.min(m, c.on) : m), Infinity)
      if (next === Infinity) return
      d.a = Math.max(next - lead, (p.from + next) / 2)
      if (d.b < d.a) d.b = d.a
    }
    if (d.b - d.a < params.glideMs * tempo && lend[k] === 1) knots.push({ t: (d.a + d.b) / 2, p: pose, v: [], arc: 0, k })
    else {
      knots.push({ t: d.a, p: pose, v: zero(), arc: 0, k })
      if (d.b > d.a) knots.push({ t: d.b, p: pose.slice(), v: zero(), arc: 0, k })
    }
  })
  knots.forEach((n, i) => {
    if (n.v.length) return
    const a = knots[i - 1]
    const b = knots[i + 1]
    n.v = n.p.map((x, j) => {
      if (!a || !b) return 0
      const s1 = (x - a.p[j]) / (n.t - a.t)
      const s2 = (b.p[j] - x) / (b.t - n.t)
      return s1 * s2 > 0 ? (2 * s1 * s2) / (s1 + s2) : 0
    })
  })
  // A low arc over the keys on moves between held positions (Zhu et al. 2013).
  for (let i = 0; i + 1 < knots.length; i++) {
    const a = knots[i]
    const b = knots[i + 1]
    if (a.k === b.k || a.v.some((v) => v !== 0) || b.v.some((v) => v !== 0)) continue
    a.arc = Math.min(params.maxShiftArc, (Math.hypot(b.p[0] - a.p[0], b.p[2] - a.p[2]) / 100) * params.shiftArc)
  }
  track.knots = knots
  // When the hand sets off for each position and when it is there.
  for (let k = 0; k < positions.length; k++) {
    const first = knots.findIndex((n) => n.k === k)
    positions[k].arrive = knots[first].t
    positions[k].leave = first > 0 ? knots[first - 1].t : knots[first].t
  }
}

// ── Sampling ─────────────────────────────────────────────────────────────────────────────────────

/** Minimum-jerk easing (Flash & Hogan 1985): zero velocity and acceleration at both ends. */
export function minJerk(u: number): number {
  if (u <= 0) return 0
  if (u >= 1) return 1
  return u * u * u * (10 + u * (-15 + 6 * u))
}

/** The u at which `minJerk(u)` reaches v. */
function minJerkAt(v: number): number {
  let lo = 0
  let hi = 1
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2
    if (minJerk(mid) < v) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

const lerp = (a: number, b: number, u: number) => a + (b - a) * u

/** Index of the last element with key ≤ t, or -1. */
function lastAtOrBefore<T>(list: T[], t: number, key: (x: T) => number): number {
  let lo = 0
  let hi = list.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (key(list[mid]) <= t) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

/**
 * Wrist pose at score time t. Between positions the hand's turn is eased from one to the next while the forearm's
 * turn changes with where the wrist is, so the turn is kept within the wrist's range of deviation from the forearm
 * at every moment (the arm would otherwise hold the hand at the limit, turned other than planned).
 */
export function wristAt(track: HandTrack, t: number): WristPose {
  const w = pathAt(track, t)
  const hs = track.side === 'right' ? 1 : -1
  const fore = forearmYaw(track.side, track.profile.spec, w.x, w.y, w.z)
  const [lo, hi] = WRIST_LIMITS.deviation.hard
  const dev = (hs * (w.yaw - fore)) / deg
  if (dev < lo || dev > hi) w.yaw = fore + hs * Math.max(lo, Math.min(hi, dev)) * deg
  return w
}

function pathAt(track: HandTrack, t: number): WristPose {
  const { knots, positions } = track
  if (!knots.length) return positions.length ? { ...positions[0].wrist } : { x: keyCenter(60), y: track.profile.wristHeight, z: 100, yaw: 0, pitch: track.profile.pitch, roll: 0 }
  const i = lastAtOrBefore(knots, t, (n) => n.t)
  const pose = (p: number[]): WristPose => ({ x: p[0], y: p[1], z: p[2], yaw: p[3], pitch: p[4], roll: p[5] })
  if (i < 0) return pose(knots[0].p)
  if (i === knots.length - 1) return pose(knots[i].p)
  const a = knots[i]
  const b = knots[i + 1]
  const h = b.t - a.t
  const s = (t - a.t) / h
  const s2 = s * s
  const s3 = s2 * s
  const s4 = s3 * s
  const s5 = s4 * s
  // Quintic Hermite basis with zero end accelerations: C2 across knots.
  const h00 = 1 - 10 * s3 + 15 * s4 - 6 * s5
  const h10 = s - 6 * s3 + 8 * s4 - 3 * s5
  const h01 = 10 * s3 - 15 * s4 + 6 * s5
  const h11 = -4 * s3 + 7 * s4 - 3 * s5
  const out = a.p.map((p0, j) => p0 * h00 + h * a.v[j] * h10 + b.p[j] * h01 + h * b.v[j] * h11)
  // The arc: highest half way, with zero slope and curvature at both ends.
  if (a.arc) out[1] += a.arc * 64 * s3 * (1 - s) ** 3
  return pose(out)
}

/** A point in a wrist pose's frame (key-plane offset turned with the hand; height from the wrist). */
function inHand(p: Point, w: WristPose, out: Point): Point {
  const r = turn(p.x - w.x, p.z - w.z, -w.yaw)
  out.x = r.x
  out.z = r.z
  out.y = p.y - w.y
  return out
}

/** A point given in a wrist pose's frame, back in the keyboard frame. */
function fromHand(p: Point, w: WristPose, out: Point): Point {
  const r = turn(p.x, p.z, w.yaw)
  out.x = w.x + r.x
  out.z = w.z + r.z
  out.y = w.y + p.y
  return out
}

/** A finger's root joint (MCP; CMC for the thumb) in the keyboard frame for a wrist pose. */
function rootOf(track: HandTrack, w: WristPose, f: Finger, out: Point): Point {
  const r = track.profile.root[f]
  out.x = (track.side === 'right' ? 1 : -1) * r.x
  out.y = r.y
  out.z = r.z
  return fromHand(out, w, out)
}

/**
 * A fingertip point raised `lift` mm the way a finger rises: mostly by turning about its root joint, which
 * keeps the finger's curl (the MCP carries the keystroke: Goebl & Palmer 2013) and so also carries the
 * tip outwards; half that outward move is kept, the rest made up by the finger opening slightly.
 */
function liftAbout(p: Point, root: Point, lift: number, out: Point): Point {
  const hx = p.x - root.x
  const hz = p.z - root.z
  const h = Math.hypot(hx, hz)
  const v = p.y - root.y
  const r = Math.hypot(h, v)
  const v2 = Math.min(v + lift, 0.8 * r)
  const k = h > 1e-6 ? (h + 0.5 * (Math.sqrt(r * r - v2 * v2) - h)) / h : 1
  out.x = root.x + hx * k
  out.z = root.z + hz * k
  out.y = p.y + lift
  return out
}

const _h: Point = { x: 0, y: 0, z: 0 }

/**
 * Keeps a free fingertip where its finger can comfortably be: no further to the side of its natural line
 * than the knuckle swings it at that distance (see `sideways`), and as far out from the knuckle as the finger's
 * shape asks: the posture's curl when the knuckle is at its usual height above the tip, opening towards
 * nearly straight as the room under the knuckle shrinks (a low hand lays its free fingers out rather than
 * folding them up), and never beyond reach. The limits are soft (tanh, smooth minimum and maximum), so a
 * path held within them stays smooth.
 */
function comfortable(track: HandTrack, w: WristPose, f: Finger, p: Point, out: Point): Point {
  const { profile, reference } = track
  const side = track.side === 'right' ? 1 : -1
  const root = profile.root[f]
  const q = inHand(p, w, _h)
  const rx = side * root.x
  let nx = reference[f].x - rx
  let nz = reference[f].z - root.z
  const n = Math.hypot(nx, nz)
  nx /= n
  nz /= n
  // Sideways, + towards the little finger.
  const mx = -nz * side
  const mz = nx * side
  const dx = q.x - rx
  const dy = q.y - root.y
  const dz = q.z - root.z
  // Forward of the knuckle (a free finger never curls back under the hand).
  const fwd = smax(dx * nx + dz * nz, 8, 6)
  let lat = dx * mx + dz * mz
  const cap = Math.max(1, 0.9 * sideways(profile, f, Math.hypot(fwd, lat, dy)) * Math.sin(lat > 0 ? profile.spread[f][1] : profile.spread[f][0]))
  lat = cap * Math.tanh(lat / cap)
  // Out from the knuckle as the finger's shape asks, at the tip's height below it.
  const v = Math.min(dy, -4)
  const v0 = -(profile.wristHeight + root.y)
  const d0 = Math.hypot(n, v0)
  const straight = profile.reach[f] * 0.9
  const d = d0 + (straight - d0) * Math.max(0, 1 - v / v0)
  const flat = Math.hypot(fwd, lat)
  const lo = Math.sqrt(Math.max(1, d * d - v * v))
  const hi = Math.sqrt(Math.max(1, straight * straight - v * v))
  const h = smax(-smax(-flat, -hi, 4), lo, 4)
  const k = h / Math.max(1e-6, flat)
  q.x = rx + (fwd * nx + lat * mx) * k
  q.z = root.z + (fwd * nz + lat * mz) * k
  q.y = root.y + dy
  return fromHand(q, w, out)
}

/**
 * Times one finger's strokes. Each contact gets: when the finger may head for it (`start`: once off its
 * last key and rising, and within `anticipateMs`);
 * the peak above the key, one stroke before the onset, the stroke lasting about an inter-onset interval
 * (Dalla Bella & Palmer 2011) within limits that keep the key's own travel near `pressMs`; how high the
 * peak is (higher with more time, and always clear of keys on the way) and where (lifted about the
 * knuckle); and when it is over the key (before it touches it). When the finger has little time between
 * keys, rising off the last, crossing over and striking each get a share in proportion to what they want.
 */
function timeFinger(track: HandTrack, list: Contact[]): void {
  const { tempo, params, profile } = track
  const half = profile.tipHalf[list[0]?.finger ?? 1]
  const scratch: Point = { x: 0, y: 0, z: 0 }
  const root: Point = { x: 0, y: 0, z: 0 }
  const rise = params.releaseMs * tempo * 0.7
  // Where each finger rests in the hand once off its key: lifted off it as the hand was when it let go.
  for (const c of list) {
    const w = wristAt(track, c.off)
    inHand(liftAbout(c.at, rootOf(track, w, c.finger, root), params.hover, scratch), w, c.rest)
    inHand(c.at, w, c.offIn)
  }
  list.forEach((c, i) => {
    const prev = list[i - 1]
    const free = prev ? prev.off : -Infinity
    const room = c.on - free
    // Higher with more time, at least clear of what lies on the way from the last key.
    let lift = Math.max(2, Math.min(params.lift, (room / tempo - 40) * 0.06))
    // From where the finger will be when it sets off: resting in the hand, or (with little time) just off
    // its last key; across to the key, through what lies on the way.
    const early = Math.max(free, c.on - params.anticipateMs * tempo)
    const from = fromHand(prev ? prev.rest : track.idle[c.finger], wristAt(track, early), scratch)
    if (prev && room < 2 * params.releaseMs * tempo) {
      from.x = prev.at.x
      from.z = prev.at.z
    }
    const skip = clearOf(c, 0, null, 0, SKIP)
    for (let k = 1; k < 8; k++) {
      const u = k / 8
      const x = lerp(from.x, c.at.x, u)
      const z = lerp(from.z, c.at.z, u)
      const need = floorAt(x, z, half, params.clearance, 1, skip) + EDGE - c.at.y
      lift = Math.max(lift, Math.min(need, params.lift + KEYS.blackHeight))
    }
    const stroke = Math.max(2 * params.pressMs * tempo, Math.min(2.6 * params.pressMs * tempo, 0.9 * c.ioi))
    const across = Math.max(20 * tempo, (Math.hypot(c.at.x - from.x, c.at.z - from.z) * tempo) / 0.6)
    const share = prev ? Math.min(1, room / (rise + across + stroke)) : 1
    if (prev) release(track, prev, Math.max(4 * tempo, rise * share))
    // The stroke: from the peak through the key top to its bottom; the key travels for the last part.
    const contactAt = minJerkAt(lift / (lift + c.drop))
    c.peak = Math.max(c.on - stroke * share, free + 4 * tempo)
    c.lift = lift
    const w = wristAt(track, c.on)
    liftAbout(c.at, rootOf(track, w, c.finger, root), lift, c.ready)
    // Over a white key in front of the black keys, the finger stays in front of them.
    if (!isBlack(c.pitch) && !c.between) c.ready.z = Math.max(c.ready.z, WHITE_FRONT)
    inHand(c.at, w, c.atIn)
    inHand(c.ready, w, c.readyIn)
    c.over = c.peak + 0.8 * contactAt * (c.on - c.peak)
    const start = Math.max(free + 0.7 * rise * share, c.on - params.anticipateMs * tempo)
    c.start = Math.min(start, c.peak - Math.max(2 * tempo, 0.5 * across * share))
  })
  const last = list[list.length - 1]
  if (last) release(track, last, rise)
}

/**
 * Times a finger's way off a key: up first (for `rise`), sideways only once clear of the keys beside it
 * (past the black keys' tops if it played among them), then after the hand at a moderate pace (0.5 m/s on
 * average) however far the hand has gone meanwhile; and when it settles back into the posture from where
 * it rests (sooner if that is a stretch).
 */
function release(track: HandTrack, c: Contact, rise: number): void {
  const { tempo, params } = track
  const scratch: Point = { x: 0, y: 0, z: 0 }
  const w = wristAt(track, c.off)
  // Up sooner if the hand is already on its way (it carries the finger with it): before it has moved 4 mm.
  for (let t = c.off + 4 * tempo; t < c.off + rise; t += 4 * tempo) {
    const m = wristAt(track, t)
    if (Math.hypot(m.x - w.x, m.z - w.z) > 4) {
      rise = Math.max((c.between ? 18 : 25) * tempo, t - c.off)
      break
    }
  }
  c.rise = rise
  const bottom = c.at.y - c.drop
  // High enough to clear its own key's neighbours and whatever lies on the way to where it will rest.
  const later = fromHand(c.rest, wristAt(track, c.off + params.releaseMs * tempo), scratch)
  const skip = clearOf(c, 0, null, 0, SKIP)
  let clear = (isBlack(c.pitch) ? c.at.y : c.between ? KEYS.blackHeight + params.clearance : params.clearance) + 1
  for (let k = 1; k < 8; k++) clear = Math.max(clear, floorAt(lerp(c.at.x, later.x, k / 8), lerp(c.at.z, later.z, k / 8), track.profile.tipHalf[c.finger], params.clearance, 1, skip) + 1)
  c.high = clear + EDGE
  const top = Math.max(w.y + c.rest.y, c.high)
  c.clear = c.off + rise * minJerkAt(Math.min(1, Math.max(0, (clear - bottom) / Math.max(1, top - bottom))))
  const away = Math.hypot(later.x - c.at.x, later.z - c.at.z)
  c.up = Math.max(c.off + rise, c.clear + Math.max(0.6 * params.releaseMs * tempo, (away * tempo) / 0.5))
  const posture = track.idle[c.finger]
  const stretch = Math.hypot(c.rest.x - posture.x, c.rest.z - posture.z)
  c.settle = c.up + params.settleMs * tempo * Math.min(1, Math.max(0.1, 1 - (stretch - 15) / 30))
}

/**
 * The heights a finger keeps on its way to and from its keys were set from straight lines; its actual way
 * across also follows the hand and blends one move into the next. This follows each way as the sampler
 * will (where it goes across does not depend on how high it is) and raises the peak before a stroke, and
 * the height a finger leaving a key rises to, to clear whatever it really passes over.
 */
function clearWays(track: HandTrack, f: Finger): void {
  const { params, profile, tempo } = track
  const list = track.byFinger[f]
  const half = profile.tipHalf[f]
  const at: Moment = { p: { x: 0, y: 0, z: 0 }, phase: 'idle', engagement: 0, white: 1, skip: SKIP, next: null, nextDepth: 0, prev: null, prevDepth: 0 }
  const root: Point = { x: 0, y: 0, z: 0 }
  // Every few ms (a black key's side is passed in a few), at most 60 a way.
  const steps = (from: number, to: number) => Math.max(10, Math.min(60, Math.ceil((to - from) / (4 * tempo))))
  list.forEach((c, i) => {
    const prev = list[i - 1]
    // On the way to the key, until it is over it.
    let need = -Infinity
    for (let k = 1, n = steps(c.start, c.over); k < n; k++) {
      const t = lerp(c.start, c.over, k / n)
      fingerAt(track, f, t, wristAt(track, t), at)
      need = Math.max(need, floorAt(at.p.x, at.p.z, half, params.clearance, 1, clearOf(c, 0, prev ?? null, 0, SKIP)) + EDGE - c.at.y)
    }
    if (need > c.lift) {
      c.lift = Math.min(need, params.lift + KEYS.blackHeight)
      const w = wristAt(track, c.on)
      liftAbout(c.at, rootOf(track, w, c.finger, root), c.lift, c.ready)
      if (!isBlack(c.pitch) && !c.between) c.ready.z = Math.max(c.ready.z, WHITE_FRONT)
      inHand(c.ready, w, c.readyIn)
      c.over = c.peak + 0.8 * minJerkAt(c.lift / (c.lift + c.drop)) * (c.on - c.peak)
    }
    // A finger that strikes again straight after letting go rises little above that next stroke's peak
    // (which clears whatever lies on the way), not to where it would rest.
    const next = list[i + 1]
    // (Only where that stroke has taken over the finger's height by the end of the release, so the cap
    // never lets go of it while it still counts.)
    c.cap = next && next.start + 0.65 * (next.peak - next.start) <= c.up ? Math.max(next.ready.y, c.at.y) + 2 : Infinity
    // Where it would still meet something early on, before it has risen, it rises first and then goes
    // across (the least delay of a few that clears it).
    let best = Infinity
    let delay = 0
    for (const d of [0, 0.2, 0.35, 0.5]) {
      c.delay = d
      let short = -Infinity
      for (let k = 1, n = steps(c.start, c.peak); k < n; k++) {
        const t = lerp(c.start, c.peak, k / n)
        fingerAt(track, f, t, wristAt(track, t), at)
        short = Math.max(short, floorAt(at.p.x, at.p.z, half, params.clearance, at.white, at.skip) - at.p.y)
      }
      if (short < best - 0.25) {
        best = short
        delay = d
      }
      if (short <= 0) break
    }
    c.delay = delay
    // On the way off it, once clear of it.
    let high = c.high
    for (let k = 1, n = steps(c.clear, c.up); k < n; k++) {
      const t = lerp(c.clear, c.up, k / n)
      fingerAt(track, f, t, wristAt(track, t), at)
      high = Math.max(high, floorAt(at.p.x, at.p.z, half, params.clearance, 1, clearOf(c, 0, null, 0, SKIP)) + EDGE)
    }
    if (high > c.high) {
      // Rising further takes longer before it moves across.
      const bottom = c.at.y - c.drop
      const top = Math.max(wristAt(track, c.off).y + c.rest.y, high)
      c.clear = Math.max(c.clear, c.off + c.rise * minJerkAt(Math.min(1, Math.max(0, (high - EDGE - bottom) / Math.max(1, top - bottom)))))
      c.up = Math.max(c.up, c.clear + 0.6 * params.releaseMs * tempo)
      c.high = high
    }
  })
}

/** Black keys within reach of each 1 mm of the keyboard. */
const NEAR_BLACK: number[][] = (() => {
  const out: number[][] = []
  for (let p = KEYS.lowest; p <= KEYS.highest; p++) {
    if (!isBlack(p)) continue
    const c = keyCenter(p)
    for (let b = Math.floor(c - 20); b <= Math.ceil(c + 20); b++) (out[b] ??= []).push(p)
  }
  return out
})()

/** Keys a finger may come near, with how much each still counts (1 fully, 0 not at all): up to six. */
interface Skip {
  n: number
  pitch: number[]
  weight: number[]
}
const SKIP: Skip = { n: 0, pitch: [0, 0, 0, 0, 0, 0], weight: [0, 0, 0, 0, 0, 0] }

/** The keys a finger is allowed to touch: the one it heads for and the one it leaves, and their black neighbours when it plays a white key between them. */
function clearOf(next: Contact | null, wNext: number, prev: Contact | null, wPrev: number, out: Skip): Skip {
  out.n = 0
  const add = (pitch: number, w: number) => {
    out.pitch[out.n] = pitch
    out.weight[out.n++] = w
  }
  for (const [c, w] of [[next, wNext], [prev, wPrev]] as const) {
    if (!c) continue
    add(c.pitch, w)
    if (c.between) {
      if (isBlack(c.pitch - 1)) add(c.pitch - 1, w)
      if (isBlack(c.pitch + 1)) add(c.pitch + 1, w)
    }
  }
  return out
}

/** A floor that is not there: well below the bottom of any key's travel. */
const DEEP = 30

/**
 * The height a fingertip's lowest point must keep above at (x, z), `clearance` included: the white keys'
 * tops, and the black keys 12.7 mm higher, which a tip `half` wide meets from that far to their side and
 * from a little in front of them (its end reaches beyond its lowest point). `white` (0–1) and the weights
 * in `skip` let a finger down onto the keys it plays: a floor that does not count is sunk out of the way
 * rather than removed, so it comes and goes smoothly, and a path held above this stays smooth.
 */
export function floorAt(x: number, z: number, half: number, clearance: number, white: number, skip: Skip): number {
  const base = lerp(-DEEP, clearance, white)
  let h = base
  const front = minJerk((BLACK_FRONT + TIP_AHEAD + EDGE - z) / EDGE)
  if (front <= 0 || z < -KEYS.whiteLength - 20) return h
  const keys = NEAR_BLACK[Math.floor(x)]
  if (!keys) return h
  const reach = KEYS.blackWidth / 2 + half
  const weight = (p: number) => {
    let w = 1
    for (let i = 0; i < skip.n; i++) if (skip.pitch[i] === p) w = Math.min(w, skip.weight[i])
    return w
  }
  keys.forEach((p, i) => {
    const c = keyCenter(p)
    const dx = Math.abs(x - c)
    // Two black keys closer than the tip is wide, with room either side, are one block to a tip passing
    // over them (C♯–D♯, F♯–G♯–A♯): it does not drop into the slot between them on its way.
    const q = keys[i + 1]
    if (q !== undefined && x > c && x < keyCenter(q) && keyCenter(q) - c - KEYS.blackWidth < 2 * half + 6) {
      h = Math.max(h, lerp(base, lerp(-DEEP, KEYS.blackHeight + clearance, Math.min(weight(p), weight(q))), front))
    }
    if (dx >= reach + 3) return
    // From 3 mm clear of the key's side to just over it, up from the white keys' floor; a key left out
    // sinks with it (when the finger is let down onto a white key, far out of the way).
    const near = minJerk((reach + 3 - dx) / 3.5) * front
    h = Math.max(h, lerp(base, lerp(-DEEP, KEYS.blackHeight + clearance, weight(p)), near))
  })
  return h
}

/** A smooth maximum: exactly a when a ≥ b + k, exactly b when b ≥ a + k, C1 in between. */
function smax(a: number, b: number, k: number): number {
  const d = a - b
  if (d >= k) return a
  if (d <= -k) return b
  return a + ((k - d) * (k - d)) / (4 * k)
}

export type Phase = 'key' | 'release' | 'idle' | 'reach'

export interface HandFrame {
  wrist: WristPose
  tips: Record<Finger, Point>
  /** Keys this hand has down, with how far (0–1). */
  down: Array<{ pitch: number; depth: number }>
  /** What each finger is doing (for diagnostics). */
  phase: Record<Finger, Phase>
  /** How far each finger is depressing its key, including attack and release. */
  pressure: Record<Finger, number>
  /** Smoothly rises on approach and falls as a finger leaves a key. */
  engagement: Record<Finger, number>
}

const _rest: Point = { x: 0, y: 0, z: 0 }
const _ready: Point = { x: 0, y: 0, z: 0 }
const _at: Point = { x: 0, y: 0, z: 0 }

/** One finger at one moment, before the keys' floor is applied. */
interface Moment {
  p: Point
  phase: Phase
  engagement: number
  /** How much the white keys' floor counts (0 while the finger is let down onto a key). */
  white: number
  /** The keys it may touch (see `clearOf`); valid until the next call. */
  skip: Skip
  /** The keys it has down: the one it strikes or holds, and the one it is leaving. */
  next: Contact | null
  nextDepth: number
  prev: Contact | null
  prevDepth: number
}

const _now: Moment = { p: { x: 0, y: 0, z: 0 }, phase: 'idle', engagement: 0, white: 1, skip: SKIP, next: null, nextDepth: 0, prev: null, prevDepth: 0 }

/** Where one finger's path puts its tip at time t (with the wrist at `wrist`), before the keys' floor. */
function fingerAt(track: HandTrack, f: Finger, t: number, wrist: WristPose, out: Moment): Moment {
  const { params, tempo } = track
  const list = track.byFinger[f]
  // The contact not yet let go of, and the one before it.
  const j = lastAtOrBefore(list, t, (c) => c.off) + 1
  const next = list[j]
  const prev = list[j - 1]
  out.phase = 'idle'
  out.engagement = 0
  out.next = out.prev = null
  out.nextDepth = out.prevDepth = 0

  // In the hand: where the finger last left a key, settling back into the posture.
  const idle = track.idle[f]
  _rest.x = idle.x
  _rest.y = idle.y
  _rest.z = idle.z
  if (prev) {
    const u = minJerk((t - prev.settle) / (600 * tempo))
    _rest.x = lerp(prev.rest.x, idle.x, u)
    _rest.y = lerp(prev.rest.y, idle.y, u)
    _rest.z = lerp(prev.rest.z, idle.z, u)
  }
  const p = fromHand(_rest, wrist, out.p)
  // Among the black keys a free fingertip floats above their tops, not between them, and always where
  // the finger can comfortably be (twice over: keeping it comfortable can take it in among them, and
  // floating it there changes what is comfortable).
  for (let pass = 0; pass < 2; pass++) {
    p.y = smax(p.y, (KEYS.blackHeight + params.clearance + 1) * minJerk((WHITE_FRONT + 8 - p.z) / 10), EDGE)
    comfortable(track, wrist, f, p, p)
  }
  let wB = 1
  // Rising off the last key, and the key with it. It follows the hand sideways once clear of the keys
  // beside it (up past the black keys' tops if it played among them), and by the end of the release.
  if (prev && t < prev.up) {
    // Where it let go of the key, carried along if the hand moves on.
    const up = minJerk((t - prev.off) / prev.rise)
    const at = fromHand(prev.offIn, wrist, _at)
    at.x = lerp(prev.at.x, at.x, up)
    at.z = lerp(prev.at.z, at.z, up)
    const side = minJerk((t - prev.clear) / (prev.up - prev.clear))
    // Up at least to the height that clears the way, and down to where it rests only near the end.
    // (Never much above the next stroke's peak if that follows straight on.)
    const top = -smax(-lerp(smax(p.y, prev.high, EDGE), p.y, minJerk((side - 0.6) / 0.4)), -prev.cap, EDGE)
    p.y = lerp(prev.at.y - prev.drop, top, up)
    p.x = lerp(at.x, p.x, side)
    p.z = lerp(at.z, p.z, side)
    out.prev = prev
    out.prevDepth = Math.min(1, Math.max(0, (prev.at.y - p.y) / prev.drop))
    wB = minJerk((t - prev.off) / (prev.up - prev.off))
    out.phase = 'release'
    out.engagement = 1 - wB
  }
  let wA = 1
  if (next && t > next.start) {
    out.engagement = Math.max(out.engagement, minJerk((t - next.start) / (next.peak - next.start)))
    // Over to the point above the key, and down through the key to its bottom, settling over it on the
    // way. At first the key is where the hand will hold it at the onset, carried by the hand; from half
    // way that gives way to the key itself, so the finger is over the key, not sliding, as it strikes.
    const a = minJerk(((t - next.start) / (next.peak - next.start) - next.delay) / (1 - next.delay))
    const half = (next.start + next.peak) / 2
    const lock = minJerk((t - half) / (next.over - half))
    // (Carried across the keys only: the heights are the planned ones, whatever the wrist's height.)
    const ready = fromHand(next.readyIn, wrist, _ready)
    const at = fromHand(next.atIn, wrist, _at)
    ready.x = lerp(ready.x, next.ready.x, lock)
    ready.y = next.ready.y
    ready.z = lerp(ready.z, next.ready.z, lock)
    at.x = lerp(at.x, next.at.x, lock)
    at.y = next.at.y
    at.z = lerp(at.z, next.at.z, lock)
    p.x = lerp(p.x, ready.x, a)
    p.z = lerp(p.z, ready.z, a)
    if (t <= next.peak) {
      // Up before across, so it clears what lies on the way.
      p.y = lerp(p.y, ready.y, minJerk((t - next.start) / (0.65 * (next.peak - next.start))))
      out.phase = 'reach'
    } else {
      const b = minJerk((t - next.peak) / (next.over - next.peak))
      p.x = lerp(p.x, at.x, b)
      p.z = lerp(p.z, at.z, b)
      const bottom = at.y - next.drop
      p.y = bottom + (ready.y - bottom) * (1 - minJerk((t - next.peak) / (next.on - next.peak)))
      out.next = next
      out.nextDepth = Math.min(1, Math.max(0, (next.at.y - p.y) / next.drop))
      out.phase = out.nextDepth > 0 ? 'key' : 'reach'
    }
    wA = 1 - a
  }
  out.white = wA * wB
  out.skip = clearOf(next && t > next.start ? next : null, wA, prev && t < prev.up ? prev : null, wB, SKIP)
  return out
}

export function sampleHand(track: HandTrack, t: number, out?: HandFrame): HandFrame {
  const { params, profile } = track
  const wrist = wristAt(track, t)
  const frame: HandFrame = out ?? {
    wrist,
    tips: { 1: { x: 0, y: 0, z: 0 }, 2: { x: 0, y: 0, z: 0 }, 3: { x: 0, y: 0, z: 0 }, 4: { x: 0, y: 0, z: 0 }, 5: { x: 0, y: 0, z: 0 } },
    down: [],
    phase: { 1: 'idle', 2: 'idle', 3: 'idle', 4: 'idle', 5: 'idle' },
    pressure: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    engagement: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  }
  frame.wrist = wrist
  frame.down.length = 0
  for (const f of FINGERS) {
    const now = fingerAt(track, f, t, wrist, _now)
    // Never into a key it is not playing.
    const floor = floorAt(now.p.x, now.p.z, profile.tipHalf[f], params.clearance, now.white, now.skip)
    if (now.next && now.nextDepth > 0) frame.down.push({ pitch: now.next.pitch, depth: now.nextDepth })
    if (now.prev && now.prevDepth > 0) frame.down.push({ pitch: now.prev.pitch, depth: now.prevDepth })
    const tip = frame.tips[f]
    tip.x = now.p.x
    tip.y = smax(now.p.y, floor, EDGE)
    tip.z = now.p.z
    frame.phase[f] = now.phase
    frame.pressure[f] = Math.max(now.nextDepth, now.prevDepth)
    frame.engagement[f] = now.engagement
  }
  return frame
}
