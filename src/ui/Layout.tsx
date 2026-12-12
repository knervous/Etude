import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import type { Prefs, Session } from '../session'
import { DEFAULT_PANES, PANE_NAMES, ZOOM_MAX, ZOOM_MIN, zoomBy, zoomPercent, type LowerPane } from './layoutPrefs'
import { BookIcon, PageIcon, PlayedIcon, StripIcon } from './icons'
import { StaffView } from './StaffView'

/** − 100% + for the notation size. */
export function ZoomControl({ session, className = '' }: { session: Session; className?: string }) {
  const { zoom } = session.prefs
  return (
    <div className={`zoom-control ${className}`} role="group" aria-label="Notation size">
      <button type="button" onClick={() => zoomBy(session, -1)} disabled={zoom <= ZOOM_MIN} aria-label="Smaller notation" title="Smaller notation (−)">−</button>
      <button type="button" className="zoom-value" onClick={() => session.setPrefs({ zoom: 50 })} title="Back to 100% (0)">{zoomPercent(zoom)}%</button>
      <button type="button" onClick={() => zoomBy(session, 1)} disabled={zoom >= ZOOM_MAX} aria-label="Larger notation" title="Larger notation (=)">+</button>
    </div>
  )
}

/**
 * The keyboard pane's switches, over it: the notes falling onto the keys (under the staff; the roll always has them),
 * the hands playing (3D), the falling notes' names, the keys' lanes up the roll, see-through hands, and the next keys
 * lit (without falling notes, which show what comes anyway).
 */
export function KeyboardToggles({ session, roll, three }: { session: Session; roll: boolean; three: boolean }) {
  const { prefs } = session
  const set = (patch: Partial<Prefs>) => session.setPrefs(patch)
  const notes = roll || prefs.falling
  const hands = three && prefs.showHands
  return (
    <>
      {!roll && (
        <button type="button" aria-pressed={prefs.falling} onClick={() => set({ falling: !prefs.falling })} title="Show notes falling toward the keys">Roll</button>
      )}
      {three && (
        <button type="button" aria-pressed={prefs.showHands} onClick={() => set({ showHands: !prefs.showHands })} title="Show the hands and their suggested fingering">Hands</button>
      )}
      {notes && (
        <button type="button" aria-pressed={prefs.noteNames} onClick={() => set({ noteNames: !prefs.noteNames })} title="Label falling notes with their written pitches">Names</button>
      )}
      {notes && (
        <button type="button" aria-pressed={prefs.keyLanes} onClick={() => set({ keyLanes: !prefs.keyLanes })}
          title="Show a lane above each piano key">Lanes</button>
      )}
      {hands && (
        <button type="button" aria-pressed={prefs.seeThrough} onClick={() => set({ seeThrough: !prefs.seeThrough })} title="Show the keys through the hands">See-through</button>
      )}
      {!notes && (
        <button type="button" aria-pressed={prefs.targets} onClick={() => set({ targets: !prefs.targets })} title="Highlight the keys for the next notes">Next keys</button>
      )}
    </>
  )
}

const LAYOUTS: Array<[Prefs['layout'], string, () => ReactNode]> = [
  ['sheet', 'Page: systems wrap like printed music', PageIcon],
  ['book', 'Book: two pages side by side that turn as you play', BookIcon],
  ['strip', 'Strip: one long line that scrolls past', StripIcon],
]

/** Page, book or strip, as icons over the staff. */
function LayoutControl({ session }: { session: Session }) {
  const { layout } = session.prefs
  return (
    <div className="layout-control on-paper" role="radiogroup" aria-label="Staff layout">
      {LAYOUTS.map(([value, title, Glyph]) => (
        <button key={value} type="button" role="radio" aria-checked={layout === value} aria-label={title.split(':')[0]} title={title}
          onClick={() => session.setPrefs({ layout: value })}>
          <Glyph />
        </button>
      ))}
    </div>
  )
}

/** Whether the keys being held are drawn on the staff at the cursor. */
function PlayedToggle({ session }: { session: Session }) {
  const on = session.prefs.showPlayed
  return (
    <div className="layout-control on-paper">
      <button type="button" className="played-button" aria-pressed={on} aria-label="Show what I play"
        title={`Show held notes on the staff at the cursor (${on ? 'on' : 'off'})`}
        onClick={() => session.setPrefs({ showPlayed: !on })}>
        <PlayedIcon />
      </button>
    </div>
  )
}

/** The staff with its own zoom and layout controls; Ctrl + wheel over it zooms too. */
export function StaffPane({ session }: { session: Session }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current!
    // Zooming re-engraves the score, which can take a moment on long pieces: gather wheel notches first.
    let pending = 0
    let timer = 0
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      pending += e.deltaY < 0 ? 1 : -1
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        zoomBy(session, pending)
        pending = 0
      }, 140)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
      clearTimeout(timer)
    }
  }, [session])
  return (
    <div className="staff-pane" ref={ref} data-staff-theme={session.prefs.staffTheme}>
      <StaffView session={session} />
      <div className="staff-tools">
        <ZoomControl session={session} className="on-paper" />
        <LayoutControl session={session} />
        <PlayedToggle session={session} />
      </div>
    </div>
  )
}

