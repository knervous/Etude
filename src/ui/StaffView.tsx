import { useEffect, useRef } from 'react'
import type { Result, Step } from '../practice/engine'
import type { Session } from '../session'
import { describeMiss, diatonic, fromWritten, nameOf, onStaff, spell, type KeyPreference, type Spelled } from '../score/pitch'
import { glyphOf, type ScoreNote } from '../score/types'
import { handOf } from '../score/build'
import type { Finger } from '../hands/rig'
import './staffPlayed.css'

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

/** One staff of a system, as engraved: what placing a played note on it needs. */
interface StaffGeometry {
  /** The five lines, top to bottom (content px). */
  lines: number[]
  space: number
  /** Clefs along the system: where each starts, the pitch it names (diatonic) and the height of that line. */
  clefs: Array<{ x: number; pitch: number; y: number }>
  /** Key signatures along the system: where each starts and the accidental each letter takes (C = 0 ... B = 6). */
  keys: Array<{ x: number; accidentals: number[] }>
}

/** SMuFL clefs by code point: the pitch (diatonic) of the line they sit on, octave variants included. */
const CLEF_PITCH: Record<string, number> = {
  '50': 32, '51': 18, '52': 25, '53': 39, '54': 46, '5C': 28, '5D': 21, '62': 24, '63': 10, '64': 17, '65': 31, '66': 38,
}
/** Letters (C = 0) in the order a key signature adds sharps, and flats. */
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3]
const lineY = (d: string | null) => Number(/^M\s*[-\d.]+[\s,]+([-\d.]+)/.exec(d ?? '')?.[1] ?? NaN)
const hrefOf = (use: Element | null) => use?.getAttribute('xlink:href') ?? use?.getAttribute('href') ?? ''

