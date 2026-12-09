import { readMei } from './mei'
import type { Measure, Onset, Part, Score, ScoreNote } from './types'

/** The subset of the Verovio toolkit used to build a score, so tests can pass a real or fake one. */
export interface ToolkitLike {
  getMEI(): string
  renderToTimemap(options?: { includeMeasures?: boolean }): Array<{
    tstamp: number
    on?: string[]
    measureOn?: string
  }>
  getMIDIValuesForElement(id: string): { time: number; duration: number; pitch: number }
}

export function buildScore(tk: ToolkitLike): Score {
  const mei = readMei(tk.getMEI())
  const timemap = tk.renderToTimemap({ includeMeasures: true })

  // Tie chains: every continuation points at the first note of its chain.
  const tieHead = new Map<string, string>()
  for (const [start, end] of mei.ties) {
    if (!end) continue
    let head = start
    while (tieHead.has(head)) head = tieHead.get(head)!
    tieHead.set(end, head)
  }

  const staffPart = new Map<number, number>()
  const parts: Part[] = mei.parts.map((p, index) => {
    for (const s of p.staves) staffPart.set(s, index)
    return { index, name: p.name, staves: p.staves, program: p.program }
  })

  const measureIndex = new Map(mei.measures.map((m, i) => [m.id, i]))
  const measures: Measure[] = []
  const byId = new Map<string, ScoreNote>()
  const notes: ScoreNote[] = []
  const onsets: Onset[] = []
  let current = 0
  let endMs = 0

  for (const entry of timemap) {
    if (entry.measureOn !== undefined) {
      current = measureIndex.get(entry.measureOn) ?? measures.length
      if (!measures.some((m) => m.id === entry.measureOn)) {
        measures.push({
          id: entry.measureOn,
          index: current,
          label: mei.measures[current]?.label ?? String(current + 1),
          startMs: entry.tstamp,
        })
      }
    }
    if (!entry.on?.length) continue
    const ids: string[] = []
    for (const id of entry.on) {
      const info = mei.notes.get(id)
      if (!info) continue
      const midi = tk.getMIDIValuesForElement(id)
      if (!midi || typeof midi.pitch !== 'number') continue
      const head = tieHead.get(id)
      if (head) {
        const headNote = byId.get(head)
        if (headNote) {
          headNote.tied.push(id)
          headNote.durMs = Math.max(headNote.durMs, entry.tstamp + midi.duration - headNote.onMs)
          endMs = Math.max(endMs, headNote.onMs + headNote.durMs)
          ids.push(id)
          continue
        }
      }
      const note: ScoreNote = {
        id,
        staff: info.staff,
        layer: info.layer,
        part: staffPart.get(info.staff) ?? 0,
        pitch: midi.pitch,
        onMs: entry.tstamp,
        durMs: Math.max(midi.duration, 1),
        measure: current,
        grace: info.grace,
        tied: [],
      }
      byId.set(id, note)
      notes.push(note)
      ids.push(id)
      endMs = Math.max(endMs, note.onMs + note.durMs)
    }
    if (ids.length) onsets.push({ onMs: entry.tstamp, ids })
  }

  measures.sort((a, b) => a.startMs - b.startMs)
  notes.sort((a, b) => a.onMs - b.onMs || a.pitch - b.pitch)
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
    endMs,
    minPitch: pitches.length ? Math.min(...pitches) : 60,
    maxPitch: pitches.length ? Math.max(...pitches) : 72,
  }
}

/** Upper staff of a two-staff part is the right hand, lower is the left. */
export function handOf(score: Score, staff: number): 'right' | 'left' | null {
  const part = score.parts.find((p) => p.staves.includes(staff))
  if (!part || part.staves.length !== 2) return null
  return staff === part.staves[0] ? 'right' : 'left'
}
