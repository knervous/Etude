import { useEffect, useRef, useState } from 'react'
import { bakePool, type FromPool } from '../hands/bakePool'
import { pinsFor, pinsVersion } from '../hands/pins'
import { HINT, NEXT, type FromView, type PointerData, type ToView } from '../hands/view3dProtocol'
import { handOf, singleHand } from '../score/build'
import type { PedalSpan, Score } from '../score/types'
import type { PracticeEngine } from '../practice/engine'
import type { Session } from '../session'
import { KeyboardToggles } from './Layout'

type Send = (msg: DistributiveOmit<ToView, 'view'>, transfer?: Transferable[]) => void
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

const scoreIds = new WeakMap<Score, number>()
let lastScoreId = 0
const idOf = (score: Score) => {
  if (!scoreIds.has(score)) scoreIds.set(score, ++lastScoreId)
  return scoreIds.get(score)!
}

/** Each mounted view's handler for what its drawing sends back. */
const listeners = new Map<number, (msg: FromView) => void>()
const route = (msg: FromView) => listeners.get(msg.view)?.(msg)
let lastView = 0

/**
 * The views draw in one long-lived worker, which keeps the hand model and the hand solvers between views. Where
 * a worker cannot draw WebGL, or cannot draw at all, the page draws them (the same code, loaded on demand).
 */
let worker: Worker | null = null
let local: Promise<(msg: ToView) => void> | null = null
let drawOnPage = typeof OffscreenCanvas === 'undefined' || !('transferControlToOffscreen' in HTMLCanvasElement.prototype)

function drawingWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../hands/view3d.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<FromView>) => route(e.data)
  }
  return worker
}