/** Engraved score with a play cursor. Notes are coloured by result as the engine judges them. */
export function StaffView({ session }: { session: Session }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const cursorRef = useRef<HTMLDivElement>(null)
  const marksRef = useRef<HTMLDivElement>(null)
  const hintRef = useRef<HTMLDivElement>(null)
  const masksRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLDivElement>(null)
  const playedRef = useRef<HTMLDivElement>(null)
  const labelsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const scroll = scrollRef.current!
    const content = contentRef.current!
    const cursor = cursorRef.current!
    const marks = marksRef.current!
    const hintEl = hintRef.current!
    const [maskA, maskB] = [...masksRef.current!.children] as HTMLDivElement[]
    const played = playedRef.current!
    const labels = labelsRef.current!

    // On the strip, each part's name stays at the left edge while the music scrolls by, like a row header, once
    // the score's own names have scrolled away. The part being practised is marked.
    const markMine = () => {
      for (const el of labels.children) el.classList.toggle('mine', Number((el as HTMLElement).dataset.part) === session.partIndex)
    }
    const followStrip = () => {
      if (!labels.childElementCount) return
      labels.style.transform = `translateX(${scroll.scrollLeft}px)`
      labels.classList.toggle('shown', scroll.scrollLeft > 24)
    }
    const stripLabels = () => {
      labels.replaceChildren()
      const score = session.score
      if (!score || session.prefs.layout !== 'strip' || score.parts.length < 2) return
      // The staves of the first bar, in order: staff n is the nth.
      const staves = [...(content.querySelector('g.measure')?.children ?? [])].filter((c) => c.classList.contains('staff'))
      const base = content.getBoundingClientRect()
      const span = (staff: number): [number, number] | null => {
        const lines = [...(staves[staff - 1]?.children ?? [])].filter((c) => c.tagName.toLowerCase() === 'path').slice(0, 5)
        if (!lines.length) return null
        const boxes = lines.map((l) => l.getBoundingClientRect())
        return [Math.min(...boxes.map((b) => b.top)) - base.top, Math.max(...boxes.map((b) => b.bottom)) - base.top]
      }
      for (const part of score.parts) {
        const spans = part.staves.map(span).filter((x): x is [number, number] => !!x)
        if (!spans.length) continue
        const top = Math.min(...spans.map((x) => x[0]))
        const bottom = Math.max(...spans.map((x) => x[1]))
        const label = document.createElement('div')
        label.className = 'strip-label'
        label.dataset.part = String(part.index)
        label.textContent = part.name
        Object.assign(label.style, { top: `${top + content.offsetTop}px`, height: `${Math.max(16, bottom - top)}px` })
        labels.append(label)
      }
      markMine()
      followStrip()
    }
    scroll.addEventListener('scroll', followStrip, { passive: true })
    const onLabel = (e: MouseEvent) => {
      const label = (e.target as Element).closest<HTMLElement>('.strip-label')
      if (label) session.setPart(Number(label.dataset.part))
    }
    labels.addEventListener('click', onLabel)

    // The part being practised, which the keyboard and roll below follow, marked on the page: a band behind its
    // staves on every system, from its name across, and the other parts faded. Clicking a part's row (anywhere but a
    // note) makes it the one practised.
    const SVG_NS = 'http://www.w3.org/2000/svg'
    type Row = { system: SVGGElement; x: number; width: number; staves: Array<[number, number] | null> }
    let rows: Row[] = []
    let markedPart = -1
    const staffGroups = (measure: Element) => [...measure.children].filter((c) => c.classList.contains('staff'))
    const linesOf = (staff: Element | undefined): [number, number] | null => {
      const lines = [...(staff?.children ?? [])].filter((c) => c.tagName.toLowerCase() === 'path').slice(0, 5) as SVGGraphicsElement[]
      if (lines.length < 5) return null
      const boxes = lines.map((l) => l.getBBox())
      return [Math.min(...boxes.map((b) => b.y)), Math.max(...boxes.map((b) => b.y + b.height))]
    }
    /** Each system's extent and its staves' top and bottom lines, in the system's own units. */
    const measureRows = () => {
      rows = []
      for (const system of content.querySelectorAll<SVGGElement>('g.system')) {
        const measure = system.querySelector('g.measure')
        if (!measure) continue
        const box = system.getBBox()
        rows.push({ system, x: box.x, width: box.width, staves: staffGroups(measure).map(linesOf) })
      }
    }
    /** A part's row on a system: from above its top staff to below its bottom one, and the room left around it. */
    const rowSpan = (row: Row, staves: number[]): [number, number, number] | null => {
      const lines = staves.map((n) => row.staves[n - 1]).filter((x): x is [number, number] => !!x)
      if (!lines.length) return null
      const pad = (lines[0][1] - lines[0][0]) * 0.45
      return [Math.min(...lines.map((l) => l[0])) - pad, Math.max(...lines.map((l) => l[1])) + pad, pad]
    }
    const rect = (cls: string, attrs: Record<string, number>) => {
      const el = document.createElementNS(SVG_NS, 'rect')
      el.setAttribute('class', cls)
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
      return el
    }
    const markPart = (force = false) => {
      const score = session.score
      const index = score && score.parts.length > 1 ? session.partIndex : -1
      if (!force && index === markedPart) return
      markedPart = index
      content.querySelectorAll('.part-band, .part-bar').forEach((el) => el.remove())
      content.querySelectorAll('g.staff.other-part').forEach((el) => el.classList.remove('other-part'))
      const part = index >= 0 ? score?.parts[index] : undefined
      if (!part) return
      for (const measure of content.querySelectorAll('g.measure')) {
        staffGroups(measure).forEach((staff, i) => {
          if (!part.staves.includes(i + 1)) staff.classList.add('other-part')
        })
      }
      for (const row of rows) {
        const span = rowSpan(row, part.staves)
        if (!span) continue
        const [top, bottom, pad] = span
        row.system.prepend(
          rect('part-band', { x: row.x - pad, y: top, width: row.width + 2 * pad, height: bottom - top, rx: pad * 0.5 }),
          rect('part-bar', { x: row.x - pad, y: top, width: pad * 0.4, height: bottom - top, rx: pad * 0.2 }),
        )
      }
    }
    /** The part whose row is under a click: the one whose staves are nearest, within the room around them. */
    const partAt = (e: MouseEvent): number | null => {
      const score = session.score
      if (!score || score.parts.length < 2) return null
      let best: { index: number; distance: number } | null = null
      for (const row of rows) {
        const ctm = row.system.getScreenCTM()
        if (!ctm) continue
        const at = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse())
        for (const part of score.parts) {
          const span = rowSpan(row, part.staves)
          if (!span || at.x < row.x - span[2] || at.x > row.x + row.width + span[2]) continue
          const [top, bottom, pad] = [span[0] + span[2], span[1] - span[2], span[2]]
          const distance = at.y < top ? top - at.y : at.y > bottom ? at.y - bottom : 0
          if (distance <= pad && (!best || distance < best.distance)) best = { index: part.index, distance }
        }
      }
      return best?.index ?? null
    }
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
      stripLabels()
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
      systemEls = []
      for (const [el, box] of systems) systemEls[box.index] = el
      geometry.clear()
      played.replaceChildren()
      held.clear()
      // Played notes go on the hands' staves: the first part with two staves, upper right and lower left.
      const right = score.staves.findIndex((st) => handOf(score, st) === 'right')
      const left = score.staves.findIndex((st) => handOf(score, st) === 'left')
      handStaves = right >= 0 && left >= 0 ? [right, left] : [0, Math.max(0, score.staves.length - 1)]
      barLeft.clear()
      content.querySelectorAll('g.measure').forEach((m) => barLeft.set(m.id, m.getBoundingClientRect().left - base.left))
      measureRows()
      markPart(true)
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
      syncPlayed()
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
        played.style.visibility = 'hidden'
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
      placePlayed(a, x)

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
      played.style.visibility = cursor.style.visibility || 'visible'
    }

    // The keys being held, drawn faintly where the cursor is: from middle C up on the right hand's staff, the rest
    // on the left hand's, by the clef and key signature in force there. They follow the cursor while held and
    // fade where they are when let go.
    let systemEls: Element[] = []
    const geometry = new Map<number, StaffGeometry[]>()
    const held = new Map<number, { el: HTMLDivElement; layout: string }>()
    let handStaves: [number, number] = [0, 0]
    let showingPlayed = session.prefs.showPlayed

    const geometryOf = (system: number): StaffGeometry[] => {
      const known = geometry.get(system)
      if (known) return known
      const staves: StaffGeometry[] = []
      const sys = systemEls[system]
      const base = content.getBoundingClientRect()
      for (const measure of sys?.querySelectorAll('g.measure') ?? []) {
        ;[...measure.children].filter((c) => c.classList.contains('staff')).forEach((staff, n) => {
          const paths = [...staff.children].filter((c) => c.tagName.toLowerCase() === 'path').slice(0, 5)
          if (!staves[n]) {
            if (paths.length < 5) return
            const lines = paths.map((path) => {
              const r = path.getBoundingClientRect()
              return r.top + r.height / 2 - base.top
            })
            staves[n] = { lines, space: (lines[4] - lines[0]) / 4, clefs: [], keys: [] }
          }
          const geo = staves[n]
          const units = paths.map((path) => lineY(path.getAttribute('d')))
          for (const clef of staff.querySelectorAll('g.clef')) {
            const use = clef.querySelector('use')
            const pitch = CLEF_PITCH[/E0([56][0-9A-F])/i.exec(hrefOf(use))?.[1]?.toUpperCase() ?? '']
            if (pitch === undefined) continue
            // The line the clef names is the one its glyph is drawn on.
            const cy = Number(/translate\(\s*[-\d.]+[\s,]+([-\d.]+)/.exec(use?.getAttribute('transform') ?? '')?.[1] ?? NaN)
            let line = ({ 4: 3, 3: 1, 0: 2 } as Record<number, number>)[pitch % 7] ?? 3
            if (units.length === 5 && Number.isFinite(cy)) line = units.reduce((best, u, i) => (Math.abs(u - cy) < Math.abs(units[best] - cy) ? i : best), 0)
            geo.clefs.push({ x: clef.getBoundingClientRect().left - base.left, pitch, y: geo.lines[line] })
          }
          for (const key of staff.querySelectorAll('g.keySig')) {
            const signs = [...key.querySelectorAll('use')].map(hrefOf)
            const accidentals = [0, 0, 0, 0, 0, 0, 0]
            SHARP_ORDER.slice(0, signs.filter((h) => h.includes('E262')).length).forEach((l) => (accidentals[l] = 1))
            FLAT_ORDER.slice(0, signs.filter((h) => h.includes('E260')).length).forEach((l) => (accidentals[l] = -1))
            geo.keys.push({ x: key.getBoundingClientRect().left - base.left, accidentals })
          }
        })
      }
      for (const geo of staves) {
        geo?.clefs.sort((p, q) => p.x - q.x)
        geo?.keys.sort((p, q) => p.x - q.x)
      }
      geometry.set(system, staves)
      return staves
    }

    const placePlayed = (a: Stop, x: number) => {
      if (!held.size) return
      const staves = geometryOf(a.system)
      const notes = [...held].map(([pitch, h]) => {
        const n = staves.length > 1 ? handStaves[pitch >= 60 ? 0 : 1] : 0
        const geo = staves[n] ?? staves[0]
        if (!geo) return null
        const clef = geo.clefs.findLast((c) => c.x <= x + 1) ?? geo.clefs[0] ?? { pitch: 32, y: geo.lines[3] }
        const key = geo.keys.findLast((k) => k.x <= x + 1)?.accidentals ?? [0, 0, 0, 0, 0, 0, 0]
        const { steps, letter, sign } = onStaff(pitch, clef.pitch, key)
        return { h, n, geo, step: letter, y: clef.y - (steps * geo.space) / 2, sign }
      }).filter((p) => p !== null)
      // Notes a step apart sit side by side, the upper one to the right, as a second is engraved.
      notes.sort((p, q) => p.n - q.n || p.step - q.step)
      const shifted = notes.map(() => false)
      notes.forEach((p, i) => {
        const below = notes[i - 1]
        if (below && below.n === p.n && p.step - below.step === 1 && !shifted[i - 1]) shifted[i] = true
      })
      notes.forEach(({ h, geo, y, sign }, i) => {
        const w = a.head
        const space = geo.space
        const dx = shifted[i] ? w : 0
        h.el.style.transform = `translateX(${x}px)`
        const layout = `${a.system}|${y.toFixed(1)}|${dx}|${sign}|${w.toFixed(1)}`
        if (layout === h.layout) return
        h.layout = layout
        const part = (cls: string, style: Partial<CSSStyleDeclaration>, text = '') => {
          const d = document.createElement('div')
          d.className = cls
          Object.assign(d.style, style)
          d.textContent = text
          return d
        }
        const parts = [part('played-head', { left: `${dx - w / 2}px`, top: `${y - space / 2}px`, width: `${w}px`, height: `${space}px` })]
        const [top, bottom] = [geo.lines[0], geo.lines[4]]
        for (let ly = top - space; ly >= y - space * 0.3; ly -= space) parts.push(part('played-ledger', { left: `${dx - w * 0.8}px`, top: `${ly}px`, width: `${w * 1.6}px` }))
        for (let ly = bottom + space; ly <= y + space * 0.3; ly += space) parts.push(part('played-ledger', { left: `${dx - w * 0.8}px`, top: `${ly}px`, width: `${w * 1.6}px` }))
        if (sign) parts.push(part('played-acc', { left: `${-w / 2 - space * 1.15}px`, top: `${y - space * 1.1}px`, fontSize: `${space * 2}px` }, sign))
        h.el.replaceChildren(...parts)
      })
    }

    const syncPlayed = () => {
      showingPlayed = session.prefs.showPlayed
      const on = showingPlayed && !!session.score
      played.style.display = on ? '' : 'none'
      if (!on) {
        played.replaceChildren()
        held.clear()
        return
      }
      for (const [pitch, h] of held) {
        if (session.held.has(pitch)) continue
        // Let go: it fades out where it is, and a new press of the key starts a new note.
        h.el.classList.add('gone')
        held.delete(pitch)
        window.setTimeout(() => h.el.remove(), 500)
      }
      for (const pitch of session.held.keys()) {
        if (held.has(pitch)) continue
        const el = document.createElement('div')
        el.className = 'played-note'
        played.append(el)
        held.set(pitch, { el, layout: '' })
      }
      const engine = session.engine
      if (engine && stops.length) {
        const { a, x } = locate(engine.position)
        placePlayed(a, x)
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
      if (session.prefs.missLabel) {
        add('miss-label', { left: `${x + w / 2}px`, top: `${Math.min(cy, lines[0] ?? cy) - space * 2.6}px` }, describeMiss(pitch, near.pitch, want, prefer))
      }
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
      if (!list?.length) {
        const part = partAt(e)
        if (part !== null && part !== session.partIndex) session.setPart(part)
        return
      }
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
      session.on('played', syncPlayed),
      session.on('change', () => {
        if (session.prefs.showPlayed !== showingPlayed) syncPlayed()
        if (!session.prefs.missLabel) marks.querySelector('.miss-label')?.remove()
        markMine()
        markPart()
      }),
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
      scroll.removeEventListener('scroll', followStrip)
      labels.removeEventListener('click', onLabel)
    }
  }, [session])

  return (
    <div className="staff" ref={scrollRef}>
      <div className="staff-content" ref={contentRef} />
      <div className="strip-labels" ref={labelsRef} aria-hidden />
      <div className="read-masks" ref={masksRef} aria-hidden>
        <div className="read-mask" />
        <div className="read-mask" />
      </div>
      <div className="staff-cursor" ref={cursorRef} />
      <div className="played-notes" ref={playedRef} aria-hidden />
      <div className="staff-marks" ref={marksRef} aria-live="polite" />
      <div className="cursor-hint" ref={hintRef} role="status" />
      <div className="book-nav" ref={navRef}>
        <button type="button" aria-label="Previous pages" title="Previous pages">‹</button>
        <button type="button" aria-label="Next pages" title="Next pages">›</button>
      </div>
    </div>
  )
}
