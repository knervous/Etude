import { Quaternion, Vector3 } from 'three'
import { solveChain, type ChainData } from './chain'
import type { Finger } from './rig'

/**
 * Where a finger can put its fingertip, for the motion planner: the finger's own chain, measured from the model
 * in the playing posture (profile.ts) and solved exactly as the IK solves it (chain.ts), rather than a sphere
 * about the knuckle. What the joint ranges leave between the contact and a point is the miss.
 */
export interface ChainModel {
  /** Root joint (MCP; the thumb's CMC) in the hand's frame (right hand, wrist at the origin, yaw 0), mm. */
  root: [number, number, number]
  /** The root joint's rest frame in the hand's frame: its X, Y and Z axes, 3 numbers each. */
  basis: number[]
  /** The chain in mm (chain.ts, ChainData), plain numbers: each hinge's position, rest rotation (x y z w) and share. */
  hinges: Array<{ pos: [number, number, number]; rest: [number, number, number, number]; share: number }>
  skin: number[]
  soft: number
  pad: [number, number]
  curl: [number, number]
  flex: [number, number]
  spread: [number, number]
  spreadSign: number
  rollSign: number
  thumb: boolean
}

export type ChainModels = Record<Finger, ChainModel>

const live = new WeakMap<ChainModel, ChainData>()

function dataOf(m: ChainModel): ChainData {
  let d = live.get(m)
  if (!d) {
    d = {
      ...m,
      hinges: m.hinges.map((h) => ({ pos: new Vector3(...h.pos), rest: new Quaternion(...h.rest), share: h.share })),
    }
    live.set(m, d)
  }
  return d
}

const _t = new Vector3()
const _down = new Vector3()


/** Distance (mm) between a point in the hand's frame (right hand) and the nearest the finger's contact gets to it. */
export function reachMiss(m: ChainModel, x: number, y: number, z: number, octave = 0): number {
  const dx = x - m.root[0]
  const dy = y - m.root[1]
  const dz = z - m.root[2]
  const B = m.basis
  _t.set(dx * B[0] + dy * B[1] + dz * B[2], dx * B[3] + dy * B[4] + dz * B[5], dx * B[6] + dy * B[7] + dz * B[8])
  _down.set(-B[1], -B[4], -B[7])
  return solveChain(dataOf(m), _t, _down, octave).miss
}
