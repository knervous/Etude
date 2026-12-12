import { useEffect, useRef } from 'react'
import type { Result, Step } from '../practice/engine'
import type { Session } from '../session'
import { describeMiss, diatonic, fromWritten, nameOf, spell, type KeyPreference, type Spelled } from '../score/pitch'
import { glyphOf, type ScoreNote } from '../score/types'
import { handOf } from '../score/build'
import type { Finger } from '../hands/rig'

interface Stop {
  onMs: number
  x: number
  /** Notehead width there, for margins that follow the notation size. */
  head: number
  top: number
  height: number
  system: number
  /** Page it is engraved on (book layout; 0 otherwise). */
  page: number
}

interface SystemBox {
  index: number
  top: number
  height: number
  /** Left edge of the music (first note), after clef, key and time signature. */
  musicLeft: number
  right: number
  page: number
}

const RESULT_CLASSES = ['res-good', 'res-early', 'res-late', 'res-retry', 'res-hinted', 'res-missed']

/** Engraved score with a play cursor. Notes are coloured by result as the engine judges them. */
export function StaffView({ session }: { session: Session }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const cursorRef = useRef<HTMLDivElement>(null)
  const marksRef = useRef<HTMLDivElement>(null)
  const hintRef = useRef<HTMLDivElement>(null)
  const masksRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const scroll = scrollRef.current!
    const content = contentRef.current!
    const cursor = cursorRef.current!
    const marks = marksRef.current!
    const hintEl = hintRef.current!
    const [maskA, maskB] = [...masksRef.current!.children] as HTMLDivElement[]
    let prefer: KeyPreference = 'neutral'
    let hintKey = ''
    let markTimer = 0
    // Keyed by SVG id. With repeats several played notes share one engraved note: it shows the pass nearest the cursor.
    const els = new Map<string, Element>()
    const shown = new Map<string, string>()
    let stops: Stop[] = []
    let systemBoxes: SystemBox[] = []
    /** Left edge (the barline before it) of each engraved bar, by SVG id. */
    const barLeft = new Map<string, number>()
    let currentIds: string[] = []
    let lastSystem = -1
    let lastPosition = -1
    let lastBar = -1
    let renderedWidth = 0
    let renderedHeight = 0
    // Book layout: pages lie in two slots, odd pages left and even pages right. The page being played never
    // moves; when the cursor reaches the right-hand page, the left one turns over to the page after it, so
    // the music ahead is always in view and the eyes never have to jump back.
    let bookPages: HTMLDivElement[] = []
    let shownFirst = -1
    let followPage = -1
    let browsing = false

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
      systemBoxes = []
      if (!score) {
        content.innerHTML = ''
        return
      }
      renderedWidth = scroll.clientWidth
      renderedHeight = scroll.clientHeight
      const book = session.prefs.layout === 'book'
      scroll.classList.toggle('book', book)
      cursor.style.visibility = ''
      bookPages = []
      shownFirst = -1
      followPage = -1
      browsing = false
      if (book) {
        const gap = 28
        const w = Math.max(240, Math.floor((renderedWidth - 16 - gap) / 2))
        const h = Math.max(240, renderedHeight - 16)
        const pages = session.renderPages(w, h - 22)
        content.replaceChildren(...pages.map((svg, i) => {
          const page = document.createElement('div')
          page.className = `book-page ${i % 2 ? 'right' : 'left'} away`
          page.dataset.page = String(i)
          Object.assign(page.style, { left: `${8 + (i % 2 ? w + gap : 0)}px`, top: '8px', width: `${w}px`, height: `${h}px` })
          page.innerHTML = `${svg}<div class="book-folio">${i + 1} / ${pages.length}</div>`
          return page
        }))
        bookPages = [...content.children] as HTMLDivElement[]
        // Measure with the turn animation's transforms off, so every page sits where it will be shown.
        scroll.classList.add('measuring')
      } else {
        content.innerHTML = session.renderSvg(renderedWidth - 16)
      }
      marks.replaceChildren()
      hintKey = '-'
      content.querySelectorAll('g.note').forEach((el) => els.set(el.id, el))
      // Spell black keys the way the key signature does (Verovio's SMuFL glyphs: E262 sharp, E260 flat).
      const keyGlyph = content.querySelector('g.keySig use')?.getAttribute('xlink:href') ?? ''
      prefer = keyGlyph.includes('E262') ? 'sharps' : keyGlyph.includes('E260') ? 'flats' : 'neutral'
      const base = content.getBoundingClientRect()
      const systems = new Map<Element, SystemBox>()
      for (const onset of score.onsets) {
        let x = Infinity
        let headW = 10
        let sys: SystemBox | undefined
        for (const id of onset.ids) {
          const el = els.get(glyphOf(id))
          if (!el) continue
          const head = el.querySelector('.notehead') ?? el
          const r = head.getBoundingClientRect()
          x = Math.min(x, r.left + r.width / 2 - base.left)
          headW = r.width
          if (!sys) {
            const s = el.closest('g.system')
            if (s) {
              if (!systems.has(s)) {
                const sr = s.getBoundingClientRect()
                const page = Number((s.closest('.book-page') as HTMLElement | null)?.dataset.page ?? 0)
                systems.set(s, { index: systems.size, top: sr.top - base.top, height: sr.height, musicLeft: Infinity, right: sr.right - base.left, page })
              }
              sys = systems.get(s)
            }
          }
        }
        if (x !== Infinity && sys) {
          stops.push({ onMs: onset.onMs, x, head: headW, top: sys.top, height: sys.height, system: sys.index, page: sys.page })
          sys.musicLeft = Math.min(sys.musicLeft, x - 14)
        }
      }
      systemBoxes = [...systems.values()]
      barLeft.clear()
      content.querySelectorAll('g.measure').forEach((m) => barLeft.set(m.id, m.getBoundingClientRect().left - base.left))
      if (book) {
        // Force the measured layout to apply before the transitions come back on.
        void content.offsetHeight
        scroll.classList.remove('measuring')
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
      drawFingers()
      frame()
    }

    /** The stop at or before score time t, and the cursor x there (interpolated towards the next stop). */
    const locate = (t: number): { a: Stop; x: number } => {
      let lo = 0
      let hi = stops.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (stops[mid].onMs <= t + 0.5) lo = mid
        else hi = mid - 1
      }
      const a = stops[lo]
      const b = stops[lo + 1]
      // A repeat can jump back within a system: never sweep the cursor backwards.
      if (b && b.system === a.system && b.x > a.x && t > a.onMs) return { a, x: a.x + (b.x - a.x) * Math.min(1, (t - a.onMs) / (b.onMs - a.onMs)) }
      return { a, x: a.x }
    }

    // Read-ahead drill: a card covers the music from the start of the line up to the next beat (or beats,
    // or the end of the bar), so the eyes have to be ahead of the hands.
    const drawMask = (p: number) => {
      const engine = session.engine!
      const score = session.score!
      const setting = session.prefs.readAhead
      const live = setting !== 'off' && engine.settings.mode !== 'listen' && (engine.running || !!session.countIn)
      if (!live) {
        maskA.style.display = maskB.style.display = 'none'
        return
      }
      let end: number
      let edge: number | undefined
      if (setting === 'bar') {
        const nextBar = score.measures[engine.measureAt(p) + 1]
        end = nextBar?.startMs ?? score.endMs
        edge = nextBar && barLeft.get(glyphOf(nextBar.id))
      } else {
        const beats = score.beats
        let i = beats.length - 1
        while (i > 0 && beats[i].ms > p + 1) i--
        end = beats[i + Number(setting)]?.ms ?? score.endMs
      }
      // Cover every note that starts before `end`: up to just left of the first note at or after it.
      const from = locate(p).a
      let k = stops.length
      for (let i = stops.indexOf(from); i < stops.length; i++) if (stops[i].onMs >= end - 0.5) { k = i; break }
      const next = stops[k]
      const cover = (el: HTMLDivElement, box: SystemBox | undefined, right: number) => {
        if (!box || right <= box.musicLeft) {
          el.style.display = 'none'
          return
        }
        el.style.display = 'block'
        el.style.left = `${box.musicLeft}px`
        el.style.top = `${box.top - 4}px`
        el.style.height = `${box.height + 8}px`
        el.style.width = `${Math.min(right, box.right + 6) - box.musicLeft}px`
      }
      // Stop at the barline when hiding whole bars, otherwise just left of the next note (and any accidental).
      const right = next ? (edge !== undefined && edge < next.x ? edge + 1 : next.x - next.head * 1.4) : Infinity
      if (next && next.system === from.system) {
        cover(maskA, systemBoxes[from.system], right)
        maskB.style.display = 'none'
      } else {
        cover(maskA, systemBoxes[from.system], Infinity)
        if (next) cover(maskB, systemBoxes[next.system], right)
        else cover(maskB, systemBoxes[stops[stops.length - 1].system], Infinity)
      }
    }

    /** Shows pages `first` and `first + 1`, each in its own slot; the page that changes turns over. */
    const showPages = (first: number) => {
      const n = bookPages.length
      if (!n) return
      first = Math.max(0, Math.min(first, n - 2))
      if (first === shownFirst) return
      shownFirst = first
      const left = first % 2 ? first + 1 : first
      const right = first % 2 ? first : first + 1
      bookPages.forEach((page, i) => {
        const on = i === left || i === right
        page.classList.toggle('away', !on)
        // A left page showing music after the right one: say so, so it is read second.
        page.classList.toggle('ahead', on && i === left && left > right)
      })
      const nav = navRef.current
      if (nav) {
        ;(nav.children[0] as HTMLButtonElement).disabled = first <= 0
        ;(nav.children[1] as HTMLButtonElement).disabled = first >= n - 2
      }
    }

    const browse = (delta: number) => {
      if (!bookPages.length) return
      browsing = true
      // Browsing shows pages in reading order: an odd page on the left.
      const base = shownFirst % 2 ? shownFirst - 1 : shownFirst
      showPages(base + delta)
    }

    const frame = () => {
      const engine = session.engine
      if (!engine || !stops.length) {
        cursor.style.display = 'none'
        maskA.style.display = maskB.style.display = 'none'
        return
      }
      const p = engine.position
      const { a, x } = locate(p)
      drawMask(p)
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
      if (bookPages.length) {
        // Follow the cursor's page; a browse holds until the cursor moves to another page or playback starts.
        if (a.page !== followPage || jumped || (browsing && engine.running)) {
          followPage = a.page
          browsing = false
          showPages(a.page)
        }
        const visible = bookPages[a.page] && !bookPages[a.page].classList.contains('away')
        cursor.style.visibility = visible ? 'visible' : 'hidden'
      } else if (session.prefs.layout === 'strip') {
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

    // Fingers the hands view plays with, written by each note: printed ones in ink (in place of the engraved
    // digits, hidden meanwhile), suggested ones in grey, the player's own in blue, and a pinned finger that could
    // not be kept with its neighbours marked. Click a number for the next finger the hand can play the note
    // with, cheapest first; right-click it to go back to the printed or suggested finger.
    const SVG = 'http://www.w3.org/2000/svg'
    const drawFingers = () => {
      content.querySelectorAll('.fing-shown').forEach((el) => el.remove())
      const shownFingers = session.fingering
      const score = session.score
      content.classList.toggle('fing-live', !!shownFingers && !!score)
      if (!shownFingers || !score) return
      // Chords stack their numbers above (right hand) or below (left hand) the whole chord, top note on top.
      const groups = new Map<Element, Array<{ glyph: string; head: SVGGraphicsElement }>>()
      for (const glyph of shownFingers.keys()) {
        const el = els.get(glyph)
        const head = el?.querySelector('.notehead') as SVGGraphicsElement | null
        if (!el || !head) continue
        const key = el.closest('g.chord') ?? el
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key)!.push({ glyph, head })
      }
      for (const [group, list] of groups) {
        const boxes = list.map((n) => ({ ...n, box: n.head.getBBox() })).sort((a, b) => a.box.y - b.box.y)
        const h = boxes[0].box.height
        const first = score.byGlyph.get(boxes[0].glyph)?.[0]
        const below = first ? handOf(score, first.staff) === 'left' : false
        const x = boxes.reduce((s, b) => s + b.box.x + b.box.width / 2, 0) / boxes.length
        // Outside the staff, clear of the noteheads, as fingering is engraved.
        const lines = [...(boxes[0].head.closest('g.staff')?.querySelectorAll(':scope > path') ?? [])].slice(0, 5) as SVGGraphicsElement[]
        const lineTop = lines.length === 5 ? lines[0].getBBox().y : Infinity
        const lineBottom = lines.length === 5 ? lines[4].getBBox().y : -Infinity
        const top = Math.min(boxes[0].box.y, lineTop - h * 0.4)
        const bottom = Math.max(boxes[boxes.length - 1].box.y + boxes[boxes.length - 1].box.height, lineBottom + h * 0.4)
        const parent = boxes[0].head.parentNode as Element
        boxes.forEach((b, i) => {
          const sf = shownFingers.get(b.glyph)!
          const t = document.createElementNS(SVG, 'text')
          t.setAttribute('class', `fing-shown fing-${sf.source}${sf.conflict ? ' fing-conflict' : ''}`)
          t.dataset.glyph = b.glyph
          t.setAttribute('x', String(x))
          t.setAttribute('y', String(below ? bottom + h * (1.5 + 1.15 * i) : top - h * (0.45 + 1.15 * (boxes.length - 1 - i))))
          t.setAttribute('font-size', String(h * 1.45))
          t.setAttribute('text-anchor', 'middle')
          t.textContent = String(sf.finger)
          const tip = document.createElementNS(SVG, 'title')
          const others = sf.choices.slice(0, sf.good).filter((f) => f !== sf.finger)
          const why = sf.source === 'user' ? 'your choice' : sf.source === 'printed' ? 'printed' : 'suggested'
          const clash = sf.conflict ? ` The ${sf.conflict.from === 'user' ? 'chosen' : 'printed'} ${sf.conflict.finger} conflicts with the surrounding notes.` : ''
          tip.textContent = `Finger ${sf.finger} (${why}${others.length ? ` · alternatives ${others.join(', ')}` : ''}).${clash} Click to change the finger or right-click to reset it.`
          t.append(tip)
          ;(group === b.head.closest('g.chord') ? parent : b.head.parentNode as Element).append(t)
        })
      }
    }
    const fingerAt = (e: MouseEvent) => (e.target as Element).closest('.fing-shown') as SVGTextElement | null
    const onFingerMenu = (e: MouseEvent) => {
      const t = fingerAt(e)
      if (!t) return
      e.preventDefault()
      session.pinFinger(t.dataset.glyph!, null)
    }
    content.addEventListener('contextmenu', onFingerMenu)

    const onClick = (e: MouseEvent) => {
      const fing = fingerAt(e)
      if (fing) {
        const glyph = fing.dataset.glyph!
        const sf = session.fingering?.get(glyph)
        if (!sf) return
        // The next playable finger, cheapest first; round again to the suggestion.
        const ring: Finger[] = sf.choices
        if (ring.length < 2) return
        session.pinFinger(glyph, ring[(ring.indexOf(sf.finger) + 1) % ring.length])
        return
      }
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

    const [prevPages, nextPages] = [...navRef.current!.children] as HTMLButtonElement[]
    const onPrev = () => browse(-2)
    const onNext = () => browse(2)
    prevPages.addEventListener('click', onPrev)
    nextPages.addEventListener('click', onNext)

    let resizeTimer = 0
    const ro = new ResizeObserver(() => {
      const { layout } = session.prefs
      const wider = Math.abs(scroll.clientWidth - renderedWidth) >= 24
      const taller = Math.abs(scroll.clientHeight - renderedHeight) >= 24
      if (layout === 'strip' || !(wider || (layout === 'book' && taller))) return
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
      session.on('fingering', drawFingers),
    ]
    render()
    return () => {
      prevPages.removeEventListener('click', onPrev)
      nextPages.removeEventListener('click', onNext)
      offs.forEach((off) => off())
      ro.disconnect()
      clearTimeout(resizeTimer)
      clearTimeout(markTimer)
      content.removeEventListener('click', onClick)
      content.removeEventListener('contextmenu', onFingerMenu)
    }
  }, [session])

  return (
    <div className="staff" ref={scrollRef}>
      <div className="staff-content" ref={contentRef} />
      <div className="read-masks" ref={masksRef} aria-hidden>
        <div className="read-mask" />
        <div className="read-mask" />
      </div>
      <div className="staff-cursor" ref={cursorRef} />
      <div className="staff-marks" ref={marksRef} aria-live="polite" />
      <div className="cursor-hint" ref={hintRef} role="status" />
      <div className="book-nav" ref={navRef}>
        <button type="button" aria-label="Previous pages" title="Previous pages">‹</button>
        <button type="button" aria-label="Next pages" title="Next pages">›</button>
      </div>
    </div>
  )
}