const THEMES: Array<[Prefs['staffTheme'], string, string, string]> = [
  ['paper', 'Paper', '#fbfaf6', '#1b1f27'],
  ['sepia', 'Sepia: warm and softer on the eyes', '#f3ead6', '#3a2e22'],
  ['dark', 'Dark', '#171c21', '#dde2e8'],
  ['night', 'Night: black, for a dim room', '#000000', '#e9dcc0'],
]

/** Notation colors as small swatches of paper and ink. */
export function StaffThemePicker({ session }: { session: Session }) {
  const { staffTheme } = session.prefs
  return (
    <div className="theme-picker" role="radiogroup" aria-label="Notation colors">
      {THEMES.map(([theme, label, paper, ink]) => (
        <button key={theme} type="button" role="radio" aria-checked={staffTheme === theme} aria-label={label.split(':')[0]} title={label}
          className={staffTheme === theme ? 'on' : ''} onClick={() => session.setPrefs({ staffTheme: theme })}>
          <span className="theme-swatch" aria-hidden
            style={{ background: `repeating-linear-gradient(to bottom, transparent 0 4px, ${ink} 4px 5px) 5px 4px / 22px 21px no-repeat, ${paper}`, boxShadow: `inset 0 0 0 1px ${theme === 'paper' || theme === 'sepia' ? 'rgba(0,0,0,.15)' : 'rgba(255,255,255,.18)'}` }} />
        </button>
      ))}
    </div>
  )
}

const VIEWS: Array<[Prefs['view'], string, string]> = [
  ['staff', 'Staff', 'The notation; switches on it add a keyboard under it, and on that falling notes and hands'],
  ['roll', 'Piano roll', 'Notes falling onto the keyboard, filling the screen; switches on it add hands and names'],
]

/** A small drawing of each view's layout. */
function ViewSketch({ view }: { view: Prefs['view'] }) {
  const paper = view === 'roll' ? null : [2, 2, 60, 36]
  const staffLines = (y: number) => [0, 1, 2, 3, 4].map((i) => <line key={`${y}-${i}`} x1={8} x2={56} y1={y + i * 1.6} y2={y + i * 1.6} />)
  const keys = (top: number) => (
    <g>
      <rect x={2} y={top} width={60} height={38 - top} rx={1.5} className="sk-white" />
      {Array.from({ length: 13 }, (_, i) => <line key={i} x1={2 + (i + 1) * 4.6} x2={2 + (i + 1) * 4.6} y1={top} y2={38} className="sk-gap" />)}
      {[1, 2, 4, 5, 6, 8, 9, 11, 12].map((i) => <rect key={i} x={2 + i * 4.6 - 1.4} y={top} width={2.8} height={(38 - top) * 0.6} className="sk-black" />)}
    </g>
  )
  return (
    <svg viewBox="0 0 64 40" className="view-sketch" aria-hidden>
      <rect x={0.5} y={0.5} width={63} height={39} rx={3} className="sk-frame" />
      {paper && <rect x={paper[0]} y={paper[1]} width={paper[2]} height={paper[3]} rx={1.5} className="sk-paper" />}
      {paper && <g className="sk-ink">{staffLines(7)}{staffLines(20)}{staffLines(29)}</g>}
      {view === 'roll' && (
        <g>
          {[[10, 8], [22, 14], [31, 6], [44, 10], [52, 12]].map(([x, h], i) => <rect key={i} x={x} y={4 + i % 3 * 2} width={4} height={h * 1.5} rx={1} className="sk-note" />)}
          {keys(31)}
        </g>
      )}
    </svg>
  )
}

