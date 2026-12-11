import type { Finger } from './rig'

/**
 * Joint ranges and couplings of the hand, wrist and forearm, in degrees from anatomical zero (a straight finger
 * in the plane of the palm, which is also the rest pose of the hand model). Flexion is positive towards the palm;
 * spread is positive away from the middle finger's line towards the little finger (ulnar).
 *
 * `hard` is never left; outside `comfort` a pose costs more the further it goes. Sources, in the order they
 * were weighed: Lin, Wu & Huang 2000; Latz et al. 2017 (MCP range per finger and its narrowing in flexion);
 * Ingram et al. 2008 (daily-use statistics); Bain et al. 2015 (functional range); Bullock et al. 2012 (DIP
 * passive hyperextension); Barakat et al. 2013 (thumb); Crisco et al. 2011 (wrist envelope along the
 * dart-thrower's path); Morrey et al. 1981 (forearm).
 */
export interface Range {
  hard: [number, number]
  comfort: [number, number]
}

export interface FingerLimits {
  mcp: Range
  /** Spread at a straight MCP; the range narrows as the MCP flexes (`spreadScale`). */
  spread: Range
  pip: Range
  dip: Range
}

/**
 * Spread limits are the active MCP ranges Latz et al. (2017, Table 1, wrist neutral, IP joints straight, n = 31)
 * measured: index 31.2° radial / 20.7° ulnar, ring 8.1 / 28.0, little 14.8 / 48.5; the middle finger's neutral
 * row repeats another row in the table, so its radial value is taken from the ±40° wrist rows (about 13–15°).
 * Comfort is about 40% of each. Crossing over the thumb is done by moving the hand, not by spreading further
 * (Ortmann 1929).
 */
export const FINGER_LIMITS: Record<2 | 3 | 4 | 5, FingerLimits> = {
  2: { mcp: { hard: [-30, 90], comfort: [0, 70] }, spread: { hard: [-31, 21], comfort: [-12, 8] }, pip: { hard: [-5, 110], comfort: [10, 90] }, dip: { hard: [-25, 85], comfort: [0, 60] } },
  3: { mcp: { hard: [-30, 95], comfort: [0, 70] }, spread: { hard: [-15, 21], comfort: [-6, 8] }, pip: { hard: [-5, 110], comfort: [10, 90] }, dip: { hard: [-25, 85], comfort: [0, 60] } },
  4: { mcp: { hard: [-30, 95], comfort: [0, 70] }, spread: { hard: [-8, 28], comfort: [-3, 11] }, pip: { hard: [-5, 110], comfort: [10, 90] }, dip: { hard: [-25, 85], comfort: [0, 60] } },
  5: { mcp: { hard: [-35, 95], comfort: [0, 70] }, spread: { hard: [-15, 48], comfort: [-6, 19] }, pip: { hard: [-5, 105], comfort: [10, 90] }, dip: { hard: [-25, 85], comfort: [0, 60] } },
}

/**
 * How much of its spread range a finger keeps with its MCP flexed. Latz et al.'s envelope stays near full width
 * to about a third of flexion and then tapers to a point (their Fig. 3, one subject, read off: 35° and 85°
 * are approximate).
 */
export function spreadScale(mcpFlexDeg: number): number {
  const { plateau, end, floor, drop } = SPREAD_TAPER
  const t = (Math.max(0, mcpFlexDeg) - plateau) / (end - plateau)
  return t <= 0 ? 1 : Math.max(floor, 1 - drop * Math.min(1, t))
}
/** The shape of `spreadScale`: full width to `plateau`° of MCP flexion, tapering by `drop` to `end`°, never below `floor`. */
export const SPREAD_TAPER = { plateau: 35, end: 85, floor: 0.1, drop: 0.9 }

/**
 * Thumb, in the rig's own CMC axes (ik.ts): `across` turns the metacarpal about the thumb MCP's flexion axis,
 * across the palm towards the fingers (+) or away into radial abduction (−); `palmar` turns it about the pad's
 * axis, away from the palm's plane (palmar abduction, +) or back towards it (−). Ranges are Barakat et al.
 * (2013) and Serra López et al. (2021) converted with the model's measured rest position (metacarpal 25.5°
 * palmar and 14.4° radial of the index's): across ≈ 14 − radial abduction, palmar ≈ palmar abduction − 25.
 * Comfort is Ingram et al.'s (2008) daily-use mean ± 1 SD. The most across the palm is what opposition needs:
 * every one of Barakat et al.'s 100 hands reached Kapandji grade 9 (the thumb's pad on the little finger's
 * base), which on this model takes 50° (the converted AAOS flexion, +29°, rested on an unverified value and
 * left the thumb short of every finger's base).
 */
