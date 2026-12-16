import { EventDispatcher, type MeshStandardMaterial } from 'three'
import handUrl from '../../public/hand.glb?url'
import type { Result } from '../practice/engine'
import { handOf, otherStaves, singleHand } from '../score/build'
import { glyphOf, type PedalSpan, type Score } from '../score/types'
import { BAKED_SKIN, SKIN } from '../ui/skin'
import { BakeStore, BAKE_CHUNK, BAKE_STEP, poseSize, readPose, rigData, writePose } from './bake'
import { bakePool, type FromPool, type ToPool } from './bakePool'
import { initKernel } from './kernel'
import { keyCenter, KEYS } from './keyboard'
import { planPerformance, sampleHand, type HandFrame, type PerformancePlan } from './motion'
import type { ShownFinger } from './pins'
import { poseHand } from './pose'
import { handScale, measureProfile, type HandProfile } from './profile'
import { applySize, loadHands, type Finger, type HandRig, type Side } from './rig'
import { HandsScene } from './scene'
import { specFor } from './spec'
import { HELD, NEXT, OTHER, type FrameState, type FromView, type PointerData, type PoolRequest, type ToView } from './view3dProtocol'

/** How long the hands ease from one source of poses to another (ms). */
const EASE = 160

/** The hand model, loaded once for every view this worker (or page) draws. */
let rigs: Promise<Record<Side, HandRig>> | null = null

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

/**
 * What the camera controls listen to, standing in for the canvas when the view draws in a worker: the page
 * forwards its pointer events here (OrbitControls listens on the element and on its document).
 */
class ControlsTarget extends EventDispatcher<Record<string, object>> {
  clientWidth = 0
  clientHeight = 0
  readonly ownerDocument = new EventDispatcher<Record<string, object>>()
  readonly style: { cursor: string; touchAction: string }

  constructor(onCursor: (cursor: string) => void) {
    super()
    let cursor = ''
    this.style = {
      get cursor() {
        return cursor
      },
      set cursor(value: string) {
        if (value === cursor) return
        cursor = value
        onCursor(value)
      },
      touchAction: '',
    }
  }

  getBoundingClientRect() {
    const width = this.clientWidth
    const height = this.clientHeight
    return { left: 0, top: 0, x: 0, y: 0, width, height, right: width, bottom: height }
  }

  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  focus(): void {}
}

/** A forwarded event as the camera controls read it. */
function controlsEvent(e: PointerData): object {
  return {
    type: e.type, pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary, button: e.button, buttons: e.buttons,
    clientX: e.x, clientY: e.y, pageX: e.x, pageY: e.y, offsetX: e.x, offsetY: e.y,
    ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, metaKey: e.metaKey, altKey: e.altKey,
    deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode,
    preventDefault() {}, stopPropagation() {},
  }
}

type Post = (msg: FromView) => void

type PoolListener = (e: { data: FromPool }) => void

/** The hand solvers as a view uses them: the pool itself (bakePool.ts), or the page's, reached through it. */
interface Baker {
  postMessage(msg: ToPool): void
  addEventListener(type: 'message', fn: PoolListener): void
  removeEventListener(type: 'message', fn: PoolListener): void
}

/** The page's hand solvers, seen from the worker: requests go to the page and their messages come back. */
class PageBaker implements Baker {
  private readonly listeners = new Set<PoolListener>()
  private readonly send: (msg: PoolRequest) => void
  private readonly scoreId: () => number

  constructor(send: (msg: PoolRequest) => void, scoreId: () => number) {
    this.send = send
    this.scoreId = scoreId
  }

  postMessage(msg: ToPool): void {
    if (msg.type !== 'plan') return this.send(msg)
    // The page has the score already: a plan names it, rather than copy it through the page's thread twice.
    const { score: _, ...rest } = msg
    this.send({ ...rest, scoreId: this.scoreId() })
  }

