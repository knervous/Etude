import { useEffect, useRef, useState } from 'react'
import type { MeshStandardMaterial } from 'three'
import handUrl from '../../public/hand.glb?url'
import { BakeStore, BAKE_CHUNK, BAKE_STEP, poseSize, readPose, rigData, writePose } from '../hands/bake'
import { bakePool, type FromPool, type ToPool } from '../hands/bakePool'
import { poseHand } from '../hands/pose'
import { keyCenter, KEYS } from '../hands/keyboard'
import { planPerformance, sampleHand, type HandFrame, type PerformancePlan } from '../hands/motion'
import { handScale, measureProfile, type HandProfile } from '../hands/profile'
import { applySize, loadHands, type HandRig, type Side } from '../hands/rig'
import { specFor } from '../hands/spec'
import { pinsFor, pinsVersion, type ShownFinger } from '../hands/pins'
import type { Finger } from '../hands/rig'
import { HandsScene } from '../hands/scene'
import { handOf } from '../score/build'
import { glyphOf, type Score } from '../score/types'
import type { Prefs, Session } from '../session'
import { KeyboardToggles } from './Layout'
import { attachNotePointer } from './notePointer'
import { BAKED_SKIN, SKIN } from './skin'

const HELD = { match: '#22c55e', wrong: '#ef4444', ignored: '#94a3b8' } as const
/** The next keys (with the targets setting), the stuck hint, and accompaniment in the keys-only view. */
const NEXT = { right: '#5b8def', left: '#b07cf7', single: '#38bdf8' } as const
const HINT = '#f59e0b'
const OTHER = '#9aa6b8'


/** How long the hands ease from one source of poses to another (ms). */
const EASE = 160

let rigs: Promise<Record<Side, HandRig>> | null = null

const scoreIds = new WeakMap<Score, number>()
let lastScoreId = 0
const idOf = (score: Score) => {
  if (!scoreIds.has(score)) scoreIds.set(score, ++lastScoreId)
  return scoreIds.get(score)!
}

/** Fingers to show on the staff, per engraved note (the first pass of a repeat), with the playable alternatives. */
function shownFingering(score: Score, plan: PerformancePlan, pins: ReadonlyMap<string, Finger>): Map<string, ShownFinger> {
  const out = new Map<string, ShownFinger>()
  const conflicts = new Set(plan.conflicts)
  for (const n of score.notes) {
    const finger = plan.fingering.get(n.id)
    const glyph = glyphOf(n.id)
    if (!finger || out.has(glyph)) continue
    const list = plan.candidates.get(n.id) ?? []
    const choices = list.map((c) => c.finger)
    if (!choices.includes(finger)) choices.unshift(finger)
    // Good alternatives: within 3 points of the best (about one rule broken).
    const good = Math.max(1, list.filter((c) => c.regret <= 3).length)
    const user = pins.get(n.id)
    const pinned = user ?? (n.finger as Finger | undefined)
    const conflict = conflicts.has(n.id) && pinned && pinned !== finger ? { finger: pinned, from: user ? 'user' as const : 'printed' as const } : undefined
    out.set(glyph, { finger, source: plan.source.get(n.id) ?? 'suggested', choices, good, ...(conflict ? { conflict } : {}) })
  }
  return out
}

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

/**
 * The keys-only view: the piece's range in whole octaves (at least three), widened to suit the pane's shape
 * so the keyboard fills it, up to all 88 keys.
 */
