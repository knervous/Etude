import { useEffect, useRef, useState } from 'react'
import type { Session } from '../session'
import { barName } from '../score/types'

/**
 * A timeline of the whole piece under the bar strip, the start on the left and the end on the right, in step
 * with the bars above it. Drag the thumb (or click the track) to move through the piece, scroll over it a beat
 * at a time, or use the arrow keys a bar at a time.
 */
export function Scrubber({ session }: { session: Session }) {
  const trackRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLDivElement>(null)
  const fillRef = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<{ x: number; text: string } | null>(null)
  const score = session.score

  useEffect(() => {
    let last = -1
    return session.on('frame', () => {
      const thumb = thumbRef.current
      const fill = fillRef.current
      if (!thumb || !fill) return
      const s = session.score
      const end = s?.endMs ?? 0
      const p = session.engine?.position ?? 0
      const f = end ? Math.min(1, Math.max(0, p / end)) : 0
      if (Math.abs(f - last) < 1e-5) return
      last = f
      thumb.style.left = `${f * 100}%`
      fill.style.width = `${f * 100}%`
      const bar = s ? s.measures[barAt(s.measures, p)] : undefined
      thumb.setAttribute('aria-valuenow', String(Math.round(p)))
      if (bar) thumb.setAttribute('aria-valuetext', `Bar ${barName(bar)}`)
    })
  }, [session])

  if (!score || !session.engine) return null
  const end = score.endMs || 1

  const at = (clientX: number) => {
    const r = trackRef.current!.getBoundingClientRect()
    const f = Math.min(1, Math.max(0, (clientX - r.left) / Math.max(r.width, 1)))
    return { ms: f * end, x: f * r.width }
  }
  const tipAt = (clientX: number) => {
    const { ms, x } = at(clientX)
    setTip({ x, text: `Bar ${barName(score.measures[barAt(score.measures, ms)])}` })
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const engine = session.engine
    if (!engine || e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    thumbRef.current?.focus({ preventScroll: true })
    const wasRunning = engine.running
    if (wasRunning) session.pause()
    session.seek(at(e.clientX).ms)
    const move = (ev: PointerEvent) => session.seek(at(ev.clientX).ms)
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      if (wasRunning) void session.play()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  const onWheel = (e: React.WheelEvent) => {
    const engine = session.engine
    if (!engine) return
    // Down or right moves on through the piece, a beat a notch.
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
    if (!d) return
    const beats = score.beats
    const i = beats.findIndex((b) => b.ms > engine.position)
    const beat = i > 0 ? beats[i].ms - beats[i - 1].ms : 500
    session.seek(Math.min(end, Math.max(0, engine.position + Math.sign(d) * beat)))
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const bars = { ArrowRight: 1, ArrowLeft: -1, PageUp: 4, PageDown: -4 }[e.key]
    if (e.key === 'Home' || e.key === 'End') session.seek(e.key === 'Home' ? 0 : score.measures[score.measures.length - 1].startMs)
    else if (bars) session.seekMeasure(bars)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <div className="scrubber" aria-label="Timeline">
      <div className="scrubber-track" ref={trackRef} onPointerDown={onPointerDown} onWheel={onWheel}
        onPointerMove={(e) => tipAt(e.clientX)} onPointerLeave={() => setTip(null)}>
        <div className="scrubber-rail" />
        <div className="scrubber-fill" ref={fillRef} />
        <div className="scrubber-thumb" ref={thumbRef} role="slider" tabIndex={0} aria-label="Position in the piece"
          aria-valuemin={0} aria-valuemax={Math.round(end)} aria-valuenow={0} aria-orientation="horizontal" onKeyDown={onKeyDown} />
        {tip && <span className="scrubber-tip" style={{ left: tip.x }}>{tip.text}</span>}
      </div>
    </div>
  )
}

/** The bar playing at `ms`: the last one starting at or before it. */
function barAt(measures: ReadonlyArray<{ startMs: number }>, ms: number): number {
  let lo = 0
  let hi = measures.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (measures[mid].startMs <= ms) lo = mid
    else hi = mid - 1
  }
  return lo
}