  addEventListener(_type: 'message', fn: PoolListener): void {
    this.listeners.add(fn)
  }

  removeEventListener(_type: 'message', fn: PoolListener): void {
    this.listeners.delete(fn)
  }

  deliver(msg: FromPool): void {
    for (const fn of this.listeners) fn({ data: msg })
  }
}

/** One 3D view: the keyboard, the falling notes and the hands, drawn from the frames the page sends. */
class View {
  private readonly scene: HandsScene
  private readonly target: ControlsTarget
  private readonly size = { w: 0, h: 0 }
  private resized = true
  private state: FrameState | null = null
  private score: Score | null = null
  private scoreId = 0
  private results = new Map<string, Result>()
  /** Bumped with every change to the results, which can overwrite one another. */
  private resultsVersion = 0
  private pedal: PedalSpan[] = []
  private pins: { version: number; chosen: Map<string, Finger> } = { version: 0, chosen: new Map() }
  private hands: Record<Side, HandRig> | null = null
  private failed = false
  private disposed = false

  // The plan and its baking: the plan asked of the workers (its key), the store its poses arrive in, the size
  // its rigs were sent at, and the chunks asked for next.
  private readonly baker: Baker | null
  private plan: { score: Score; part: number; tempo: number; size: string; pins: number; single?: Side; plan: PerformancePlan } | null = null
  private pendingPlan: { score: Score; part: number; tempo: number; size: string; pins: number; single?: Side } | null = null
  private pendingPins: ReadonlyMap<string, Finger> = new Map()
  private asked = ''
  private store: BakeStore | null = null
  /** The store's plans so far (a first look, another about a moved playhead, the whole): which one a chunk is from. */
  private plans = 0
  private sentSize = ''
  private wanted = -Infinity
  private progress: Extract<FromPool, { type: 'progress' }> | null = null
  private profile: HandProfile | null = null
  private profileSize = ''
  /** Choosing fingers without the workers blocks the view for a moment: wait two frames so its message shows first. */
  private planWait = 0
  private fingersShown = false

  private dirty = true
  private rendered = false
  private shownBusy: string | null = 'Setting up the 3D keyboard…'
  private shownSolving = ''
  private readonly frames: Partial<Record<Side, HandFrame>> = {}
  // Where the poses come from changes (a quick solve, then baked poses arriving; a first look's, then the whole
  // plan's): the hands ease from the pose drawn last over EASE ms instead of jumping. -1 is a quick solve.
  private readonly eases: Partial<Record<Side, { source: number; t: number; at: number; from: Float32Array; last: Float32Array; now: Float32Array }>> = {}
  private lastKey = ''
  private snap = true
  // The span the camera was on when it was locked, and the one it is on.
  private locked: [number, number] | null = null
  private framed: [number, number] | null = null
  /** Pointers holding a key down, and the key. */
  private readonly pointers = new Map<number, number>()

  private readonly onBaked = (e: { data: FromPool }) => {
    const m = e.data
    if (m.type === 'planned' && m.key === this.asked && (this.pendingPlan || this.plan)) {
      // A long piece comes as a first look about the playhead, then the whole plan (bakePool.ts): the poses
      // baked from the first look stay until the whole plan's replace them.
      const first = !!this.pendingPlan
      this.plan = { ...(this.pendingPlan ?? this.plan!), plan: m.plan }
      if (first) {
        this.store = new BakeStore(m.key, m.size)
        this.plans = 0
      } else this.plans++
      this.pendingPlan = null
      this.lastKey = ''
      this.snap = first
      this.showFingers(shownFingering(this.plan.score, m.plan, this.pendingPins))
      this.dirty = true
    } else if (m.type === 'chunk' && this.store?.key === m.key) {
      this.store.add(m.side, m.chunk, m.data, this.plans)
      this.dirty = true
    } else if (m.type === 'progress' && m.key === this.asked) {
      this.progress = m
    }
  }

