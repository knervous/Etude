import { useEffect, useRef, useState } from 'react'
import { Vector3, type MeshStandardMaterial } from 'three'
import handUrl from '../../public/hand.glb?url'
import { solveFinger } from '../hands/ik'
import { keyCenter, KEYS } from '../hands/keyboard'
import { planPerformance, sampleHand, type HandFrame, type PerformancePlan } from '../hands/motion'
import { handScale, measureProfile, type HandProfile } from '../hands/profile'
import { loadHands, type Finger, type HandRig, type Side } from '../hands/rig'
import { HandsScene, placeHand } from '../hands/scene'
import { handOf } from '../score/build'
import type { Score } from '../score/types'
import type { Prefs, Session } from '../session'
import { SKIN } from './skin'

const FINGERS: Finger[] = [1, 2, 3, 4, 5]
const HELD = { match: '#22c55e', wrong: '#ef4444', ignored: '#94a3b8' } as const

let rigs: Promise<Record<Side, HandRig>> | null = null
/** Wrist to middle fingertip, mm, near the means for women and men (181 and 193 mm, ANSUR II 2012) and between. */
const HAND_LENGTH = { small: 170, medium: 185, large: 200 } as const

/**
 * The part of the keyboard to show at score time t: where the hands are and where they go in the next
 * few seconds, with room for the fingers either side.
 */
function handFraming(plan: PerformancePlan, t: number, hiddenSide: Side | null): [number, number] | null {
  let lo = Infinity
  let hi = -Infinity
  for (const side of ['left', 'right'] as const) {
    const track = plan.hands[side]
    if (!track || side === hiddenSide) continue
    const ahead = t + 2500 * track.tempo
    const behind = t - 600 * track.tempo
    for (let i = 0; i < track.positions.length; i++) {
      const p = track.positions[i]
      if (p.from > ahead) break
      const next = track.positions[i + 1]
      if (next && next.leave < behind) continue
      lo = Math.min(lo, p.wrist.x - 100)
      hi = Math.max(hi, p.wrist.x + 100)
    }
  }
  return Number.isFinite(lo) ? [lo, hi] : null
}

/** The keys the falling notes reach in the lane's time window. */
function noteFraming(score: Score, t: number, ahead: number, hidden: ReadonlySet<number>): [number, number] | null {
  let lo = Infinity
  let hi = -Infinity
  for (const n of score.notes) {
    if (n.onMs > t + ahead) break
    if (n.onMs + n.durMs < t - 300 || hidden.has(n.staff)) continue
    lo = Math.min(lo, keyCenter(n.pitch) - 40)
    hi = Math.max(hi, keyCenter(n.pitch) + 40)
  }
  return Number.isFinite(lo) ? [lo, hi] : null
}

/** At least two octaves wide, centred on what is shown. */
function widen([lo, hi]: [number, number]): [number, number] {
  const min = 2 * 7 * KEYS.whitePitch
  if (hi - lo < min) {
    const c = (lo + hi) / 2
    return [Math.round(c - min / 2), Math.round(c + min / 2)]
  }
  return [Math.round(lo), Math.round(hi)]
}

const ResetIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" /><path d="M3 4.5V9h4.5" />
  </svg>
)

/**
 * The 3D keyboard. With `notes` it is the roll: notes fall onto the keys, named as written, and light their
 * keys as they sound, optionally with the hands playing them. Without, it is the hands view. Both follow the
 * score position every frame, and the camera can be turned and reset.
 */