/** The views as a grid of small pictures. */
export function ViewPicker({ session }: { session: Session }) {
  const { view } = session.prefs
  return (
    <div className="view-picker" role="radiogroup" aria-label="View">
      {VIEWS.map(([v, label, title]) => (
        <button key={v} type="button" role="radio" aria-checked={view === v} className={view === v ? 'on' : ''} title={title} onClick={() => session.setPrefs({ view: v })}>
          <ViewSketch view={v} />
          <span>{label}</span>
        </button>
      ))}
    </div>
  )
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * The bar between the staff and the pane under it: drag (or use the arrow keys) to share the height,
 * double-click to reset. The pop-out button floats the lower pane over the staff.
 */
export function PaneDivider({ session, stage, pane }: { session: Session; stage: RefObject<HTMLElement | null>; pane: LowerPane }) {
  const value = session.prefs.panes[pane]
  const commit = (v: number) => session.setPrefs({ panes: { ...session.prefs.panes, [pane]: Math.round(clamp(v, 0.08, 0.85) * 1000) / 1000 } })
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    const el = stage.current
    if (!el) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    let v = value
    const move = (ev: PointerEvent) => {
      const r = el.getBoundingClientRect()
      v = clamp((r.bottom - ev.clientY) / r.height, 0.08, 0.85)
      el.style.setProperty('--lower', `${v * 100}%`)
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      commit(v)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.08 : 0.02
    const next = e.key === 'ArrowUp' ? value + step : e.key === 'ArrowDown' ? value - step : e.key === 'Home' ? 0.08 : e.key === 'End' ? 0.85 : null
    if (next === null) return
    e.preventDefault()
    e.stopPropagation()
    commit(next)
  }
  return (
    <div className="pane-divider" role="separator" aria-orientation="horizontal" aria-label={`Resize: staff and ${PANE_NAMES[pane].toLowerCase()}`}
      aria-valuemin={8} aria-valuemax={85} aria-valuenow={Math.round(value * 100)} tabIndex={0}
      title="Drag to resize (double-click to reset)" onPointerDown={onPointerDown} onKeyDown={onKeyDown}
      onDoubleClick={() => commit(DEFAULT_PANES[pane])}>
      <span className="grip" aria-hidden />
      <button type="button" className="pane-float" onClick={() => session.setPrefs({ pip: true })} title={`Float the ${PANE_NAMES[pane].toLowerCase()} over the staff (picture in picture)`} aria-label="Picture in picture">
        <PipIcon />
      </button>
    </div>
  )
}

export const PipIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden>
    <rect x="2.5" y="4" width="19" height="16" rx="2" />
    <rect x="12" y="11.5" width="7" height="6" rx="1" fill="currentColor" stroke="none" />
  </svg>
)
const DockIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden>
    <rect x="2.5" y="4" width="19" height="16" rx="2" />
    <path d="M2.5 13.5h19" />
  </svg>
)
const SwapIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M7 4 3.5 7.5 7 11M3.5 7.5h13M17 13l3.5 3.5L17 20M20.5 16.5h-13" />
  </svg>
)

/**
 * A window floating over the stage: drag it by its title bar, resize it from its corner. Its place and size
 * are kept as shares of the stage, so it stays put when the window is resized.
 */
export function PipWindow({ session, stage, title, children }: { session: Session; stage: RefObject<HTMLElement | null>; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const { pipRect: r, pipSwap } = session.prefs
  const fit = (rect: Prefs['pipRect']): Prefs['pipRect'] => {
    const el = stage.current
    const W = el?.clientWidth || 1
    const H = el?.clientHeight || 1
    const w = clamp(rect.w, Math.min(1, 220 / W), 1)
    const h = clamp(rect.h, Math.min(1, 140 / H), 1)
    const round = (v: number) => Math.round(v * 1000) / 1000
    return { x: round(clamp(rect.x, 0, 1 - w)), y: round(clamp(rect.y, 0, 1 - h)), w: round(w), h: round(h) }
  }
  const drag = (mode: 'move' | 'size') => (e: React.PointerEvent<HTMLElement>) => {
    if (mode === 'move' && (e.target as HTMLElement).closest('button')) return
    const el = stage.current
    const win = ref.current
    if (!el || !win) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const W = el.clientWidth
    const H = el.clientHeight
    const start = { x: e.clientX, y: e.clientY }
    let next = r
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - start.x) / W
      const dy = (ev.clientY - start.y) / H
      next = fit(mode === 'move' ? { ...r, x: r.x + dx, y: r.y + dy } : { ...r, w: r.w + dx, h: r.h + dy })
      Object.assign(win.style, { left: `${next.x * 100}%`, top: `${next.y * 100}%`, width: `${next.w * 100}%`, height: `${next.h * 100}%` })
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      session.setPrefs({ pipRect: next })
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  const nudge = (e: React.KeyboardEvent) => {
    const d = e.shiftKey ? 0.05 : 0.01
    const delta = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key]
    if (!delta) return
    e.preventDefault()
    e.stopPropagation()
    session.setPrefs({ pipRect: fit({ ...r, x: r.x + delta[0], y: r.y + delta[1] }) })
  }
  return (
    <div className="pip-window" ref={ref} role="region" aria-label={`${title} (picture in picture)`}
      style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}>
      <div className="pip-bar" onPointerDown={drag('move')} onKeyDown={nudge} tabIndex={0} title="Drag to move (arrow keys nudge it)">
        <span className="pip-title">{title}</span>
        <button type="button" onClick={() => session.setPrefs({ pipSwap: !pipSwap })} title="Make this pane full size and float the other" aria-label="Swap panes"><SwapIcon /></button>
        <button type="button" onClick={() => session.setPrefs({ pip: false, pipSwap: false })} title="Return to the split view" aria-label="Dock"><DockIcon /></button>
      </div>
      <div className="pip-body">{children}</div>
      <div className="pip-resize" onPointerDown={drag('size')} aria-hidden title="Drag to resize" />
    </div>
  )
}