function keysFraming(score: Score, aspect: number): [number, number] {
  let lo = Math.max(KEYS.lowest, Math.floor((score.minPitch - 1) / 12) * 12)
  let hi = Math.min(KEYS.highest, Math.ceil((score.maxPitch + 2) / 12) * 12 - 1)
  while (hi - lo < 35 && (lo > KEYS.lowest || hi < KEYS.highest)) {
    if (lo > KEYS.lowest) lo -= 12
    if (hi - lo < 35 && hi < KEYS.highest) hi += 12
  }
  const first = keyCenter(KEYS.lowest) - KEYS.whitePitch / 2
  const last = keyCenter(KEYS.highest) + KEYS.whitePitch / 2
  let x0 = Math.max(first, keyCenter(lo) - KEYS.whitePitch / 2)
  let x1 = Math.min(last, keyCenter(hi) + KEYS.whitePitch / 2)
  // From 58° up, the framed 120 mm of key and its front edge look about 125 mm deep.
  const want = Math.min(last - first, aspect * 125)
  if (x1 - x0 < want) {
    const grow = (want - (x1 - x0)) / 2
    x0 -= grow
    x1 += grow
    if (x0 < first) [x0, x1] = [first, x1 + first - x0]
    if (x1 > last) [x0, x1] = [x0 - (x1 - last), last]
  }
  return [Math.round(Math.max(first, x0)), Math.round(Math.min(last, x1))]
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

/** A padlock, shut when the camera is held. */
const LockIcon = ({ shut }: { shut: boolean }) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
    <path d={shut ? 'M8 10.5V7a4 4 0 0 1 8 0v3.5' : 'M8 10.5V7a4 4 0 0 1 7.6-1.7'} />
  </svg>
)

const ResetIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" /><path d="M3 4.5V9h4.5" />
  </svg>
)

/**
 * The 3D keyboard, switched over it: notes falling onto the keys (always, as the piano roll), named as written and
 * lighting their keys as they sound; the hands playing the music; or, with neither, just the keyboard. All follow
 * the score position every frame unless the camera is locked; the camera can be turned and reset, and clicking or
 * tapping a key (or a falling note) plays it.
 */