export default function HandsView({ session, notes = false }: { session: Session; notes?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sceneRef = useRef<HandsScene | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { prefs } = session
  const showHands = !notes || prefs.rollHands
  const set = (patch: Partial<Prefs>) => session.setPrefs(patch)

  useEffect(() => {
    const canvas = canvasRef.current!
    const view = new HandsScene(canvas)
    sceneRef.current = view
    view.setRoll(notes)
    let hands: Record<Side, HandRig> | null = null
    let plan: { score: Score; part: number; tempo: number; size: string; plan: PerformancePlan } | null = null
    let profile: HandProfile | null = null
    let profileSize = ''
    let disposed = false
    let dirty = true
    view.controls.addEventListener('change', () => {
      dirty = true
    })
    const load = () => {
      if (hands || error) return
      rigs ??= loadHands(handUrl)
      rigs.then((loaded) => {
        if (disposed || hands) return
        hands = loaded
        view.setHands(loaded)
        dirty = true
      }).catch((e: Error) => {
        rigs = null
        setError(`Hand model unavailable: ${e.message}`)
      })
    }

    const frames: Partial<Record<Side, HandFrame>> = {}
    const tip = new Vector3()
    let lastKey = ''
    let snap = true
    const draw = () => {
      const { score, engine } = session
      if (!score || !engine) return
      const p = session.prefs
      const handsOn = !notes || p.rollHands
      if (handsOn) load()
      const part = score.parts[session.partIndex]
      // One hand practised: the other hand and its notes are not shown at all.
      const two = part?.staves.length === 2
      const hiddenSide: Side | null = two && p.hands !== 'both' ? (p.hands === 'right' ? 'left' : 'right') : null
      const hidden = new Set<number>(two && hiddenSide ? [part!.staves[hiddenSide === 'right' ? 0 : 1]] : [])
      const tempo = engine.settings.tempo
      const t = engine.position
      const ahead = p.rollSeconds * 1000 * tempo

      if (handsOn && hands) {
        const size = p.handSize
        if (!profile || profileSize !== size) {
          profile = measureProfile(hands.right, handScale(hands.right, HAND_LENGTH[size]))
          profileSize = size
        }
        if (!plan || plan.score !== score || plan.part !== session.partIndex || plan.tempo !== tempo || plan.size !== size) {
          plan = { score, part: session.partIndex, tempo, size, plan: planPerformance(score, session.partIndex, { tempo, profile, hand: size }) }
          lastKey = ''
          snap = true
        }
      }
      const spans = [
        handsOn && plan ? handFraming(plan.plan, t, hiddenSide) : null,
        notes ? noteFraming(score, t, ahead, hidden) : null,
      ].filter((s): s is [number, number] => !!s)
      const [x0, x1] = spans.length ? widen([Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))]) : [keyCenter(48), keyCenter(84)]
      const resized = view.resize()
      view.frame(x0, x1, performance.now(), snap)
      snap = false
      const held = [...session.held].map(([pitch, j]) => `${pitch}${j[0]}`).join()
      const key = `${t.toFixed(1)}|${held}|${p.hands}|${x0}|${x1}|${handsOn}|${!!hands}|${p.seeThrough}|${p.skinTone}|${p.noteNames}|${p.rollSeconds}|${engine.results.size}`
      if (!resized && !dirty && !view.gliding && key === lastKey) return
      lastKey = key
      dirty = false

      const depth = new Map<number, number>()
      const tint = new Map<number, string>()
      if (hands) {
        for (const side of ['left', 'right'] as const) {
          const rig = hands[side]
          const track = plan?.plan.hands[side]
          rig.root.visible = handsOn && !!track && !!profile && side !== hiddenSide
          if (!rig.root.visible || !track || !profile) continue
          const frame = (frames[side] = sampleHand(track, t, frames[side]))
          placeHand(rig, frame.wrist, profile.scale)
          for (const f of FINGERS) solveFinger(rig, f, tip.set(frame.tips[f].x, frame.tips[f].y, frame.tips[f].z))
          const material = rig.mesh.material as MeshStandardMaterial
          material.color.set(SKIN[p.skinTone] ?? SKIN.neutral)
          // See-through: the same hand at 50% opacity, drawn as one even layer over the keys.
          material.opacity = p.seeThrough ? 0.5 : 1
          if (material.transparent !== p.seeThrough) {
            // An opaque material's shader forces alpha to 1: switching needs a rebuild.
            material.transparent = p.seeThrough
            material.needsUpdate = true
          }
          rig.depthMesh.visible = p.seeThrough
          rig.mesh.renderOrder = p.seeThrough ? 11 : 0
          for (const d of frame.down) depth.set(d.pitch, Math.max(depth.get(d.pitch) ?? 0, d.depth))
        }
      }
      if (view.highway) {
        const sounding = view.highway.update({
          t,
          ahead,
          score,
          practised: new Set(engine.settings.mode === 'listen' ? score.staves : session.practiseStaves()),
          hidden,
          results: engine.results,
          handOf: (staff) => handOf(score, staff),
          labels: p.noteNames,
          // About 24 px (14 px of text) whatever the distance: scale = px · 2 tan(fov/2) / canvas height.
          labelScale: (24 * 2 * Math.tan((view.camera.fov * Math.PI) / 360)) / Math.max(1, canvas.clientHeight),
        })
        // A note lights its key while it sounds; with no hands to press them, the keys go down by themselves.
        for (const [pitch, color] of sounding) {
          tint.set(pitch, color)
          if (!handsOn || !hands) depth.set(pitch, 1)
        }
      }
      for (const [pitch, judgement] of session.held) {
        depth.set(pitch, 1)
        tint.set(pitch, HELD[judgement])
      }
      view.setKeys(depth, tint)
      view.render()
    }
    const off = session.on('frame', draw)
    return () => {
      disposed = true
      off()
      if (hands) for (const rig of Object.values(hands)) rig.root.removeFromParent()
      view.dispose()
      sceneRef.current = null
    }
  }, [session, notes, error])

  return (
    <div className="hands-view">
      <canvas ref={canvasRef} />
      <div className="view3d-tools" role="toolbar" aria-label="3D view">
        <button type="button" onClick={() => sceneRef.current?.resetCamera()} title="Reset the camera (drag to turn it, scroll to zoom, right-drag to pan)" aria-label="Reset camera">
          <ResetIcon />
        </button>
        {notes && (
          <button type="button" aria-pressed={prefs.rollHands} onClick={() => set({ rollHands: !prefs.rollHands })} title="Show the hands playing the notes">Hands</button>
        )}
        {notes && (
          <button type="button" aria-pressed={prefs.noteNames} onClick={() => set({ noteNames: !prefs.noteNames })} title="Show each note's name">Names</button>
        )}
        {showHands && (
          <button type="button" aria-pressed={prefs.seeThrough} onClick={() => set({ seeThrough: !prefs.seeThrough })} title="Draw the hands half transparent, to see the keys under them">See-through</button>
        )}
      </div>
      {error && <div className="hands-error" role="alert">{error}</div>}
      {showHands && (
        <a className="hands-credit" href="https://skfb.ly/pGyDE" target="_blank" rel="noreferrer"
          title="“Anatomically Accurate Rigged Hand Model for XR” by Do_Neuroscience, licensed under CC BY-NC 4.0">
          Hand model: Do_Neuroscience · CC BY-NC 4.0
        </a>
      )}
    </div>
  )
}