  private readonly id: number
  private readonly post: Post

  constructor(id: number, canvas: HTMLCanvasElement | OffscreenCanvas, post: Post, baker: Baker | 'relay' | null) {
    this.id = id
    this.post = post
    this.baker = baker === 'relay' ? new PageBaker((msg) => post({ view: id, type: 'pool', msg }), () => this.scoreId) : baker
    this.target = new ControlsTarget((cursor) => post({ view: id, type: 'cursor', cursor }))
    // On the page the controls could listen to the canvas itself, but the page forwards its events the same way
    // wherever the view draws, so it behaves alike in both.
    this.scene = new HandsScene(canvas, this.target as unknown as HTMLElement)
    this.scene.controls.addEventListener('change', () => {
      this.dirty = true
    })
    this.baker?.addEventListener('message', this.onBaked)
  }

  setSize(w: number, h: number, dpr: number): void {
    this.size.w = w
    this.size.h = h
    this.target.clientWidth = w
    this.target.clientHeight = h
    if (this.scene.setSize(w, h, dpr)) this.resized = true
  }

  handle(msg: ToView): void {
    switch (msg.type) {
      case 'size':
        this.setSize(msg.w, msg.h, msg.dpr)
        break
      case 'score':
        this.score = msg.score
        this.scoreId = msg.id
        this.dirty = true
        break
      case 'results':
        this.results = new Map(msg.all)
        this.resultsVersion++
        break
      case 'result':
        if (msg.result) this.results.set(msg.id, msg.result)
        else this.results.delete(msg.id)
        this.resultsVersion++
        break
      case 'pedal':
        this.pedal = msg.spans
        this.dirty = true
        break
      case 'pins':
        this.pins = { version: msg.version, chosen: msg.chosen }
        break
      case 'frame':
        this.state = msg.state
        break
      case 'pointer':
        this.pointer(msg.e)
        break
      case 'resetCamera':
        this.scene.resetCamera()
        this.dirty = true
        break
      case 'pool':
        if (this.baker instanceof PageBaker) this.baker.deliver(msg.msg)
        break
    }
  }

  /** A press on a key (or a falling note) plays it; anything else turns, pans or zooms the camera. */
  private pointer(e: PointerData): void {
    const id = e.pointerId
    if (e.type === 'pointerdown') {
      const pitch = e.button === 0 ? this.scene.pickPitch(e.x, e.y) : null
      if (pitch !== null) this.press(id, pitch)
      else this.target.dispatchEvent(controlsEvent(e) as never)
    } else if (e.type === 'pointermove') {
      if (this.pointers.has(id)) {
        // Sliding along the keys plays each key it crosses.
        const pitch = this.scene.pickPitch(e.x, e.y)
        if (pitch !== null && pitch !== this.pointers.get(id)) {
          this.release(id)
          this.press(id, pitch)
        }
      } else this.target.ownerDocument.dispatchEvent(controlsEvent(e) as never)
    } else if (e.type === 'pointerup' || e.type === 'pointercancel') {
      if (this.pointers.has(id)) this.release(id)
      else if (e.type === 'pointerup') this.target.ownerDocument.dispatchEvent(controlsEvent(e) as never)
      else this.target.dispatchEvent(controlsEvent(e) as never)
    } else {
      this.target.dispatchEvent(controlsEvent(e) as never)
    }
  }

  private sounding(pitch: number): boolean {
    for (const p of this.pointers.values()) if (p === pitch) return true
    return false
  }

  /** Each pointer holds one note while it is down, so several fingers play a chord. */
  private press(id: number, pitch: number): void {
    const already = this.sounding(pitch)
    this.pointers.set(id, pitch)
    if (!already) this.post({ view: this.id, type: 'note', pitch, on: true })
  }

  private release(id: number): void {
    const pitch = this.pointers.get(id)
    if (pitch === undefined) return
    this.pointers.delete(id)
    if (!this.sounding(pitch)) this.post({ view: this.id, type: 'note', pitch, on: false })
  }

