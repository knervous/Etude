import { useEffect, useRef } from 'react'
import type { Result, Step } from '../practice/engine'
import type { Session } from '../session'
import { describeMiss, diatonic, fromWritten, nameOf, spell, type KeyPreference, type Spelled } from '../score/pitch'
import { glyphOf, type ScoreNote } from '../score/types'

interface Stop {
  onMs: number
  x: number
  top: number
  height: number
  system: number
}

const RESULT_CLASSES = ['res-good', 'res-early', 'res-late', 'res-retry', 'res-hinted', 'res-missed']

/** Engraved score with a play cursor. Notes are coloured by result as the engine judges them. */
export function StaffView({ session }: { session: Session }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const cursorRef = useRef<HTMLDivElement>(null)
  const marksRef = useRef<HTMLDivElement>(null)
  const hintRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const scroll = scrollRef.current!
    const content = contentRef.current!
    const cursor = cursorRef.current!
    const marks = marksRef.current!
    const hintEl = hintRef.current!
    let prefer: KeyPreference = 'neutral'
    let hintKey = ''
    let markTimer = 0
    // Keyed by SVG id. With repeats several played notes share one engraved note: it shows the pass nearest the cursor.
    const els = new Map<string, Element>()
    const shown = new Map<string, string>()
    let stops: Stop[] = []
    let currentIds: string[] = []
    let lastSystem = -1
    let lastPosition = -1
    let lastBar = -1
    let renderedWidth = 0

    const setResult = (note: ScoreNote, result: Result | null) => {
      for (const id of [note.id, ...note.tied]) {
        const glyph = glyphOf(id)
        const el = els.get(glyph)
        if (!el) continue
        shown.set(glyph, note.id)
        el.classList.remove(...RESULT_CLASSES)
        if (result) el.classList.add(`res-${result}`)
      }
    }
    // A repeated note shows the latest pass the cursor has reached (the first pass before that), so each
    // pass starts clean when the cursor gets to its bar.
    const repaintRepeats = () => {
      const score = session.score
      const engine = session.engine
      if (!score || !engine) return
      const bar = engine.measureAt(engine.position)
      for (const [glyph, list] of score.byGlyph) {
        if (list.length < 2) continue
        let pick = list[0]
        for (const n of list) if (n.measure <= bar) pick = n
        if (shown.get(glyph) !== pick.id) setResult(pick, engine.results.get(pick.id) ?? null)
      }
    }
    const setStep = (step: Step | null) => {
      for (const id of currentIds) els.get(id)?.classList.remove('cur')
      currentIds = step ? step.notes.flatMap((n) => [n.id, ...n.tied]).map(glyphOf) : []
      for (const id of currentIds) els.get(id)?.classList.add('cur')
    }

    const render = () => {
      const score = session.score
      els.clear()
      shown.clear()
      stops = []
      if (!score) {
        content.innerHTML = ''
        return
      }
      renderedWidth = scroll.clientWidth
      content.innerHTML = session.renderSvg(renderedWidth - 16)
      marks.replaceChildren()
      hintKey = '-'
      content.querySelectorAll('g.note').forEach((el) => els.set(el.id, el))
      // Spell black keys the way the key signature does (Verovio's SMuFL glyphs: E262 sharp, E260 flat).
      const keyGlyph = content.querySelector('g.keySig use')?.getAttribute('xlink:href') ?? ''
      prefer = keyGlyph.includes('E262') ? 'sharps' : keyGlyph.includes('E260') ? 'flats' : 'neutral'
      const base = content.getBoundingClientRect()
      const systems = new Map<Element, { index: number; top: number; height: number }>()
      for (const onset of score.onsets) {
        let x = Infinity
        let sys: { index: number; top: number; height: number } | undefined
        for (const id of onset.ids) {
          const el = els.get(glyphOf(id))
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
        const byId = new Map(score.notes.map((n) => [n.id, n]))
        for (const [id, result] of engine.results) {
          const note = byId.get(id)
          if (note) setResult(note, result)
        }
        repaintRepeats()
        currentIds = []
        setStep(engine.currentStep())
      }
      lastSystem = -1
      lastPosition = -1
      lastBar = -1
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
      // A repeat can jump back within a system: never sweep the cursor backwards.
      if (b && b.system === a.system && b.x > a.x && p > a.onMs) x = a.x + (b.x - a.x) * Math.min(1, (p - a.onMs) / (b.onMs - a.onMs))
      cursor.style.display = 'block'
      cursor.style.transform = `translate(${x - 9}px, ${a.top - 6}px)`
      cursor.style.height = `${a.height + 12}px`
      cursor.classList.toggle('waiting', engine.waiting)
      showHint(engine.hint())

      const jumped = Math.abs(p - lastPosition) > 1500 || p < lastPosition
      lastPosition = p
      const bar = engine.measureAt(p)
      if (bar !== lastBar) {
        lastBar = bar
        repaintRepeats()
      }
      if (session.prefs.layout === 'strip') {
        if (engine.running || jumped) scroll.scrollLeft = x - scroll.clientWidth * 0.3
      } else if (a.system !== lastSystem || jumped) {
        lastSystem = a.system
        const target = Math.max(0, a.top - scroll.clientHeight * 0.15)
        const visible = a.top >= scroll.scrollTop && a.top + a.height <= scroll.scrollTop + scroll.clientHeight
        if (engine.running || jumped || !visible) scroll.scrollTo({ top: target, behavior: jumped ? 'auto' : 'smooth' })
      }
    }

    const written = (note: ScoreNote): Spelled => {
      const el = els.get(glyphOf(note.id))
      const pname = el?.getAttribute('data-pname')
      const oct = el?.getAttribute('data-oct')
      return pname && oct ? fromWritten(pname, Number(oct), note.pitch) : spell(note.pitch, prefer)
    }

    // Stuck in wait mode: name the notes just above the highest of them (the keyboard lights them too).
    const showHint = (notes: ScoreNote[]) => {
      const key = notes.map((n) => n.id).join()
      if (key === hintKey) return
      hintKey = key
      const sorted = notes.slice().sort((p, q) => q.pitch - p.pitch)
      const el = sorted[0] && els.get(glyphOf(sorted[0].id))
      if (!el) {
        hintEl.style.display = 'none'
        return
      }
      const base = content.getBoundingClientRect()
      const head = (el.querySelector('.notehead') ?? el).getBoundingClientRect()
      const staffTop = el.closest('g.staff')?.querySelector(':scope > path')?.getBoundingClientRect().top ?? head.top
      hintEl.textContent = [...new Set(sorted.map((n) => nameOf(written(n))))].join(' · ')
      hintEl.style.display = 'block'
      hintEl.style.transform = `translate(calc(${head.left + head.width / 2 - base.left}px - 50%), ${Math.max(4, Math.min(head.top, staffTop) - base.top - 34)}px)`
    }

    // A wrong key: a red ghost notehead where that pitch sits on the staff, next to the note that was expected.
    const showMiss = ({ pitch, near }: { pitch: number; near: ScoreNote | null }) => {
      const el = near && els.get(glyphOf(near.id))
      if (!near || !el) return
      const base = content.getBoundingClientRect()
      const head = (el.querySelector('.notehead') ?? el).getBoundingClientRect()
      const staffEl = el.closest('g.staff')
      const lines = staffEl ? [...staffEl.querySelectorAll(':scope > path')].slice(0, 5).map((p) => p.getBoundingClientRect().top - base.top) : []
      const space = lines.length === 5 ? (lines[4] - lines[0]) / 4 : head.height
      const want = written(near)
      const got = spell(pitch, prefer)
      const cy = head.top + head.height / 2 - base.top - (diatonic(got) - diatonic(want)) * (space / 2)
      const x = head.right - base.left + space * 0.5
      const w = head.width
      const add = (cls: string, style: Partial<CSSStyleDeclaration>, text = '') => {
        const d = document.createElement('div')
        d.className = cls
        Object.assign(d.style, style)
        d.textContent = text
        marks.append(d)
        return d
      }
      marks.replaceChildren()
      if (lines.length === 5) {
        for (let y = lines[0] - space; y >= cy - space * 0.3; y -= space) add('ledger', { left: `${x - w * 0.3}px`, top: `${y}px`, width: `${w * 1.6}px` })
        for (let y = lines[4] + space; y <= cy + space * 0.3; y += space) add('ledger', { left: `${x - w * 0.3}px`, top: `${y}px`, width: `${w * 1.6}px` })
      }
      add('ghost', { left: `${x}px`, top: `${cy - head.height / 2}px`, width: `${w}px`, height: `${head.height}px` })
      if (got.accidental) add('ghost-acc', { left: `${x - space * 1.05}px`, top: `${cy - space * 1.1}px`, fontSize: `${space * 2}px` }, got.accidental > 0 ? '♯' : '♭')
      add('miss-label', { left: `${x + w / 2}px`, top: `${Math.min(cy, lines[0] ?? cy) - space * 2.6}px` }, describeMiss(pitch, near.pitch, want, prefer))
      clearTimeout(markTimer)
      markTimer = window.setTimeout(() => marks.replaceChildren(), 2600)
    }

    const onClick = (e: MouseEvent) => {
      const g = (e.target as Element).closest('g.note')
      const list = g && session.score?.byGlyph.get(g.id)
      if (!list?.length) return
      // A repeated note seeks to the pass nearest where you are now.
      const p = session.engine?.position ?? 0
      let best = list[0]
      for (const n of list) if (Math.abs(n.onMs - p) < Math.abs(best.onMs - p)) best = n
      session.seek(best.onMs)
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
      session.on('wrong', showMiss),
    ]
    render()
    return () => {
      offs.forEach((off) => off())
      ro.disconnect()
      clearTimeout(resizeTimer)
      clearTimeout(markTimer)
      content.removeEventListener('click', onClick)
    }
  }, [session])

  return (
    <div className="staff" ref={scrollRef}>
      <div className="staff-content" ref={contentRef} />
      <div className="staff-cursor" ref={cursorRef} />
      <div className="staff-marks" ref={marksRef} aria-live="polite" />
      <div className="cursor-hint" ref={hintRef} role="status" />
    </div>
  )
}
