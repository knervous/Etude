import type { Judgement, Result } from '../practice/engine'
import type { PedalSpan, Score } from '../score/types'
import type { Prefs } from '../session'
import type { FromPool, ToPool } from './bakePool'
import type { ShownFinger } from './pins'
import type { Finger } from './rig'

/**
 * A request for the page's hand solvers (bakePool.ts), which run in workers the page starts: workers started from
 * a worker do not load everywhere. A plan names its score by id; the page sends its own copy on.
 */
export type PoolRequest = Exclude<ToPool, { type: 'plan' }> | (Omit<Extract<ToPool, { type: 'plan' }>, 'score'> & { scoreId: number })

/**
 * Messages between the page and the 3D view, which draws in a worker (view3d.worker.ts) so the page's main
 * thread stays free for MIDI: a note that arrives while a frame is being drawn would otherwise wait for it.
 * Where a browser cannot draw WebGL from a worker, the same view runs on the page (view3d.ts).
 */

/** Held keys: right, wrong, or not part of the practice. */
export const HELD: Record<Judgement, string> = { match: '#22c55e', wrong: '#ef4444', ignored: '#94a3b8' }
/** The next keys (with the targets setting), the stuck hint, and accompaniment in the keys-only view. */
export const NEXT = { right: '#5b8def', left: '#b07cf7', single: '#38bdf8' } as const
export const HINT = '#f59e0b'
export const OTHER = '#9aa6b8'

/** The settings the view draws from. */
export type ViewPrefs = Pick<Prefs, 'showHands' | 'hands' | 'handSize' | 'lockCamera' | 'seeThrough' | 'skinTone' | 'noteNames' | 'keyLanes' | 'rollSeconds'>

/** What the view needs from the session each frame: small, so posting it costs the page next to nothing. */
export interface FrameState {
  /** Score position, ms. */
  t: number
  /** Playback speed factor. */
  tempo: number
  /** Listening: everything plays and the player's own notes are coloured by hand. */
  listen: boolean
  part: number
  /** Falling notes (always in the roll view). */
  notes: boolean
  /** Staves whose notes are coloured as the player's in the roll. */
  practised: number[]
  /** Staves the player plays (empty when listening). */
  mine: number[]
  /** Keys the player is holding and how each was judged. */
  held: Array<[number, Judgement]>
  /** Keys to light as the next notes or as a hint, with their colours. */
  next: Array<[number, string]>
  prefs: ViewPrefs
}

/** A pointer, wheel or menu event over the view, in canvas pixels. */
export interface PointerData {
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'wheel' | 'contextmenu'
  pointerId: number
  pointerType: string
  isPrimary: boolean
  button: number
  buttons: number
  x: number
  y: number
  ctrlKey: boolean
  shiftKey: boolean
  metaKey: boolean
  altKey: boolean
  deltaX: number
  deltaY: number
  deltaMode: number
}

/** Page → view. `view` tells apart the views drawn by one worker. */
export type ToView = { view: number } & (
  /** `pool`: the page runs the hand solvers and passes their messages on (else the view plans by itself). */
  | { type: 'attach'; canvas: OffscreenCanvas | HTMLCanvasElement; w: number; h: number; dpr: number; pool: boolean }
  /** From the page's hand solvers. */
  | { type: 'pool'; msg: FromPool }
  | { type: 'detach' }
  | { type: 'size'; w: number; h: number; dpr: number }
  | { type: 'score'; id: number; score: Score }
  | { type: 'results'; all: Array<[string, Result]> }
  | { type: 'result'; id: string; result: Result | null }
  | { type: 'pedal'; spans: PedalSpan[] }
  /** The player's own fingers for the piece, by engraved note, and the version they were read at. */
  | { type: 'pins'; version: number; chosen: Map<string, Finger> }
  | { type: 'frame'; state: FrameState }
  | { type: 'pointer'; e: PointerData }
  | { type: 'resetCamera' }
)

/** View → page. */
export type FromView = { view: number } & (
  /** A key or falling note pressed or let go with the mouse or a finger: it plays as if played. */
  | { type: 'note'; pitch: number; on: boolean }
  /** Fingers to show on the staff (null hides them). */
  | { type: 'fingering'; shown: Map<string, ShownFinger> | null }
  /** What the view is still getting ready, shown over it. */
  | { type: 'busy'; text: string | null }
  /** The hands being worked out, in a corner. */
  | { type: 'solving'; text: string | null; percent: number | null }
  | { type: 'error'; text: string }
  | { type: 'cursor'; cursor: string }
  /** For the page's hand solvers. */
  | { type: 'pool'; msg: PoolRequest }
  /** This browser cannot draw WebGL here: the page runs the view itself instead. */
  | { type: 'unsupported' }
)