export default function HandsView({ session, roll = false }: { session: Session; roll?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sceneRef = useRef<HandsScene | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** What the view is still getting ready, shown over it until the first frame and while the hands load. */
  const [busy, setBusy] = useState<string | null>('Setting up the 3D keyboard…')
  /** The hands being worked out (which finger plays each note, then their positions), in a corner: the view goes on meanwhile. */
  const [solving, setSolving] = useState<{ text: string; percent: number | null } | null>(null)
  const { prefs } = session
  const set = (patch: Partial<Prefs>) => session.setPrefs(patch)

  useEffect(() => {
    const canvas = canvasRef.current!
    const view = new HandsScene(canvas)
    sceneRef.current = view
    const unpoint = attachNotePointer(canvas.parentElement!, canvas, session, (x, y) => view.pickPitch(x, y))
    let hands: Record<Side, HandRig> | null = null
    let plan: { score: Score; part: number; tempo: number; size: string; pins: number; plan: PerformancePlan } | null = null
    // Baking: the plan asked of the worker (its key), the store its poses arrive in, the size its rigs were sent at,
    // and the chunks the page has asked it to bake next.
    const baker = bakePool()
    let asked = ''
    let store: BakeStore | null = null
    /** The store's plans so far (a first look, another about a moved playhead, the whole): which one a chunk is from. */
    let plans = 0
    let sentSize = ''
    let wanted = -Infinity
    const onBaked = (e: { data: FromPool }) => {
      const m = e.data
      if (m.type === 'planned' && m.key === asked && (pendingPlan || plan)) {
        // A long piece comes as a first look about the playhead, then the whole plan (bakePool.ts): the poses
        // baked from the first look stay until the whole plan's replace them.
        const first = !!pendingPlan
        plan = { ...(pendingPlan ?? plan!), plan: m.plan }
        if (first) {
          store = new BakeStore(m.key, m.size)
          plans = 0
        } else plans++
        pendingPlan = null
        lastKey = ''
        snap = first
        session.showFingering(shownFingering(plan.score, m.plan, pendingPins))
        dirty = true
      } else if (m.type === 'chunk' && store?.key === m.key) {
        store.add(m.side, m.chunk, m.data, plans)
        dirty = true
      } else if (m.type === 'progress' && m.key === asked) {
        progress = m
      }
    }
    baker?.addEventListener('message', onBaked)
    let pendingPlan: { score: Score; part: number; tempo: number; size: string; pins: number } | null = null
    let pendingPins: ReadonlyMap<string, Finger> = new Map()
    let profile: HandProfile | null = null
    let profileSize = ''
    let disposed = false
    let dirty = true
    let rendered = false
    let shownBusy: string | null = 'Setting up the 3D keyboard…'
    const say = (text: string | null) => {
      if (text === shownBusy) return
      shownBusy = text
      setBusy(text)
    }
    let progress: Extract<FromPool, { type: 'progress' }> | null = null
    let shownSolving = ''
    const status = (text: string | null, percent: number | null = null) => {
      const shown = `${text}|${percent}`
      if (shown === shownSolving) return
      shownSolving = shown
      setSolving(text ? { text, percent } : null)
    }
    // Choosing fingers blocks the page for a moment: wait two frames so the message is on screen first.
    let planWait = 0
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
    // Where the poses come from changes (a quick solve, then baked poses arriving; a first look's, then the whole
    // plan's): the hands ease from the pose drawn last over EASE ms instead of jumping. -1 is a quick solve.
    const eases: Partial<Record<Side, { source: number; t: number; at: number; from: Float32Array; last: Float32Array; now: Float32Array }>> = {}
    let lastKey = ''
    let snap = true
    // The span the camera was on when it was locked, and the one it is on.
    let locked: [number, number] | null = null
    let framed: [number, number] | null = null
    const draw = () => {
      const { score, engine } = session
      if (!score || !engine) return
      const p = session.prefs
      // The switches, followed as they change: falling notes, the hands, or just the keys.
      const notes = roll || p.falling
      const handsOn = p.showHands
      const keysOnly = !notes && !handsOn
      view.setRoll(notes)
      view.keysOnly = keysOnly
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
          // Small, medium and large hands differ in length and in breadth (spec.ts), not just in scale.
          const spec = specFor(size)
          if (hands.right.spec !== spec) for (const side of ['left', 'right'] as const) applySize(hands[side], spec)
          profile = measureProfile(hands.right, handScale())
          profileSize = size
        }
        if (baker && sentSize !== size) {
          baker.postMessage({ type: 'rigs', size, rigs: { left: rigData(hands.left), right: rigData(hands.right) } } satisfies ToPool)
          sentSize = size
        }
        const pinned = pinsVersion()
        const key = `${idOf(score)}|${session.partIndex}|${tempo}|${size}|${pinned}`
        if (baker && key !== asked && (!plan || plan.score !== score || plan.part !== session.partIndex || plan.tempo !== tempo || plan.size !== size || plan.pins !== pinned)) {
          // The worker plans; the page keeps drawing (the old plan, or the keyboard alone) until it answers.
          const chosen = pinsFor(session.piece?.id)
          const pins = new Map<string, Finger>()
          if (chosen.size) for (const n of score.notes) {
            const f = chosen.get(glyphOf(n.id))
            if (f) pins.set(n.id, f)
          }
          asked = key
          pendingPlan = { score, part: session.partIndex, tempo, size, pins: pinned }
          pendingPins = pins
          wanted = -Infinity
          baker.postMessage({ type: 'plan', key, score, part: session.partIndex, tempo, hand: size, pins, profile, from: t } satisfies ToPool)
        } else if (!baker && (!plan || plan.score !== score || plan.part !== session.partIndex || plan.tempo !== tempo || plan.size !== size || plan.pins !== pinned)) {
          if (planWait < 2) planWait++
          else {
            // The player's own fingers for this piece, from engraved notes to every pass through them.
            const chosen = pinsFor(session.piece?.id)
            const pins = new Map<string, Finger>()
            if (chosen.size) for (const n of score.notes) {
              const f = chosen.get(glyphOf(n.id))
              if (f) pins.set(n.id, f)
            }
            const made = planPerformance(score, session.partIndex, { tempo, profile, hand: size, pins })
            plan = { score, part: session.partIndex, tempo, size, pins: pinned, plan: made }
            planWait = 0
            lastKey = ''
            snap = true
            session.showFingering(shownFingering(score, made, pins))
          }
        }
      } else if (session.fingering) session.showFingering(null)
      if (rendered) say(!handsOn || error ? null : !hands ? 'Loading the hands…' : null)
      // The workers solve the positions ahead of the playhead; until they get there the hands are a quicker solve.
      // Until the whole plan is in, only the seconds about the playhead are planned: the hands are still being solved.
      const baking = progress?.key === asked && (!progress.whole || progress.done < progress.total) ? progress : null
      if (!handsOn || error || !hands) status(null)
      // A new plan (another tempo, size or choice of fingers) is worked out while the old one goes on playing.
      else if (planWait > 0 || pendingPlan) status('Choosing fingers')
      else if (baking) status('Solving finger positions', baking.whole ? Math.floor((100 * baking.done) / baking.total) : null)
      else status(null)
      const spans = [
        handsOn && plan ? handFraming(plan.plan, t, hiddenSide) : null,
        notes ? noteFraming(score, t, ahead, hidden) : null,
      ].filter((s): s is [number, number] => !!s)
      const resized = view.resize()
      let [x0, x1] = keysOnly ? keysFraming(score, canvas.clientWidth / Math.max(1, canvas.clientHeight))
        : spans.length ? widen([Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))]) : [keyCenter(48), keyCenter(84)]
      // Locked: the camera stays on what it showed, however the music moves.
      if (p.lockCamera) [x0, x1] = locked ??= framed ?? [x0, x1]
      else locked = null
      framed = [x0, x1]
      // The next keys: always with the targets setting, otherwise only as a hint once the player is stuck.
      const next = new Map<number, string>()
      const step = engine.currentStep()
      const shown = p.targets ? (step?.notes ?? []).filter((n) => !engine.results.has(n.id)) : engine.hint()
      for (const n of shown) if (!hidden.has(n.staff)) next.set(n.pitch, p.targets ? NEXT[handOf(score, n.staff) ?? 'single'] : HINT)
      view.frame(x0, x1, performance.now(), snap)
      snap = false
      const held = [...session.held].map(([pitch, j]) => `${pitch}${j[0]}`).join()
      const key = `${t.toFixed(1)}|${held}|${p.hands}|${x0}|${x1}|${handsOn}|${!!hands}|${p.seeThrough}|${p.skinTone}|${p.noteNames}|${p.keyLanes}|${p.rollSeconds}|${engine.results.size}|${[...next].join()}`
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
          if (!rig.root.visible || !track || !profile) {
            delete eases[side]
            continue
          }
          const frame = (frames[side] = sampleHand(track, t, frames[side]))
          const size = poseSize(rig)
          const ease = (eases[side] ??= { source: NaN, t: NaN, at: -Infinity, from: new Float32Array(size), last: new Float32Array(size), now: new Float32Array(size) })
          readPose(rig, ease.last, 0)
          // Baked if the workers have got this far; otherwise a quick solve now.
          const baked = !!store && store.pose(rig, side, t)
          if (!baked) poseHand(rig, track, t, frame, undefined, !!store)
          // The workers follow the playhead: they bake about it first, and look again where the plan is a first look.
          const chunk = Math.floor(Math.floor(t / BAKE_STEP) / BAKE_CHUNK)
          if (store && baker && chunk !== wanted) {
            wanted = chunk
            baker.postMessage({ type: 'want', key: store.key, t } satisfies ToPool)
          }
          const source = baked ? store!.planAt(side, t)! : -1
          const now = performance.now()
          // Only while time runs on: after a seek, the hands are simply where they are.
          if (source !== ease.source && Math.abs(t - ease.t) < 250 * tempo) {
            ease.from.set(ease.last)
            ease.at = now
          }
          ease.source = source
          ease.t = t
          const u = (now - ease.at) / EASE
          if (u < 1) {
            readPose(rig, ease.now, 0)
            writePose(rig, ease.from, 0, ease.now, 0, u * u * (3 - 2 * u))
            dirty = true
          }
          const material = rig.mesh.material as MeshStandardMaterial
          if (material.map) material.color.copy(BAKED_SKIN[p.skinTone] ?? BAKED_SKIN.neutral)
          else material.color.set(SKIN[p.skinTone] ?? SKIN.neutral)
          // See-through: the same hand at 50% opacity, drawn as one even layer over the keys.
          material.opacity = p.seeThrough ? 0.5 : 1
          if (material.transparent !== p.seeThrough) {
            // An opaque material's shader forces alpha to 1: switching needs a rebuild.
            material.transparent = p.seeThrough
            // Opaque hands fade the forearm out by dithering its vertex alpha; see-through ones blend it.
            material.alphaHash = !p.seeThrough && material.vertexColors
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
          // The marked pedal, just inside the left edge of the view.
          pedal: session.pedalOf(),
          pedalX: view.leftEdge() + 6,
        })
        // A note lights its key while it sounds; with no hands to press them, the keys go down by themselves.
        for (const [pitch, color] of sounding) {
          tint.set(pitch, color)
          if (!handsOn || !hands) depth.set(pitch, 1)
        }
      }
      if (keysOnly) {
        // Only the keyboard: what sounds goes down by itself, the player's own notes in their hand's colour
        // when listening, and the accompaniment in grey.
        const mine = new Set(engine.settings.mode === 'listen' ? [] : engine.settings.practise)
        for (const n of score.notes) {
          if (n.onMs > t) break
          if (n.onMs + n.durMs <= t || hidden.has(n.staff) || mine.has(n.staff)) continue
          depth.set(n.pitch, 1)
          tint.set(n.pitch, engine.settings.mode === 'listen' ? NEXT[handOf(score, n.staff) ?? 'single'] : OTHER)
        }
      }
      for (const [pitch, color] of next) if (!session.held.has(pitch)) tint.set(pitch, color)
      for (const [pitch, judgement] of session.held) {
        depth.set(pitch, 1)
        tint.set(pitch, HELD[judgement])
      }
      // The keys' lanes up the roll, lit as the keys are.
      view.highway?.paintLanes(notes && p.keyLanes ? tint : null)
      view.setKeys(depth, tint)
      view.render()
      rendered = true
    }
    const off = session.on('frame', draw)
    return () => {
      disposed = true
      baker?.removeEventListener('message', onBaked)
      off()
      unpoint()
      if (hands) for (const rig of Object.values(hands)) rig.root.removeFromParent()
      session.showFingering(null)
      view.dispose()
      sceneRef.current = null
    }
  }, [session, roll, error])

  return (
    <div className="hands-view">
      <canvas ref={canvasRef} />
      <div className="view3d-tools" role="toolbar" aria-label="3D view">
        <button type="button" onClick={() => sceneRef.current?.resetCamera()} title="Reset the camera (drag to turn it, scroll to zoom, right-drag to pan)" aria-label="Reset camera">
          <ResetIcon />
        </button>
        <button type="button" aria-pressed={prefs.lockCamera} onClick={() => set({ lockCamera: !prefs.lockCamera })}
          title={prefs.lockCamera ? 'Camera locked: it stays where it is while you play' : 'Lock the camera, so it stays where it is while you play'} aria-label="Lock camera">
          <LockIcon shut={prefs.lockCamera} />
        </button>
        <KeyboardToggles session={session} roll={roll} three />
      </div>
      {error && <div className="hands-error" role="alert">{error}</div>}
      {busy && !error && <div className="view3d-busy" role="status"><span><i aria-hidden />{busy}</span></div>}
      {solving && !busy && !error && (
        <div className="view3d-solving" role="status">
          <i aria-hidden />{solving.text}…{solving.percent !== null && <b aria-hidden>{solving.percent}%</b>}
        </div>
      )}
    </div>
  )
}
