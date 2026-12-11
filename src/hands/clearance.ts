import { insideKey, keysAt, KEYS } from './keyboard'
import type { Finger, HandRig } from './rig'

/** Which keys are down (0–1) and which key each finger is playing, for keeping fingers clear of the others. */
export interface KeyState {
  down: ReadonlyMap<number, number>
  own: Partial<Record<Finger, number>>
}

/** Each segment's bounding sphere in its bone's frame: centre x y z and radius. */
const spheres = new WeakMap<Float32Array, Float64Array>()

function sphereOf(pts: Float32Array): Float64Array {
  let s = spheres.get(pts)
  if (s) return s
  const n = pts.length / 3
  let cx = 0
  let cy = 0
  let cz = 0
  for (let i = 0; i < pts.length; i += 3) {
    cx += pts[i]
    cy += pts[i + 1]
    cz += pts[i + 2]
  }
  cx /= n
  cy /= n
  cz /= n
  let r = 0
  for (let i = 0; i < pts.length; i += 3) r = Math.max(r, Math.hypot(pts[i] - cx, pts[i + 1] - cy, pts[i + 2] - cz))
  spheres.set(pts, (s = Float64Array.of(cx, cy, cz, r * 1.0001)))
  return s
}

/**
 * How deep (mm) any part of a finger sits inside a key it is not playing: its segments' outsides (rig.ts,
 * bodySkin) against every key below them, pressed or not. A finger may rest on its own key; its body must keep
 * out of the others (the design's "clearance from keys that aren't being played"). Needs world matrices. A
 * segment wholly above the black keys' tops is skipped.
 */
export function bodyClearance(rig: HandRig, f: Finger, keys: KeyState): number {
  const own = keys.own[f]
  const top = KEYS.blackHeight
  let worst = 0
  for (const { bone, pts } of rig.bodySkin[f]) {
    // Bone matrices are affine: world = M · (x, y, z, 1), column-major.
    const e = rig.bones.get(bone)!.matrixWorld.elements
    const s = sphereOf(pts)
    if (e[1] * s[0] + e[5] * s[1] + e[9] * s[2] + e[13] - s[3] * Math.sqrt(e[1] * e[1] + e[5] * e[5] + e[9] * e[9]) >= top) continue
    for (let i = 0; i < pts.length; i += 3) {
      const px = pts[i]
      const py = pts[i + 1]
      const pz = pts[i + 2]
      const y = e[1] * px + e[5] * py + e[9] * pz + e[13]
      if (y >= top) continue
      const x = e[0] * px + e[4] * py + e[8] * pz + e[12]
      const z = e[2] * px + e[6] * py + e[10] * pz + e[14]
      for (const pitch of keysAt(x)) {
        if (pitch === own) continue
        const d = insideKey(pitch, keys.down.get(pitch) ?? 0, x, y, z)
        if (d > worst) worst = d
      }
    }
  }
  return worst
}
