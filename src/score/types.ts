/** Times are in score milliseconds: the piece's own tempo, before the practice tempo factor. */
export interface ScoreNote {
  /** Unique per played note: the second pass of a repeat has its own id (`<glyph>-rend2`). */
  id: string
  /** Id of the engraved note in the SVG, shared by every pass of a repeat. */
  glyph: string
  staff: number
  layer: number
  part: number
  pitch: number
  onMs: number
  /** Sounding length, including any notes tied onto this one. */
  durMs: number
  measure: number
  grace: boolean
  /** Ids of the notes tied onto this one; they are drawn but never played separately. */
  tied: string[]
  /** Finger printed in the score (1 = thumb … 5 = little finger), if any. */
  finger?: number
  /** Written letter (c–b), so the note can be named as it is spelled (F♯ rather than G♭). */
  pname?: string
}

export interface Part {
  index: number
  name: string
  staves: number[]
  /** General MIDI program (0-127) from the score, if it gave one. */
  program: number
}

/** A bar as played: a repeated bar appears once per pass, in playing order. */
export interface Measure {
  id: string
  /** Position in playing order. */
  index: number
  /** Index of the engraved bar this pass plays. */
  notated: number
  /** Pass number through this bar: 1, or 2+ for a repeat. */
  pass: number
  label: string
  startMs: number
  /** Start in quarter notes from the beginning. */
  startQ: number
  meter: { count: number; unit: number }
}

export interface Beat {
  ms: number
  /** First beat of the bar. */
  downbeat: boolean
  measure: number
  /** 1-based beat number within the bar. */
  number: number
}

/** A stretch of score time with the sustain pedal down, as marked, for one part. */
export interface PedalSpan {
  part: number
  onMs: number
  offMs: number
}

/** Every instant at which some note starts, with the ids that start there (all staves). */
export interface Onset {
  onMs: number
  ids: string[]
}

export interface Score {
  parts: Part[]
  staves: number[]
  measures: Measure[]
  /** Playable notes (tie continuations folded in), sorted by onMs then pitch. */
  notes: ScoreNote[]
  onsets: Onset[]
  /** Maps tie-continuation ids to the id of the note they extend (played ids, so each pass has its own). */
  tieHead: Map<string, string>
  /** Every played note drawn by each SVG note id, tie continuations included. */
  byGlyph: Map<string, ScoreNote[]>
  endMs: number
  /** Opening tempo in quarter notes per minute, as marked (before the practice tempo). */
  bpm: number
  /** Metronome beats: quarter notes in simple time, dotted quarters in 6/8, 9/8 and 12/8. */
  beats: Beat[]
  /** Sustain pedal as marked (Ped. … ✱), sorted by onMs. A change ends one span where the next begins. */
  pedal: PedalSpan[]
  minPitch: number
  maxPitch: number
}

/** The engraved id behind a played id: Verovio names later passes of a repeat `<id>-rend2`, `-rend3`... */
export function glyphOf(id: string): string {
  const i = id.indexOf('-rend')
  return i < 0 ? id : id.slice(0, i)
}

/** "12", or "12 (2nd time)" for a later pass of a repeat. */
export function barName(m: Measure | undefined, fallback = ''): string {
  if (!m) return fallback
  if (m.pass < 2) return m.label
  return `${m.label} (${m.pass === 2 ? '2nd' : m.pass === 3 ? '3rd' : `${m.pass}th`} time)`
}

/** Compact bar label: a prime marks a later pass of a repeat (12′). */
export function barShort(m: Measure | undefined, fallback = ''): string {
  if (!m) return fallback
  return m.pass < 2 ? m.label : m.label + '′'.repeat(m.pass - 1)
}