export const THUMB_LIMITS = {
  across: { hard: [-49, 50], comfort: [-20, 10] } as Range,
  palmar: { hard: [-35, 46], comfort: [-3, 17] } as Range,
  mcp: { hard: [-15, 70], comfort: [0, 45] } as Range,
  ip: { hard: [-20, 85], comfort: [-5, 60] } as Range,
}

/**
 * How much of Crisco et al.'s (2015) coupled CMC roll the thumb takes (ik.ts, thumbRoll): 1 is their 44-subject
 * screw-axis fit; Cooney (1981) and Goto et al. (2014) measured about a third as much (0.35).
 */
export const THUMB_ROLL_GAIN = 1

/**
 * Wrist relative to the forearm: extension is negative flexion. The envelope is an ellipse tilted along the
 * dart-thrower's path (radial extension to ulnar flexion), so extension with ulnar deviation and flexion with
 * radial deviation run out together (Crisco et al. 2011, about 27° of tilt). Playing keeps well inside it.
 */
export const WRIST_LIMITS = {
  flex: { hard: [-70, 80], comfort: [-35, 20] } as Range,
  /** Radial negative, ulnar positive. */
  deviation: { hard: [-20, 40], comfort: [-8, 20] } as Range,
  /** A well-trained player's look (sustained): extension ≤ 30°, flexion ≤ 20°, ulnar ≤ 15°, radial ≤ 10°. */
  playing: { flex: [-30, 20] as [number, number], deviation: [-10, 15] as [number, number] },
}

/** Forearm rotation from the palm-down playing position, degrees (+ pronation, turning the thumb side down). */
export const FOREARM_TWIST: Range = { hard: [-60, 15], comfort: [-25, 8] }

/** Clamps v into [lo, hi]. */
export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/** Zero inside the comfort range, rising quadratically to 1 at the hard limit. */
export function discomfort(v: number, r: Range): number {
  if (v < r.comfort[0]) return ((r.comfort[0] - v) / Math.max(1e-6, r.comfort[0] - r.hard[0])) ** 2
  if (v > r.comfort[1]) return ((v - r.comfort[1]) / Math.max(1e-6, r.hard[1] - r.comfort[1])) ** 2
  return 0
}

/**
 * DIP ≈ ⅔ PIP is the classic coupling (Rijpkema & Girard 1991), but real hands scatter 11–20° around it
 * (ElKoura & Singh 2003) and pianists keep the end joint fairly straight while the MCP does the work
 * (Furuya 2010; Goebl & Palmer 2013). Playing uses a lower ratio.
 */
export const DIP_PER_PIP = { relaxed: 0.66, playing: 0.4 }

/**
 * How much a free finger's MCP moves with a striking finger's MCP in expert playing: the regression gains of
 * Furuya, Flanders & Soechting (2011, J Neurophysiol 106:2849, Fig. 11; five prize-winning pianists), read off
 * to about ±0.05. Rows strike, columns follow. No dead zone: van den Noort's "independent range" is a 5°
 * detection threshold, not zero motion. These fits explain little of the free fingers' motion (r² 0.1–0.6);
 * most of it is preparing for the coming fingering.
 */
export const ENSLAVING: Record<Finger, Partial<Record<Finger, number>>> = {
  1: {},
  2: { 3: 0.33, 4: -0.07, 5: -0.1 },
  3: { 2: 0.4, 4: 0.52, 5: 0.07 },
  4: { 2: -0.13, 3: 0.2, 5: 0.25 },
  5: { 2: 0, 3: 0.15, 4: 0.85 },
}

/**
 * Posture of a finger on a white key, moderately curved and played from the MCP (degrees), and the relaxed
 * posture of a finger hovering over the keys.
 */
export const KEY_POSTURE: Record<2 | 3 | 4 | 5, { mcp: number; pip: number; dip: number }> = {
  2: { mcp: 25, pip: 45, dip: 12 },
  3: { mcp: 22, pip: 50, dip: 12 },
  4: { mcp: 25, pip: 45, dip: 12 },
  5: { mcp: 30, pip: 32, dip: 8 },
}
export const HOVER_POSTURE: Record<2 | 3 | 4 | 5, { mcp: number; pip: number; dip: number; spread: number }> = {
  2: { mcp: 22, pip: 40, dip: 18, spread: -3 },
  3: { mcp: 22, pip: 44, dip: 20, spread: 0 },
  4: { mcp: 24, pip: 42, dip: 20, spread: 3 },
  5: { mcp: 22, pip: 34, dip: 16, spread: 7 },
}
