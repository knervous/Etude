import { useEffect, useRef, useState } from 'react'
import { accuracyOf } from '../practice/engine'
import type { Session } from '../session'
import { barName, barShort } from '../score/types'

const colorFor = (acc: number | null): string | undefined => {
  if (acc === null) return undefined
  if (acc >= 90) return 'var(--good)'
  if (acc >= 70) return 'var(--close)'
  return 'var(--bad)'
}

/**
 * One cell per bar, as wide as the bar is long. Shows this pass's result per bar, the bars that were
 * weak before (a tint along the bottom), the loop, and where the cursor is. Click to jump; drag to loop;
 * click inside the loop to clear it.
 */
export function BarStrip({ session }: { session: Session }) {
  const { score, engine, piece } = session
  const cursorRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<{ from: number; to: number; moved: boolean } | null>(null)

  useEffect(() => session.on('frame', () => {
    const el = cursorRef.current
    const e = session.engine
    const s = session.score
    if (!el || !e || !s) return
    // Place the cursor inside the current bar's cell, so it agrees with the cells despite the gaps.
    const i = e.measureAt(e.position)
    const cell = el.parentElement?.children[i] as HTMLElement | undefined
    if (!cell) return
    const start = s.measures[i].startMs
    const next = s.measures[i + 1]?.startMs ?? s.endMs
    const frac = Math.min(1, Math.max(0, (e.position - start) / Math.max(next - start, 1)))
    el.style.transform = `translateX(${cell.offsetLeft + frac * cell.offsetWidth}px)`
  }), [session])

  if (!score || !engine || !piece) return null
  const end = score.endMs || 1
  const remembered = session.progress.get(piece.id)?.bars ?? {}
  const loop = drag ? { from: Math.min(drag.from, drag.to), to: Math.max(drag.from, drag.to) } : session.loopOn ? session.loop : null
  const current = engine.measureAt(engine.position)

  // The cell under the pointer (or the nearest one, for the gaps and padding).
  const barAt = (clientX: number, el: HTMLElement): number => {
    const cells = [...el.querySelectorAll<HTMLElement>('.bar')]
    let best = 0
    let bestDist = Infinity
    cells.forEach((c, i) => {
      const r = c.getBoundingClientRect()
      const d = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0
      if (d < bestDist) {
        bestDist = d
        best = i
      }
    })
    return best
  }

  return (
    <div
      className="barstrip"
      role="slider"
      aria-label="Score bars. Select a bar to jump or drag across bars to loop them."
      aria-valuemin={1}
      aria-valuemax={score.measures.length}
      aria-valuenow={current + 1}
      onPointerDown={(e) => {
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        const m = barAt(e.clientX, el)
        if (e.shiftKey && session.loop) {
          session.setLoop(session.loop.from, m)
          return
        }
        setDrag({ from: m, to: m, moved: false })
      }}
      onPointerMove={(e) => {
        if (!drag) return
        const m = barAt(e.clientX, e.currentTarget)
        if (m !== drag.to) setDrag({ ...drag, to: m, moved: true })
      }}
      onPointerUp={() => {
        if (!drag) return
        const active = session.loopOn ? session.loop : null
        if (drag.moved) session.setLoop(drag.from, drag.to)
        // A single click on the active loop clears it; anywhere else it jumps to the bar.
        else if (active && drag.from >= active.from && drag.from <= active.to) session.clearLoop()
        else session.seek(score.measures[drag.from].startMs)
        setDrag(null)
      }}
      onPointerCancel={() => setDrag(null)}
    >
      {score.measures.map((m, i) => {
        const next = score.measures[i + 1]?.startMs ?? end
        const live = engine.bars.get(i)
        const done = live ? live.good + live.close + live.missed : 0
        const acc = live && done ? accuracyOf(live) : null
        const past = remembered[i]
        const inLoop = loop && i >= loop.from && i <= loop.to
        return (
          <div
            key={m.id}
            className={`bar${inLoop ? ' in-loop' : ''}${i === current ? ' current' : ''}`}
            style={{ flexGrow: Math.max(next - m.startMs, 1) }}
            title={`Bar ${barName(m)}${acc !== null ? ` · ${acc}% this pass` : ''}${past ? ` · ${past.score}% across ${past.attempts} attempts` : ''}${inLoop && !drag ? ' · click to clear the loop' : ''}`}
          >
            <span className="fill" style={{ background: colorFor(acc), height: live?.total ? `${(100 * done) / live.total}%` : 0 }} />
            {past && past.score < 90 && <span className="weak" style={{ background: colorFor(past.score) }} />}
            {(i === 0 || (i + 1) % 4 === 0) && <span className="num">{barShort(m)}</span>}
          </div>
        )
      })}
      <div className="strip-cursor" ref={cursorRef} />
    </div>
  )
}