  private say(text: string | null): void {
    if (text === this.shownBusy) return
    this.shownBusy = text
    this.post({ view: this.id, type: 'busy', text })
  }

  private status(text: string | null, percent: number | null = null): void {
    const shown = `${text}|${percent}`
    if (shown === this.shownSolving) return
    this.shownSolving = shown
    this.post({ view: this.id, type: 'solving', text, percent })
  }

  private showFingers(shown: Map<string, ShownFinger> | null): void {
    this.fingersShown = !!shown
    this.post({ view: this.id, type: 'fingering', shown })
  }

  private fail(text: string): void {
    if (this.failed) return
    this.failed = true
    this.post({ view: this.id, type: 'error', text })
  }

  private load(): void {
    if (this.hands || this.failed) return
    rigs ??= loadHands(handUrl)
    rigs.then((loaded) => {
      if (this.disposed || this.hands) return
      this.hands = loaded
      this.scene.setHands(loaded)
      this.dirty = true
    }).catch((e: Error) => {
      rigs = null
      this.fail(`Can’t load the 3D hands (${e.message})`)
    })
  }

  /** Draws the latest frame, if anything in it changed. */
  draw(): void {
    const { score, state, scene: view } = this
    if (!score || !state || this.disposed) return
    const p = state.prefs
    // The switches, followed as they change: falling notes, the hands, or just the keys.
    const notes = state.notes
    const handsOn = p.showHands
    const keysOnly = !notes && !handsOn
    view.setRoll(notes)
    view.keysOnly = keysOnly
    if (handsOn) this.load()
    const part = score.parts[state.part]
    // Only the chosen part is shown. One hand practised: the other hand and its notes are not shown at all. A part
    // on one staff is played by the hand chosen for it.
    const two = part?.staves.length === 2
    const hiddenSide: Side | null = two && p.hands !== 'both' ? (p.hands === 'right' ? 'left' : 'right') : null
    const hidden = new Set<number>([...otherStaves(score, state.part), ...(two && hiddenSide ? [part!.staves[hiddenSide === 'right' ? 0 : 1]] : [])])
    const single = singleHand(score, state.part, p.hands)
    const sideOf = (staff: number) => handOf(score, staff) ?? (single && part?.staves.includes(staff) ? single : null)
    const tempo = state.tempo
    const t = state.t
    const ahead = p.rollSeconds * 1000 * tempo
    const { hands, baker } = this

    if (handsOn && hands) {
      const size = p.handSize
      if (!this.profile || this.profileSize !== size) {
        // Small, medium and large hands differ in length and in breadth (spec.ts), not just in scale.
        const spec = specFor(size)
        if (hands.right.spec !== spec) for (const side of ['left', 'right'] as const) applySize(hands[side], spec)
        this.profile = measureProfile(hands.right, handScale())
        this.profileSize = size
      }
      if (baker && this.sentSize !== size) {
        baker.postMessage({ type: 'rigs', size, rigs: { left: rigData(hands.left), right: rigData(hands.right) } } satisfies ToPool)
        this.sentSize = size
      }
      const pinned = this.pins.version
      const plan = this.plan
      const key = `${this.scoreId}|${state.part}|${tempo}|${size}|${pinned}|${single ?? ''}`
      const stale = !plan || plan.score !== score || plan.part !== state.part || plan.tempo !== tempo || plan.size !== size || plan.pins !== pinned || plan.single !== single
      // The player's own fingers for this piece, from engraved notes to every pass through them.
      const pinsByNote = () => {
        const pins = new Map<string, Finger>()
        if (this.pins.chosen.size) for (const n of score.notes) {
          const f = this.pins.chosen.get(glyphOf(n.id))
          if (f) pins.set(n.id, f)
        }
        return pins
      }
      if (stale && baker && key !== this.asked) {
        // The workers plan; the view keeps drawing (the old plan, or the keyboard alone) until they answer.
        const pins = pinsByNote()
        this.asked = key
        this.pendingPlan = { score, part: state.part, tempo, size, pins: pinned, single }
        this.pendingPins = pins
        this.wanted = -Infinity
        baker.postMessage({ type: 'plan', key, score, part: state.part, tempo, hand: size, pins, profile: this.profile, from: t, single } satisfies ToPool)
      } else if (stale && !baker) {
        if (this.planWait < 2) this.planWait++
        else {
          const pins = pinsByNote()
          const made = planPerformance(score, state.part, { tempo, profile: this.profile, hand: size, pins, single })
          this.plan = { score, part: state.part, tempo, size, pins: pinned, single, plan: made }
          this.planWait = 0
          this.lastKey = ''
          this.snap = true
          this.showFingers(shownFingering(score, made, pins))
        }
      }
    } else if (this.fingersShown) this.showFingers(null)
    if (this.rendered) this.say(!handsOn || this.failed ? null : !hands ? 'Loading hands…' : null)
    // The workers solve the positions ahead of the playhead; until they get there the hands are a quicker solve.
    // Until the whole plan is in, only the seconds about the playhead are planned: the hands are still being solved.
    const progress = this.progress
    const baking = progress?.key === this.asked && (!progress.whole || progress.done < progress.total) ? progress : null
    if (!handsOn || this.failed || !hands) this.status(null)
    // A new plan (another tempo, size or choice of fingers) is worked out while the old one goes on playing.
    else if (this.planWait > 0 || this.pendingPlan) this.status('Planning fingering')
    else if (baking) this.status('Preparing hand animation', baking.whole ? Math.floor((100 * baking.done) / baking.total) : null)
    else this.status(null)
    const plan = this.plan
    const spans = [
      handsOn && plan ? handFraming(plan.plan, t, hiddenSide) : null,
      notes ? noteFraming(score, t, ahead, hidden) : null,
    ].filter((s): s is [number, number] => !!s)
    const resized = this.resized
    this.resized = false
    let [x0, x1] = keysOnly ? keysFraming(score, this.size.w / Math.max(1, this.size.h))
      : spans.length ? widen([Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))]) : [keyCenter(48), keyCenter(84)]
    // Locked: the camera stays on what it showed, however the music moves.
    if (p.lockCamera) [x0, x1] = this.locked ??= this.framed ?? [x0, x1]
    else this.locked = null
    this.framed = [x0, x1]
    const held = new Map(state.held)
    view.frame(x0, x1, performance.now(), this.snap)
    this.snap = false
    const key = `${t.toFixed(1)}|${state.held.map(([pitch, j]) => `${pitch}${j[0]}`).join()}|${p.hands}|${x0}|${x1}|${handsOn}|${!!hands}|${p.seeThrough}|${p.skinTone}|${p.noteNames}|${p.keyLanes}|${p.rollSeconds}|${this.resultsVersion}|${state.next.join()}`
    if (!resized && !this.dirty && !view.gliding && key === this.lastKey) return
    this.lastKey = key
    this.dirty = false

    const depth = new Map<number, number>()
    const tint = new Map<number, string>()
    if (hands) {
      for (const side of ['left', 'right'] as const) {
        const rig = hands[side]
        const track = plan?.plan.hands[side]
        const profile = this.profile
        rig.root.visible = handsOn && !!track && !!profile && side !== hiddenSide
        if (!rig.root.visible || !track || !profile) {
          delete this.eases[side]
          continue
        }
        const frame = (this.frames[side] = sampleHand(track, t, this.frames[side]))
        const size = poseSize(rig)
        const ease = (this.eases[side] ??= { source: NaN, t: NaN, at: -Infinity, from: new Float32Array(size), last: new Float32Array(size), now: new Float32Array(size) })
        readPose(rig, ease.last, 0)
        // Baked if the workers have got this far; otherwise a quick solve now.
        const store = this.store
        const baked = !!store && store.pose(rig, side, t)
        if (!baked) poseHand(rig, track, t, frame, undefined, !!store)
        // The workers follow the playhead: they bake about it first, and look again where the plan is a first look.
        const chunk = Math.floor(Math.floor(t / BAKE_STEP) / BAKE_CHUNK)
        if (store && baker && chunk !== this.wanted) {
          this.wanted = chunk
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
          this.dirty = true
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
        practised: new Set(state.practised),
        hidden,
        results: this.results,
        handOf: sideOf,
        labels: p.noteNames,
        // About 24 px (14 px of text) whatever the distance: scale = px · 2 tan(fov/2) / canvas height.
        labelScale: (24 * 2 * Math.tan((view.camera.fov * Math.PI) / 360)) / Math.max(1, this.size.h),
        // The marked pedal, just inside the left edge of the view.
        pedal: this.pedal,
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
      const mine = new Set(state.mine)
      for (const n of score.notes) {
        if (n.onMs > t) break
        if (n.onMs + n.durMs <= t || hidden.has(n.staff) || mine.has(n.staff)) continue
        depth.set(n.pitch, 1)
        tint.set(n.pitch, state.listen ? NEXT[sideOf(n.staff) ?? 'single'] : OTHER)
      }
    }
    for (const [pitch, color] of state.next) if (!held.has(pitch)) tint.set(pitch, color)
    for (const [pitch, judgement] of held) {
      depth.set(pitch, 1)
      tint.set(pitch, HELD[judgement])
    }
    // The keys' lanes up the roll, lit as the keys are.
    view.highway?.paintLanes(notes && p.keyLanes ? tint : null)
    view.setKeys(depth, tint)
    view.render()
    this.rendered = true
  }

  dispose(): void {
    this.disposed = true
    for (const id of [...this.pointers.keys()]) this.release(id)
    this.baker?.removeEventListener('message', this.onBaked)
    if (this.hands) for (const rig of Object.values(this.hands)) rig.root.removeFromParent()
    if (this.fingersShown) this.showFingers(null)
    this.scene.dispose()
  }
}