function drawingHere(): Promise<(msg: ToView) => void> {
  local ??= import('../hands/view3d').then((m) => m.createView3D(route, 'page'))
  return local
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
 *
 * The view draws in a worker (hands/view3d.ts): the page only sends it the session's state once a frame and
 * forwards the pointer, so drawing never holds up a MIDI note arriving on the page's main thread.
 */
export default function HandsView({ session, roll = false }: { session: Session; roll?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const sendRef = useRef<Send | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** What the view is still getting ready, shown over it until the first frame and while the hands load. */
  const [busy, setBusy] = useState<string | null>('Setting up the 3D keyboard…')
  /** The hands being worked out (which finger plays each note, then their positions), in a corner: the view goes on meanwhile. */
  const [solving, setSolving] = useState<{ text: string; percent: number | null } | null>(null)
  /** The worker could not draw: the page draws instead, on a new canvas (the old one belongs to the worker). */
  const [onPage, setOnPage] = useState(drawOnPage)
  const { prefs } = session
  const set = (patch: Partial<typeof prefs>) => session.setPrefs(patch)

  useEffect(() => {
    const host = hostRef.current!
    const canvas = document.createElement('canvas')
    canvas.style.touchAction = 'none'
    host.prepend(canvas)
    const view = ++lastView
    const send: Send = (msg, transfer) => {
      const full = { ...msg, view } as ToView
      if (onPage) void drawingHere().then((handle) => handle(full))
      else drawingWorker().postMessage(full, transfer ?? [])
    }
    sendRef.current = send

    // The score, the results, the pedal and the player's fingers go over when they change; the rest every frame.
    let score: Score | null = null
    let engine: PracticeEngine | null = null
    let pedal: PedalSpan[] | null = null
    let pins = ''
    // The hand solvers run in workers started here (a worker's own workers do not load everywhere); the view
    // drawing in its worker reaches them through the page, which only passes the messages on.
    const pool = onPage ? null : bakePool()
    const fromPool = (e: { data: FromPool }) => send({ type: 'pool', msg: e.data })
    pool?.addEventListener('message', fromPool)

    // Keys pressed on the view and still down: let go if the view goes away first.
    const down = new Set<number>()
    const play = (pitch: number, on: boolean) => {
      if (on) down.add(pitch)
      else down.delete(pitch)
      session.input.emit({ pitch, velocity: on ? 88 : 0, on, time: performance.now(), source: 'mouse' })
    }
    listeners.set(view, (m) => {
      if (m.type === 'note') play(m.pitch, m.on)
      else if (m.type === 'fingering') session.showFingering(m.shown)
      else if (m.type === 'busy') setBusy(m.text)
      else if (m.type === 'solving') setSolving(m.text ? { text: m.text, percent: m.percent } : null)
      else if (m.type === 'error') setError(m.text)
      else if (m.type === 'cursor') canvas.style.cursor = m.cursor
      else if (m.type === 'pool') {
        const msg = m.msg
        if (msg.type !== 'plan') pool?.postMessage(msg)
        else {
          // A plan names its score; one the page has since moved on from is dropped (the view asks again).
          const { scoreId, ...rest } = msg
          if (score && scoreId === idOf(score)) pool?.postMessage({ ...rest, score })
        }
      }
      else if (m.type === 'unsupported') {
        drawOnPage = true
        setOnPage(true)
      }
    })

    let w = canvas.clientWidth
    let h = canvas.clientHeight
    let ratio = window.devicePixelRatio || 1
    if (onPage) send({ type: 'attach', canvas, w, h, dpr: ratio, pool: false })
    else {
      const offscreen = canvas.transferControlToOffscreen()
      send({ type: 'attach', canvas: offscreen, w, h, dpr: ratio, pool: !!pool }, [offscreen])
    }
    const resize = new ResizeObserver(() => {
      if (canvas.clientWidth === w && canvas.clientHeight === h) return
      w = canvas.clientWidth
      h = canvas.clientHeight
      send({ type: 'size', w, h, dpr: ratio })
    })
    resize.observe(canvas)

    const offResult = session.on('result', ({ note, result }) => {
      if (engine && engine === session.engine) send({ type: 'result', id: note.id, result })
    })
    const offFrame = session.on('frame', () => {
      const s = session.score
      const e = session.engine
      if (!s || !e) return
      if (s !== score) {
        score = s
        send({ type: 'score', id: idOf(s), score: s })
      }
      if (e !== engine) {
        engine = e
        send({ type: 'results', all: [...e.results] })
      }
      const spans = session.pedalOf()
      if (spans !== pedal) {
        pedal = spans
        send({ type: 'pedal', spans })
      }
      const piece = session.piece?.id
      const version = pinsVersion()
      if (`${piece}|${version}` !== pins) {
        pins = `${piece}|${version}`
        send({ type: 'pins', version, chosen: pinsFor(piece) })
      }
      if ((window.devicePixelRatio || 1) !== ratio) {
        ratio = window.devicePixelRatio || 1
        send({ type: 'size', w, h, dpr: ratio })
      }
      const p = session.prefs
      const listen = e.settings.mode === 'listen'
      // The next keys: always with the targets setting, otherwise only as a hint once the player is stuck.
      const part = s.parts[session.partIndex]
      const two = part?.staves.length === 2
      const hiddenStaff = two && p.hands !== 'both' ? part!.staves[p.hands === 'right' ? 1 : 0] : -1
      const next: Array<[number, string]> = []
      const shown = p.targets ? (e.currentStep()?.notes ?? []).filter((n) => !e.results.has(n.id)) : e.hint()
      const single = singleHand(s, session.partIndex, p.hands)
      for (const n of shown) if (n.staff !== hiddenStaff) next.push([n.pitch, p.targets ? NEXT[handOf(s, n.staff) ?? single ?? 'single'] : HINT])
      send({
        type: 'frame',
        state: {
          t: e.position,
          tempo: e.settings.tempo,
          listen,
          part: session.partIndex,
          notes: roll || p.falling,
          practised: listen ? s.staves : session.practiseStaves(),
          mine: listen ? [] : e.settings.practise,
          held: [...session.held],
          next,
          prefs: {
            showHands: p.showHands, hands: p.hands, handSize: p.handSize, lockCamera: p.lockCamera, seeThrough: p.seeThrough,
            skinTone: p.skinTone, noteNames: p.noteNames, keyLanes: p.keyLanes, rollSeconds: p.rollSeconds,
          },
        },
      })
    })

    // The pointer goes to the view, which plays the key under it or turns the camera.
    let rect = canvas.getBoundingClientRect()
    const pointers = new Set<number>()
    const data = (e: PointerEvent | WheelEvent | MouseEvent, type: PointerData['type']): PointerData => ({
      type,
      pointerId: 'pointerId' in e ? e.pointerId : 1,
      pointerType: 'pointerType' in e ? e.pointerType : 'mouse',
      isPrimary: 'isPrimary' in e ? e.isPrimary : true,
      button: e.button,
      buttons: e.buttons,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      deltaX: 'deltaX' in e ? e.deltaX : 0,
      deltaY: 'deltaY' in e ? e.deltaY : 0,
      deltaMode: 'deltaMode' in e ? e.deltaMode : 0,
    })
    const pointerDown = (e: PointerEvent) => {
      rect = canvas.getBoundingClientRect()
      pointers.add(e.pointerId)
      try {
        canvas.setPointerCapture(e.pointerId)
      } catch {
        // The pointer is already gone (a cancelled touch).
      }
      send({ type: 'pointer', e: data(e, 'pointerdown') })
    }
    const pointerMove = (e: PointerEvent) => {
      if (pointers.has(e.pointerId)) send({ type: 'pointer', e: data(e, 'pointermove') })
    }
    const pointerUp = (e: PointerEvent) => {
      if (pointers.delete(e.pointerId)) send({ type: 'pointer', e: data(e, e.type === 'pointercancel' ? 'pointercancel' : 'pointerup') })
    }
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      rect = canvas.getBoundingClientRect()
      send({ type: 'pointer', e: data(e, 'wheel') })
    }
    const menu = (e: MouseEvent) => {
      e.preventDefault()
      send({ type: 'pointer', e: data(e, 'contextmenu') })
    }
    canvas.addEventListener('pointerdown', pointerDown)
    canvas.addEventListener('pointermove', pointerMove)
    canvas.addEventListener('pointerup', pointerUp)
    canvas.addEventListener('pointercancel', pointerUp)
    canvas.addEventListener('wheel', wheel, { passive: false })
    canvas.addEventListener('contextmenu', menu)

    return () => {
      offFrame()
      offResult()
      pool?.removeEventListener('message', fromPool)
      resize.disconnect()
      send({ type: 'detach' })
      listeners.delete(view)
      sendRef.current = null
      for (const pitch of [...down]) play(pitch, false)
      session.showFingering(null)
      canvas.remove()
    }
  }, [session, roll, onPage])

  return (
    <div className="hands-view" ref={hostRef}>
      <div className="view3d-tools" role="toolbar" aria-label="3D view">
        <button type="button" onClick={() => sendRef.current?.({ type: 'resetCamera' })} title="Reset camera. Drag to rotate, scroll to zoom, or right-drag to pan." aria-label="Reset camera">
          <ResetIcon />
        </button>
        <button type="button" aria-pressed={prefs.lockCamera} onClick={() => set({ lockCamera: !prefs.lockCamera })}
          title={prefs.lockCamera ? 'Unlock the camera to follow the score' : 'Keep the camera in its current position'} aria-label="Lock camera">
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
