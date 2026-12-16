import { readMei, type MeiPedal } from './mei'
import { glyphOf, type Beat, type Measure, type Onset, type Part, type PedalSpan, type Score, type ScoreNote } from './types'

/** The subset of the Verovio toolkit used to build a score, so tests can pass a real or fake one. */
export interface ToolkitLike {
  getMEI(): string
  renderToTimemap(options?: { includeMeasures?: boolean }): Array<{
    tstamp: number
    qstamp?: number
    tempo?: number
    on?: string[]
    measureOn?: string
  }>
  getMIDIValuesForElement(id: string): { time: number; duration: number; pitch: number }
}

export function buildScore(tk: ToolkitLike): Score {
  const mei = readMei(tk.getMEI())
  const timemap = tk.renderToTimemap({ includeMeasures: true })

  // Tie chains, between engraved notes: every continuation points at the first note of its chain.
  const tieGlyph = new Map<string, string>()
  for (const [start, end] of mei.ties) {
    if (!end) continue
    let head = start
    while (tieGlyph.has(head)) head = tieGlyph.get(head)!
    tieGlyph.set(end, head)
  }

  const staffPart = new Map<number, number>()
  const parts: Part[] = mei.parts.map((p, index) => {
    for (const s of p.staves) staffPart.set(s, index)
    return { index, name: p.name, staves: p.staves, program: p.program }
  })

  // The timemap follows repeats: later passes use ids like `<id>-rend2` that are in neither the MEI nor the SVG.
  // Measures and notes are kept in playing order, each pass its own, and point back at what is engraved.
  const measureIndex = new Map(mei.measures.map((m, i) => [m.id, i]))
  const measures: Measure[] = []
  const played = new Map<string, number>()
  const passes = new Map<string, number>()
  const byId = new Map<string, ScoreNote>()
  const tieHead = new Map<string, string>()
  const notes: ScoreNote[] = []
  const onsets: Onset[] = []
  let current = 0
  let endMs = 0

  for (const entry of timemap) {
    if (entry.measureOn !== undefined) {
      const known = played.get(entry.measureOn)
      if (known !== undefined) current = known
      else {
        const base = glyphOf(entry.measureOn)
        const notated = measureIndex.get(base) ?? Math.min(measures.length, mei.measures.length - 1)
        const pass = (passes.get(base) ?? 0) + 1
        passes.set(base, pass)
        current = measures.length
        played.set(entry.measureOn, current)
        measures.push({
          id: entry.measureOn,
          index: current,
          notated,
          pass,
          label: mei.measures[notated]?.label ?? String(notated + 1),
          startMs: entry.tstamp,
          startQ: entry.qstamp ?? 0,
          meter: mei.measures[notated]?.meter ?? { count: 4, unit: 4 },
        })
      }
    }
    if (!entry.on?.length) continue
    const ids: string[] = []
    for (const id of entry.on) {
      const glyph = glyphOf(id)
      const info = mei.notes.get(glyph)
      if (!info) continue
      const midi = tk.getMIDIValuesForElement(id)
      if (!midi || typeof midi.pitch !== 'number') continue
      const headGlyph = tieGlyph.get(glyph)
      if (headGlyph) {
        const headNote = byId.get(headGlyph + id.slice(glyph.length)) ?? byId.get(headGlyph)
        // Only fold a continuation into a head that is still sounding (a repeat can separate them).
        if (headNote && headNote.onMs + headNote.durMs >= entry.tstamp - 50) {
          headNote.tied.push(id)
          tieHead.set(id, headNote.id)
          headNote.durMs = Math.max(headNote.durMs, entry.tstamp + midi.duration - headNote.onMs)
          endMs = Math.max(endMs, headNote.onMs + headNote.durMs)
          ids.push(id)
          continue
        }
      }
      const note: ScoreNote = {
        id,
        glyph,
        staff: info.staff,
        layer: info.layer,
        part: staffPart.get(info.staff) ?? 0,
        pitch: midi.pitch,
        onMs: entry.tstamp,
        durMs: Math.max(midi.duration, 1),
        measure: current,
        grace: info.grace,
        tied: [],
        ...(mei.fingerings.has(glyph) ? { finger: mei.fingerings.get(glyph) } : {}),
        ...(info.pname ? { pname: info.pname } : {}),
      }
      byId.set(id, note)
      notes.push(note)
      ids.push(id)
      endMs = Math.max(endMs, note.onMs + note.durMs)
    }
    if (ids.length) onsets.push({ onMs: entry.tstamp, ids })
  }

  const tempoMap = timemap.filter((e) => typeof e.qstamp === 'number').map((e) => ({ q: e.qstamp!, ms: e.tstamp }))
  const beats = beatGrid(measures, tempoMap, endMs)
  notes.sort((a, b) => a.onMs - b.onMs || a.pitch - b.pitch)
  const byGlyph = new Map<string, ScoreNote[]>()
  for (const n of notes) {
    for (const g of new Set([n.glyph, ...n.tied.map(glyphOf)])) {
      const list = byGlyph.get(g)
      if (list) list.push(n)
      else byGlyph.set(g, [n])
    }
  }
  const pedal = pedalSpans(mei.pedals, measures, tempoMap, staffPart, byGlyph, endMs)
  const pitches = notes.map((n) => n.pitch)
  const staves = [...new Set(parts.flatMap((p) => p.staves))].sort((a, b) => a - b)
  if (!parts.length) parts.push({ index: 0, name: 'Score', staves, program: 0 })
  return {
    parts,
    staves,
    measures,
    notes,
    onsets,
    tieHead,
    byGlyph,
    endMs,
    bpm: timemap.find((e) => typeof e.tempo === 'number')?.tempo ?? 120,
    beats,
    pedal,
    minPitch: pitches.length ? Math.min(...pitches) : 60,
    maxPitch: pitches.length ? Math.max(...pitches) : 72,
  }
}

