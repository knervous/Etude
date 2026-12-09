/** Times are in score milliseconds: the piece's own tempo, before the practice tempo factor. */
export interface ScoreNote {
  id: string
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
}

export interface Part {
  index: number
  name: string
  staves: number[]
  /** General MIDI program (0-127) from the score, if it gave one. */
  program: number
}

export interface Measure {
  id: string
  index: number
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
  /** Maps tie-continuation ids to the id of the note they extend. */
  tieHead: Map<string, string>
  endMs: number
  /** Metronome beats: quarter notes in simple time, dotted quarters in 6/8, 9/8 and 12/8. */
  beats: Beat[]
  minPitch: number
  maxPitch: number
}
