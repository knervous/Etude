import { useEffect, useRef } from 'react'
import type { Result, Step } from '../practice/engine'
import type { Session } from '../session'
import type { ScoreNote } from '../score/types'

interface Stop {
  onMs: number
  x: number
  top: number
  height: number
  system: number
}

const RESULT_CLASSES = ['res-good', 'res-early', 'res-late', 'res-retry', 'res-missed']

/** Engraved score with a play cursor. Notes are coloured by result as the engine judges them. */
export function StaffView({ session }: { session: Session }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const cursorRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const scroll = scrollRef.current!
    const content = contentRef.current!
    const cursor = cursorRef.current!
    const els = new Map<string, Element>()
    let byId = new Map<string, ScoreNote>()
    let stops: Stop[] = []
    let currentIds: string[] = []
    let lastSystem = -1
    let lastPosition = -1
    let renderedWidth = 0

    const setResult = (note: ScoreNote, result: Result | null) => {
      for (const id of [note.id, ...note.tied]) {
        const el = els.get(id)
        if (!el) continue
        el.classList.remove(...RESULT_CLASSES)
        if (result) el.classList.add(`res-${result}`)
      }
    }
    const setStep = (step: Step | null) => {
      for (const id of currentIds) els.get(id)?.classList.remove('cur')
      currentIds = step ? step.notes.flatMap((n) => [n.id, ...n.tied]) : []
      for (const id of currentIds) els.get(id)?.classList.add('cur')
    }

    const render = () => {
      const score = session.score
      els.clear()
      stops = []
      if (!score) {
        content.innerHTML = ''
        return
      }
      renderedWidth = scroll.clientWidth
      content.innerHTML = session.renderSvg(renderedWidth - 16)
      byId = new Map(score.notes.map((n) => [n.id, n]))
      content.querySelectorAll('g.note').forEach((el) => els.set(el.id, el))
      const base = content.getBoundingClientRect()
      const systems = new Map<Element, { index: number; top: number; height: number }>()
      for (const onset of score.onsets) {
        let x = Infinity
        let sys: { index: number; top: number; height: number } | undefined
        for (const id of onset.ids) {
          const el = els.get(id)
          if (!el) continue
          const head = el.querySelector('.notehead') ?? el
          const r = head.getBoundingClientRect()
          x = Math.min(x, r.left + r.width / 2 - base.left)
          if (!sys) {
            const s = el.closest('g.system')
            if (s) {
              if (!systems.has(s)) {
                const sr = s.getBoundingClientRect()
                systems.set(s, { index: systems.size, top: sr.top - base.top, height: sr.height })
              }
              sys = systems.get(s)
            }
          }
        }
        if (x !== Infinity && sys) stops.push({ onMs: onset.onMs, x, top: sys.top, height: sys.height, system: sys.index })
      }
      const engine = session.engine
      if (engine) {
        for (const [id, result] of engine.results) {
          const note = byId.get(id)
          if (note) setResult(note, result)
        }
        currentIds = []
        setStep(engine.currentStep())
      }
      lastSystem = -1
      lastPosition = -1
      frame()
    }

    const frame = () => {
      const engine = session.engine
      if (!engine || !stops.length) {
        cursor.style.display = 'none'
        return
      }
      const p = engine.position
      let lo = 0
      let hi = stops.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (stops[mid].onMs <= p + 0.5) lo = mid
        else hi = mid - 1
      }
      const a = stops[lo]
      const b = stops[lo + 1]
      let x = a.x
      if (b && b.system === a.system && p > a.onMs) x = a.x + (b.x - a.x) * Math.min(1, (p - a.onMs) / (b.onMs - a.onMs))
      cursor.style.display = 'block'
      cursor.style.transform = `translate(${x - 9}px, ${a.top - 6}px)`
      cursor.style.height = `${a.height + 12}px`
      cursor.classList.toggle('waiting', engine.waiting)

      const jumped = Math.abs(p - lastPosition) > 1500 || p < lastPosition
      lastPosition = p
      if (session.prefs.layout === 'strip') {
        if (engine.running || jumped) scroll.scrollLeft = x - scroll.clientWidth * 0.3
      } else if (a.system !== lastSystem || jumped) {
        lastSystem = a.system
        const target = Math.max(0, a.top - scroll.clientHeight * 0.15)
        const visible = a.top >= scroll.scrollTop && a.top + a.height <= scroll.scrollTop + scroll.clientHeight
        if (engine.running || jumped || !visible) scroll.scrollTo({ top: target, behavior: jumped ? 'auto' : 'smooth' })
      }
    }

    const onClick = (e: MouseEvent) => {
      const g = (e.target as Element).closest('g.note')
      if (!g || !session.score) return
      const note = byId.get(session.score.tieHead.get(g.id) ?? g.id)
      if (note) session.seek(note.onMs)
    }
    content.addEventListener('click', onClick)

    let resizeTimer = 0
    const ro = new ResizeObserver(() => {
      if (session.prefs.layout !== 'sheet' || Math.abs(scroll.clientWidth - renderedWidth) < 24) return
      clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(render, 150)
    })
    ro.observe(scroll)

    const offs = [
      session.on('score', render),
      session.on('rerender', render),
      session.on('result', ({ note, result }) => setResult(note, result)),
      session.on('step', setStep),
      session.on('frame', frame),
    ]
    render()
    return () => {
      offs.forEach((off) => off())
      ro.disconnect()
      clearTimeout(resizeTimer)
      content.removeEventListener('click', onClick)
    }
  }, [session])

  return (
    <div className="staff" ref={scrollRef}>
      <div className="staff-content" ref={contentRef} />
      <div className="staff-cursor" ref={cursorRef} />
    </div>
  )
}