/**
 * The 3D views drawn here (a worker, or the page where a worker cannot draw WebGL), fed by `handle`. Frames are
 * drawn in a task of their own after the messages waiting, so a burst of frames draws once, with the latest.
 */
export function createView3D(post: Post, where: 'worker' | 'page'): (msg: ToView) => void {
  const views = new Map<number, View>()
  // The quick solves (before the solvers' poses arrive) go through the WebAssembly kernel too.
  void initKernel()
  let pending = false
  const tick = new MessageChannel()
  tick.port1.onmessage = () => {
    pending = false
    for (const [id, view] of views) {
      try {
        view.draw()
      } catch (e) {
        post({ view: id, type: 'error', text: `The 3D view stopped: ${(e as Error).message}` })
        view.dispose()
        views.delete(id)
      }
    }
  }
  return (msg) => {
    if (msg.type === 'attach') {
      try {
        // On the page the view uses the solvers directly; in a worker, through the page that started them.
        const view = new View(msg.view, msg.canvas, post, where === 'page' ? bakePool() : msg.pool ? 'relay' : null)
        view.setSize(msg.w, msg.h, msg.dpr)
        views.set(msg.view, view)
      } catch {
        // No WebGL here (a browser that cannot draw it from a worker): the page draws the view instead.
        post({ view: msg.view, type: 'unsupported' })
      }
      return
    }
    const view = views.get(msg.view)
    if (!view) return
    if (msg.type === 'detach') {
      view.dispose()
      views.delete(msg.view)
      return
    }
    view.handle(msg)
    if (msg.type === 'frame' && !pending) {
      pending = true
      tick.port2.postMessage(0)
    }
  }
}