/** The staves of every part but `partIndex`: what a view of that one part leaves out. */
export function otherStaves(score: Score, partIndex: number): number[] {
  const part = score.parts[partIndex]
  return part ? score.staves.filter((s) => !part.staves.includes(s)) : []
}

/** The hand chosen for a part on one staff, or none: on two staves the staves decide, and Both leaves it to the part's range. */
export function singleHand(score: Score, partIndex: number, hands: 'both' | 'right' | 'left'): 'right' | 'left' | undefined {
  const part = score.parts[partIndex]
  return part && part.staves.length !== 2 && hands !== 'both' ? hands : undefined
}

/** Upper staff of a two-staff part is the right hand, lower is the left. */
export function handOf(score: Score, staff: number): 'right' | 'left' | null {
  const part = score.parts.find((p) => p.staves.includes(staff))
  if (!part || part.staves.length !== 2) return null
  return staff === part.staves[0] ? 'right' : 'left'
}

/** Converts quarter-note positions to milliseconds by interpolating the timemap (tempo changes included). */
export function qToMs(tempoMap: Array<{ q: number; ms: number }>, q: number): number {
  if (!tempoMap.length) return q * 500
  let i = 0
  while (i < tempoMap.length - 1 && tempoMap[i + 1].q <= q) i++
  const a = tempoMap[i]
  const b = tempoMap[i + 1] ?? (i > 0 ? tempoMap[i - 1] : undefined)
  if (!b || b.q === a.q) return a.ms + (q - a.q) * 500
  return a.ms + ((q - a.q) * (b.ms - a.ms)) / (b.q - a.q)
}

/**
 * The pedal marks as spans of time, per part, following the playing order (a mark in a repeated bar counts on
 * every pass). A change ends one span and starts the next at the same moment; a press with no release holds to
 * the end.
 */
export function pedalSpans(
  marks: MeiPedal[],
  measures: Measure[],
  tempoMap: Array<{ q: number; ms: number }>,
  staffPart: ReadonlyMap<number, number>,
  byGlyph: ReadonlyMap<string, ScoreNote[]>,
  endMs: number,
): PedalSpan[] {
  if (!marks.length) return []
  const byMeasure = new Map<number, MeiPedal[]>()
  for (const p of marks) {
    const list = byMeasure.get(p.measure)
    if (list) list.push(p)
    else byMeasure.set(p.measure, [p])
  }
  const order = { up: 0, bounce: 1, down: 2 } as const
  const events: Array<{ part: number; ms: number; dir: MeiPedal['dir'] }> = []
  for (const m of measures) {
    const next = measures[m.index + 1]?.startMs ?? endMs
    for (const p of byMeasure.get(m.notated) ?? []) {
      const ms = p.tstamp !== undefined
        ? qToMs(tempoMap, m.startQ + ((p.tstamp - 1) * 4) / m.meter.unit)
        : byGlyph.get(p.startid!)?.find((n) => n.measure === m.index)?.onMs
      if (ms === undefined || !Number.isFinite(ms)) continue
      events.push({ part: staffPart.get(p.staff) ?? 0, ms: Math.min(Math.max(ms, m.startMs), next), dir: p.dir })
    }
  }
  // At the same moment a release comes before a press, so "✱ Ped." reads as a change.
  events.sort((a, b) => a.ms - b.ms || order[a.dir] - order[b.dir])
  const spans: PedalSpan[] = []
  const open = new Map<number, number>()
  const close = (part: number, at: number) => {
    const from = open.get(part)
    if (from !== undefined && at > from) spans.push({ part, onMs: from, offMs: at })
    open.delete(part)
  }
  for (const e of events) {
    if (e.dir === 'up') close(e.part, e.ms)
    else if (open.get(e.part) !== e.ms) {
      // A press while held (a missing release) or a change: the old span ends here and a new one begins.
      close(e.part, e.ms)
      open.set(e.part, e.ms)
    }
  }
  for (const part of [...open.keys()]) close(part, Math.max(endMs, open.get(part)! + 1))
  return spans.sort((a, b) => a.onMs - b.onMs || a.part - b.part)
}

export function beatGrid(measures: Measure[], tempoMap: Array<{ q: number; ms: number }>, endMs: number): Beat[] {
  const beats: Beat[] = []
  const endQ = tempoMap.length ? tempoMap[tempoMap.length - 1].q : 0
  measures.forEach((m, i) => {
    const { count, unit } = m.meter
    const compound = unit === 8 && count % 3 === 0 && count > 3
    const beatQ = (4 / unit) * (compound ? 3 : 1)
    const perBar = compound ? count / 3 : count
    const fullQ = beatQ * perBar
    const nextQ = measures[i + 1]?.startQ ?? Math.max(endQ, m.startQ + fullQ)
    const lengthQ = nextQ - m.startQ
    // A short first bar is a pickup: its beats line up with the end of the bar.
    const skipped = i === 0 && lengthQ < fullQ - 1e-6 ? Math.round((fullQ - lengthQ) / beatQ) : 0
    const firstQ = i === 0 && skipped ? nextQ - (perBar - skipped) * beatQ : m.startQ
    for (let k = 0; firstQ + k * beatQ < nextQ - 1e-6 && k < perBar; k++) {
      const ms = qToMs(tempoMap, firstQ + k * beatQ)
      if (ms > endMs + 1) break
      beats.push({ ms, downbeat: k + skipped === 0, measure: i, number: k + skipped + 1 })
    }
  })
  return beats
}
