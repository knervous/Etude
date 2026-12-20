import type { VerovioToolkit } from 'verovio/esm'
import { channelForPart, ECHO_CHANNEL, Synth } from './audio/synth'
import { InputHub, type NoteInput } from './input/input'
import { fetchMedia } from './media'
import { PracticeEngine, type BarStats, type Judgement, type Mode, type Result, type Stats, type Step } from './practice/engine'
import { comparePedal, spanAt, type PedalMove, type PedalReport } from './practice/pedal'
import { median, ProgressStore } from './progress/store'
import { readRecent, withRecent, type RecentPiece } from './recent'
import { buildScore } from './score/build'
import { midiToMusicXml } from './score/midiImport'
import { keepFile, keptFile } from './score/fileStore'
import { isLocalId, isMidiFile, localPiece, localPieceId, scoreFileProblem } from './score/scoreFile'
import type { PedalSpan, Score, ScoreNote } from './score/types'
import { getToolkit, loadInto } from './score/verovio'
import { setPin, type ShownFinger } from './hands/pins'
import { viewOf, type SavedPrefs } from './views'
import { isTechnique, techniqueBytes } from './practice/technique'
import type { Finger } from './hands/rig'

export interface PieceEntry {
  id: string
  title: string
  composer: string
  composerUrl?: string
  collection?: string | null
  died: number | null
  difficulty: number | null
  source: string
  sourceUrl: string
  credit: string | null
  licence: string
  file: string
}

export type Hands = 'both' | 'right' | 'left'

/** A technique exercise's score, written out (practice/technique.ts). */
async function exercise(id: string): Promise<ArrayBuffer> {
  const bytes = techniqueBytes(id)
  if (!bytes) throw new Error('Étude can’t generate this exercise.')
  return bytes
}
export interface PracticeSetup {
  mode?: Mode
  tempo?: number
  wholePiece?: boolean
  /** Semitones from the written key (else the piece's saved transposition). */
  transpose?: number
}

export interface Summary {
  pieceId: string
  stats: Stats
  accuracy: number | null
  bars: Map<number, BarStats>
  offsets: number[]
  medianOffset: number | null
  loop: { from: number; to: number } | null
  mode: Mode
  tempo: number
  part: string
  /** Best full-piece accuracy before this pass. */
  previousBest: number | null
  /** The player finished before the end: a partial run, which never counts towards a best. */
  partial?: boolean
  /** How the player's pedalling matched the marks, when the piece has some and the pedal was used. Not scored. */
  pedal?: PedalReport
}
export interface Prefs {
  mode: Mode
  tempo: number
  hands: Hands
  accompany: boolean
  /** sheet: one long page; book: two pages side by side that turn as you play; strip: one line. */
  layout: 'sheet' | 'book' | 'strip'
  /** staff: the notation, with a keyboard under it when `keyboard` is on; roll: falling notes over the keyboard alone. */
  view: 'staff' | 'roll'
  /** Under the staff: the keyboard, with the notes falling onto it when `falling` is on. */
  keyboard: boolean
  falling: boolean
  /** Height of the pane under the staff as a share of the stage, by what it shows (keyboard, falling notes, hands). */
  panes: { keys: number; both: number; hands: number }
  /** The lower pane floats over the staff in a picture-in-picture window; with `pipSwap` the staff floats instead. */
  pip: boolean
  pipSwap: boolean
  /** The floating window's left, top, width and height as shares of the stage. */
  pipRect: { x: number; y: number; w: number; h: number }
  /** Record runs, best scores and practice time. Off by default: nothing is tracked unless asked for. */
  track: boolean
  /** Colours of the notation: printed paper, warm sepia, dark, or black for low light. */
  staffTheme: 'paper' | 'sepia' | 'dark' | 'night'
  /** The keyboard and falling notes in 3D (the hands' keyboard), or flat in 2D. */
  drawing: '3d' | '2d'
  /** 3D keyboard: the hands playing, the falling notes' names, hands drawn half transparent, skin tone, and the camera
   *  held where it is instead of following the music. */
  showHands: boolean
  noteNames: boolean
  /** The roll: each key's lane up it, lit as its key is, fading towards the top. */
  keyLanes: boolean
  seeThrough: boolean
  skinTone: 'neutral' | 'light' | 'medium-light' | 'medium' | 'medium-dark' | 'dark'
  lockCamera: boolean
  /** The pieces opened most recently, newest first: always kept, tracking or not (the home page shows them). */
  recent: RecentPiece[]
  /** Play with the concert grand: remembered, and loaded again as soon as the studio's audio starts. */
  grand: boolean
  /** Hand size for the hands view: sets the drawn hands and how far the fingering lets them stretch. */
  handSize: 'small' | 'medium' | 'large'
  /** Light the keys of the next notes on the keyboard (off by default: read the staff). */
  targets: boolean
  echo: boolean
  zoom: number
  rollSeconds: number
  metronome: boolean
  countIn: boolean
  /** Wait mode: show the keys when stuck (3 s, or after a wrong note). */
  hints: boolean
  /** On a wrong note, a short message on the staff names the note played and the one expected. */
  missLabel: boolean
  /** The keys being held, drawn faintly on the staff at the cursor: right-hand staff from middle C up. */
  showPlayed: boolean
  /** Measured delay between hearing a note and the key press arriving, in ms. */
  latency: number
  /** Read-ahead drill: cover the music up to the next beat, two beats or the end of the bar. */
  readAhead: 'off' | '1' | '2' | 'bar'
  /** Loops: speed up 5% after each clean pass (up to full tempo), ease off after two rough ones. */
  coach: boolean
}

const defaultPrefs: Prefs = {
  mode: 'wait',
  tempo: 0.8,
  hands: 'both',
  accompany: true,
  layout: 'book',
  view: 'staff',
  keyboard: true,
  falling: false,
  panes: { keys: 0.22, both: 0.38, hands: 0.42 },
  pip: false,
  pipSwap: false,
  pipRect: { x: 0.6, y: 0.52, w: 0.38, h: 0.44 },
  handSize: 'medium',
  drawing: '3d',
  showHands: false,
  noteNames: true,
  keyLanes: false,
  seeThrough: false,
  skinTone: 'neutral',
  lockCamera: false,
  recent: [],
  grand: false,
  staffTheme: 'sepia',
  track: false,
  targets: false,
  echo: true,
  zoom: 50,
  rollSeconds: 3,
  metronome: false,
  countIn: true,
  hints: true,
  missLabel: true,
  showPlayed: true,
  latency: 0,
  readAhead: 'off',
  coach: true,
}

type Events = {
  change: void
  /**
   * A key played or let go: like `change`, but the page catches up in its own time (at the next frame, and
   * interruptibly), so a chord's later notes never wait for it to redraw after the first.
   */
  played: void
  score: void
  frame: void
  result: { note: ScoreNote; result: Result | null }
  step: Step | null
  rerender: void
  summary: Summary
  wrong: { pitch: number; near: ScoreNote | null }
  /** The fingering shown on the staff changed (or was hidden). */
  fingering: void
}

class Emitter<T extends Record<string, unknown>> {
  private map = new Map<keyof T, Set<(v: never) => void>>()
  on<K extends keyof T>(k: K, fn: (v: T[K]) => void): () => void {
    if (!this.map.has(k)) this.map.set(k, new Set())
    this.map.get(k)!.add(fn as (v: never) => void)
    return () => this.map.get(k)!.delete(fn as (v: never) => void)
  }
  emit<K extends keyof T>(k: K, v: T[K]): void {
    for (const fn of this.map.get(k) ?? []) (fn as (v: T[K]) => void)(v)
  }
}

export class Session extends Emitter<Events> {
  readonly input = new InputHub()
  /** Fingers to show on the staff by glyph id, while the hands view plans them; null when not shown. */
  fingering: ReadonlyMap<string, ShownFinger> | null = null
  synth: Synth | null = null
  tk: VerovioToolkit | null = null
  piece: PieceEntry | null = null
  score: Score | null = null
  engine: PracticeEngine | null = null
  prefs: Prefs
  partIndex = 0
  /** Semitones the open piece is transposed by from its written key (the score, its sound and the hands). */
  transpose = 0
  loop: { from: number; to: number } | null = null
  loopOn = false
  loading = false
  error: string | null = null
  audioError: string | null = null
  instrument: { file: string; preset: string; kind: 'soundfont' | 'cmajor' | 'grand' | 'coopiano' } | null = null
  instrumentLoading = false
  instrumentError: string | null = null
  /** Share of the concert grand downloaded while it loads, otherwise null. */
  grandProgress: number | null = null
  /** Keys the player is holding, with how each press was judged. */
  held = new Map<number, Judgement>()
  lastPass: Stats | null = null
  passes: number[] = []
  finishedStats: Stats | null = null
  /** The last completed pass, for the summary panel. */
  summary: Summary | null = null
  readonly progress = new ProgressStore()
  private raf = 0
  private lastTick = 0
  private pendingMs = 0
  private pendingNotes = 0
  /** Count-in in progress: real start time, beat length in real ms, number of beats. */
  countIn: { start: number; beatMs: number; beats: number; perBar: number } | null = null
  private clickedUpTo = -1
  private active = false
  private sustained = false
  /** The playback's sustain as marked, by channel: the span being held, or -1. */
  private scorePedal = new Map<number, number>()
  private pedalCache: { score: Score; byPart: Map<number, PedalSpan[]> } | null = null
  /** The player's pedal this run, in score time, and whether it was already down when the run began. */
  private pedalLog: PedalMove[] = []
  private pedalAtStart = false
  private pedalRunning = false
  private pendingSound = new Map<number, NoteInput>()
  private audioRequest: Promise<boolean> | null = null
  private playbackRequest: object | null = null

  constructor() {
    super()
    const stored: SavedPrefs & { midiSoundVersion?: number } = JSON.parse(localStorage.getItem('etude.prefs') ?? '{}')
    const { midiSoundVersion, rollHands: _, ...saved } = stored
    // Older versions saved "off" even when the player had never chosen a MIDI sound setting.
    const echo = midiSoundVersion === 1 ? saved.echo ?? defaultPrefs.echo : defaultPrefs.echo
    this.prefs = { ...defaultPrefs, ...saved, ...viewOf(stored), echo, recent: readRecent() } as Prefs
    this.input.onNote((e) => this.onInput(e))
    this.input.onPedal((down) => {
      this.sustained = down
      if (this.active && this.prefs.echo) this.synth?.pedal(ECHO_CHANNEL, down)
      if (this.engine?.running && this.pedalLog.length < 20_000) this.pedalLog.push({ ms: this.engine.position, down })
    })
    this.input.onChange(() => this.emit('change', undefined))
    void this.input.enableMidi()
    const tick = (now: number) => {
      // Practice time counts only while tracking, and never while just listening.
      if (this.engine?.running && this.lastTick && this.tracking && this.engine.settings.mode !== 'listen') this.pendingMs += Math.min(now - this.lastTick, 250)
      this.lastTick = now
      if (this.countIn && now >= this.countIn.start + this.countIn.beats * this.countIn.beatMs) {
        const startAt = this.countIn.start + this.countIn.beats * this.countIn.beatMs
        this.countIn = null
        this.engine?.start(startAt)
        this.emit('change', undefined)
      }
      this.engine?.update(now)
      this.scheduleClicks()
      this.followPedal()
      if (this.pendingMs > 15_000) this.flushPractice()
      this.emit('frame', undefined)
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
    window.addEventListener('pagehide', () => this.flushPractice())
  }

  setStudioActive(active: boolean): void {
    if (!active) {
      this.input.releaseAll()
      this.pause()
    }
    this.active = active
  }

  dispose(): void {
    cancelAnimationFrame(this.raf)
    this.flushPractice()
  }

  private storageFrozen = false
  /** A learning-path lesson is open: practice is tracked while it is, whatever the setting. */
  lesson = false
  /** Notes have been judged since the last run was recorded. */
  private runDirty = false

  /** Whether practice is being recorded: only when the player asked for it or is in a lesson. */
  get tracking(): boolean {
    return this.prefs.track || this.lesson
  }

  /** Shows (or with null hides) fingers on the staff. */
  showFingering(fingering: ReadonlyMap<string, ShownFinger> | null): void {
    if (fingering === this.fingering) return
    this.fingering = fingering
    this.emit('fingering', undefined)
  }

  /** The player chooses a finger for an engraved note (null: back to the suggestion); the hands replan. */
  pinFinger(glyph: string, finger: Finger | null): void {
    if (!this.piece) return
    setPin(this.piece.id, glyph, finger)
    this.emit('change', undefined)
  }

  setLesson(on: boolean): void {
    if (this.lesson === on) return
    this.lesson = on
    this.emit('change', undefined)
  }

  /**
   * The player is done with the piece for now: records what was played since the last recorded run (as a
   * partial run if it did not reach the end) and returns the results to show. Nothing when not tracking.
   */
  finishRun(): Summary | null {
    if (!this.tracking) return null
    this.pause()
    const engine = this.engine
    if (engine && this.runDirty && engine.settings.mode !== 'listen') this.recordPass({ ...engine.stats }, true)
    return this.summary
  }

  /**
   * Stops all writes to storage until the page reloads, after saving what is pending, so data being imported
   * is not overwritten by this session on the way out.
   */
  freezeStorage(): void {
    this.pause()
    this.flushPractice()
    this.storageFrozen = true
    this.progress.detach()
  }

  /** Adds practice time and notes played to today's log. */
  flushPractice(): void {
    this.progress.logPractice(this.pendingNotes, Math.round(this.pendingMs))
    this.pendingMs = 0
    this.pendingNotes = 0
  }

  /** The sustain pedal player's own pedal is down (a MIDI keyboard's pedal). */
  get pedalDown(): boolean {
    return this.sustained
  }

  /** The pedal marked for a part, as spans of score time. */
  pedalOf(part = this.partIndex): PedalSpan[] {
    const score = this.score
    if (!score) return []
    if (this.pedalCache?.score !== score) this.pedalCache = { score, byPart: new Map() }
    let spans = this.pedalCache.byPart.get(part)
    if (!spans) {
      spans = score.pedal.filter((p) => p.part === part)
      this.pedalCache.byPart.set(part, spans)
    }
    return spans
  }

  /**
   * Presses and lifts the playback's sustain as marked while the piece plays, so it sounds as written; a change
   * lifts and presses again, so the old harmony clears. Lifted whenever playback stops. Also notes the
   * player's pedal at the start of each run, for the pedal report.
   */
  private followPedal(): void {
    const { engine, score, synth } = this
    const running = !!engine?.running
    if (running && !this.pedalRunning && !this.pedalLog.length) this.pedalAtStart = this.sustained
    this.pedalRunning = running
    if (!engine || !score || !synth?.ready) return
    for (const part of score.parts) {
      const channel = channelForPart(part.index)
      const spans = this.pedalOf(part.index)
      const was = this.scorePedal.get(channel) ?? -1
      const now = running ? spanAt(spans, engine.position) : -1
      if (now === was) continue
      if (was >= 0 && now >= 0) synth.pedal(channel, false)
      synth.pedal(channel, now >= 0)
      this.scorePedal.set(channel, now)
    }
  }

  /** Lifts the playback's sustain and starts a new pedal log (a new piece or run). */
  private resetPedal(): void {
    for (const channel of this.scorePedal.keys()) this.synth?.pedal(channel, false)
    this.scorePedal.clear()
    this.pedalLog = []
    this.pedalAtStart = this.sustained
  }

  /** How the player's pedalling this run matched the marks over the bars played; nothing if they never pedalled. */
  private pedalReport(): PedalReport | null {
    const { engine, score } = this
    const spans = this.pedalOf()
    if (!engine || !score || !spans.length || (!this.pedalLog.length && !this.pedalAtStart)) return null
    const played = [...engine.bars.entries()].filter(([, b]) => b.good + b.close + b.missed > 0).map(([m]) => m)
    if (!played.length) return null
    const first = Math.min(...played)
    const last = Math.max(...played)
    const from = score.measures[first].startMs
    const barsEnd = score.measures[last + 1]?.startMs ?? score.endMs
    const to = engine.position > from && engine.position < barsEnd ? engine.position : barsEnd
    const before = this.pedalLog.filter((m) => m.ms < from).at(-1)
    return comparePedal(spans, this.pedalLog, from, to, Math.max(120, 300 * engine.settings.tempo), before ? before.down : this.pedalAtStart)
  }

  /** Schedules metronome clicks a little ahead of the clock. */
  private scheduleClicks(): void {
    const engine = this.engine
    const synth = this.synth
    if (!engine || !synth?.ready || !this.score || !this.prefs.metronome || !engine.running) return
    const tempo = engine.settings.tempo
    // The clock jumped back (seek or loop restart): start scheduling again from here.
    if (engine.position < this.clickedUpTo - 200) this.clickedUpTo = engine.position - 1
    const ahead = 150 * tempo
    let limit = engine.position + ahead
    // In wait mode never click past the note the player has not played yet.
    const step = engine.currentStep()
    if (step) limit = Math.min(limit, step.onMs + 1)
    for (const b of this.score.beats) {
      if (b.ms <= this.clickedUpTo) continue
      if (b.ms > limit) break
      if (b.ms >= engine.position - 30) synth.click(b.downbeat, synth.ctx.currentTime + (b.ms - engine.position) / tempo / 1000)
      this.clickedUpTo = b.ms
    }
  }

  /** The beat the clock is in (for the beat light), or the count-in beat. */
  beatNow(now = performance.now()): { number: number; of: number; countIn: boolean } | null {
    if (this.countIn) {
      const k = Math.floor((now - this.countIn.start) / this.countIn.beatMs)
      return { number: Math.min(k, this.countIn.beats - 1) % this.countIn.perBar + 1, of: this.countIn.perBar, countIn: true }
    }
    const engine = this.engine
    const beats = this.score?.beats
    if (!engine || !beats?.length) return null
    let i = 0
    while (i < beats.length - 1 && beats[i + 1].ms <= engine.position + 1) i++
    const m = this.score!.measures[beats[i].measure]
    const compound = m.meter.unit === 8 && m.meter.count % 3 === 0 && m.meter.count > 3
    return { number: beats[i].number, of: compound ? m.meter.count / 3 : m.meter.count, countIn: false }
  }

  partLabel(): string {
    const part = this.score?.parts[this.partIndex]
    if (!part) return ''
    if (part.staves.length !== 2 || this.prefs.hands === 'both') return part.name
    return `${part.name} · ${this.prefs.hands} hand`
  }

  private recordPass(stats: Stats, partial = false): void {
    const engine = this.engine
    const piece = this.piece
    // Nothing is recorded or summed up unless the player is tracking practice, and a listen has nothing to record.
    if (!engine || !piece || !this.tracking || engine.settings.mode === 'listen') return
    this.runDirty = false
    const loop = engine.settings.loop
    const previousBest = this.progress.get(piece.id)?.best ?? null
    const accuracy = engine.accuracy()
    const medianOffset = median(engine.offsets)
    const pedal = this.pedalReport()
    this.pedalLog = []
    this.pedalAtStart = this.sustained
    this.summary = {
      pieceId: piece.id,
      stats,
      accuracy,
      bars: new Map(engine.bars),
      offsets: [...engine.offsets],
      medianOffset,
      loop,
      mode: engine.settings.mode,
      tempo: engine.settings.tempo,
      part: this.partLabel(),
      previousBest,
      ...(partial ? { partial } : {}),
      ...(pedal ? { pedal } : {}),
    }
    this.emit('summary', this.summary)
    const staves = this.score?.parts[this.partIndex]?.staves
    this.progress.record(piece.id, {
      mode: engine.settings.mode, tempo: engine.settings.tempo, part: this.partLabel(),
      accuracy, stats, loop, medianOffset, wholeScore: !partial && engine.coversWholePiece() && engine.settings.practise.length === staves?.length,
      ...(partial ? { partial } : {}),
    }, engine.bars)
    this.flushPractice()
  }

  private rememberSettings(): void {
    if (!this.piece) return
    this.progress.saveSettings(this.piece.id, {
      tempo: this.prefs.tempo,
      hands: this.prefs.hands,
      partIndex: this.partIndex,
      loop: this.loopOn ? this.loop : null,
      transpose: this.transpose,
    })
  }

  /**
   * Transposes the open piece by `semitones` from its written key (−12 to 12): it opens again in the new key, its
   * notes, sound and fingering all moved, and the hands planned and baked afresh for it (hands/bake.ts).
   */
  setTranspose(semitones: number): void {
    const piece = this.piece
    const loaded = this.loaded
    const n = Math.max(-12, Math.min(12, Math.round(semitones)))
    if (!piece || !loaded || n === this.transpose) return
    this.transpose = n
    this.rememberSettings()
    void this.load(piece, { mode: this.prefs.mode, tempo: this.prefs.tempo, transpose: n }, isLocalId(piece.id) ? loaded.data : undefined)
  }

  /** Initializes the synth after a user gesture has unlocked the audio context. */
  enableAudio(): Promise<boolean> {
    if (this.audioReady) return Promise.resolve(true)
    if (this.audioRequest) return this.audioRequest
    this.audioError = null
    this.audioRequest = this.prepareAudio().finally(() => {
      this.audioRequest = null
      this.emit('change', undefined)
    })
    this.emit('change', undefined)
    return this.audioRequest
  }

  private async prepareAudio(): Promise<boolean> {
    try {
      this.synth ??= new Synth()
      await this.synth.ensure()
      this.applyPrograms()
      this.synth.pedal(ECHO_CHANNEL, this.prefs.echo && this.sustained)
      for (const note of this.pendingSound.values()) {
        if (note.source !== 'midi' || this.prefs.echo) this.synth.noteOn(ECHO_CHANNEL, note.pitch, note.velocity)
      }
      this.pendingSound.clear()
      // The concert grand was chosen before: bring it back (it plays on the built-in piano until it arrives).
      if (this.prefs.grand && !this.instrument) void this.useLocalInstrument('grand')
      return true
    } catch (error) {
      this.audioError = (error as Error).message
      return false
    }
  }

  get audioReady(): boolean {
    return !!this.synth?.ready
  }

  get audioLoading(): boolean {
    return this.audioRequest !== null
  }

  get startingPlayback(): boolean {
    return this.playbackRequest !== null
  }

  async useLocalInstrument(choice?: File | 'cmajor' | 'grand' | 'coopiano'): Promise<void> {
    if (this.instrumentLoading) return
    this.instrumentError = null
    this.instrumentLoading = true
    if (choice === 'grand') this.grandProgress = 0
    this.emit('change', undefined)
    try {
      if (choice) {
        if (!(await this.enableAudio()) || !this.synth) throw new Error('Enable sound before changing instruments.')
        if (choice === 'grand') {
          await this.synth.useGrandPiano((share) => {
            if (Math.floor(share * 100) === Math.floor((this.grandProgress ?? 0) * 100)) return
            this.grandProgress = share
            this.emit('change', undefined)
          })
          this.instrument = { file: 'Salamander Grand Piano (Yamaha C5)', preset: 'Concert grand', kind: 'grand' }
        } else if (choice === 'cmajor') {
          await this.synth.useCmajorPiano()
          this.instrument = { file: 'Cmajor Piano example', preset: 'Cmajor Piano (Wasm)', kind: 'cmajor' }
        } else if (choice === 'coopiano') {
          await this.synth.useCoopiano()
          this.instrument = { file: 'coopiano by Peter Cooper (WebCLAP)', preset: 'coopiano', kind: 'coopiano' }
        } else {
          const preset = await this.synth.importSoundFont(choice)
          this.instrument = { file: choice.name, preset, kind: 'soundfont' }
        }
      } else {
        this.synth?.useBuiltInSound()
        this.instrument = null
      }
      this.synth?.pedal(ECHO_CHANNEL, this.prefs.echo && this.sustained)
      // Only the concert grand can come back after a reload: an imported SoundFont is not kept.
      if (this.prefs.grand !== (choice === 'grand')) this.setPrefs({ grand: choice === 'grand' })
    } catch (error) {
      this.instrumentError = (error as Error).message
    } finally {
      this.instrumentLoading = false
      this.grandProgress = null
      this.emit('change', undefined)
    }
  }

  /** Opens coopiano's own panel in a picture-in-picture window. Call from a click. */
  async openPianoPanel(): Promise<void> {
    this.instrumentError = null
    try {
      await this.synth?.openPianoPanel()
    } catch (error) {
      this.instrumentError = (error as Error).message
      this.emit('change', undefined)
    }
  }

  setPrefs(patch: Partial<Prefs>): void {
    const before = this.prefs
    this.prefs = { ...before, ...patch }
    if (!this.storageFrozen) localStorage.setItem('etude.prefs', JSON.stringify({ ...this.prefs, midiSoundVersion: 1 }))
    if (this.engine) {
      this.engine.configure({ ...this.engineTiming(), mode: this.prefs.mode, tempo: this.prefs.tempo, accompany: this.prefs.accompany, practise: this.practiseStaves() })
    }
    if (patch.layout !== undefined && patch.layout !== before.layout || patch.zoom !== undefined && patch.zoom !== before.zoom) {
      this.emit('rerender', undefined)
    }
    if (patch.mode !== undefined || patch.hands !== undefined || patch.accompany !== undefined) this.synth?.silence()
    if (this.prefs.echo !== before.echo) {
      this.synth?.silence()
      this.synth?.pedal(ECHO_CHANNEL, this.prefs.echo && this.sustained)
    }
    if (patch.tempo !== undefined || patch.hands !== undefined) this.rememberSettings()
    this.emit('change', undefined)
  }

  setPart(index: number): void {
    this.partIndex = index
    this.synth?.studio.setPractised(index)
    this.rememberSettings()
    this.engine?.configure({ practise: this.practiseStaves() })
    this.synth?.silence()
    this.emit('change', undefined)
  }

  private engineTiming() {
    return { latencyMs: this.prefs.latency, hintAfterMs: this.prefs.hints ? 3000 : null }
  }

  practiseStaves(): number[] {
    const part = this.score?.parts[this.partIndex]
    if (!part) return this.score?.staves ?? []
    if (part.staves.length === 2 && this.prefs.hands !== 'both') return [part.staves[this.prefs.hands === 'right' ? 0 : 1]]
    return part.staves
  }

  private loadRequest: AbortController | null = null
  /** The open piece's file, in memory only, so a load that fails can give the shared toolkit back its score. */
  private loaded: { data: ArrayBuffer; file: string } | null = null

  /**
   * Opens a score from the player's own computer. The bytes stay on this device: kept in this browser so the
   * history can open the file again, and the piece's id is made from them, so progress and settings come back.
   */
  async loadFile(data: ArrayBuffer, name: string, setup?: PracticeSetup): Promise<void> {
    const problem = scoreFileProblem(name, data.byteLength)
    let id = ''
    try {
      if (!problem) id = await localPieceId(data)
    } catch {
      // No hashing outside a secure page (https or localhost).
    }
    if (!id) {
      this.error = problem ?? `Étude needs a secure connection to open ${name}.`
      this.emit('change', undefined)
      return
    }
    void keepFile(id, name, data)
    // A MIDI file becomes notation here and loads as MusicXML; the piece keeps the id of the MIDI file's bytes.
    if (isMidiFile(name)) {
      try {
        data = new TextEncoder().encode(midiToMusicXml(data, name)).buffer as ArrayBuffer
      } catch (e) {
        this.error = `Could not open ${name}: ${(e as Error).message}`
        this.emit('change', undefined)
        return
      }
    }
    await this.load(localPiece(id, name), setup, data)
  }

  /** Opens a file of the player's own that this browser kept. False, with an error to show, when it no longer has it. */
  async openKept(id: string, setup?: PracticeSetup): Promise<boolean> {
    const kept = await keptFile(id)
    if (!kept) {
      this.error = 'This browser no longer has that file. Open it again.'
      this.emit('change', undefined)
      return false
    }
    await this.loadFile(kept.data, kept.name, setup)
    return true
  }

  dismissError(): void {
    this.error = null
    this.emit('change', undefined)
  }

  /** Loads a piece from the library, or from a file's bytes when given (a file of the player's own). */
  async load(piece: PieceEntry, setup?: PracticeSetup, file?: ArrayBuffer): Promise<void> {
    // A file of the player's own, picked from the history: from what this browser kept.
    if (!file && isLocalId(piece.id)) {
      await this.openKept(piece.id, setup)
      return
    }
    this.loadRequest?.abort()
    const request = new AbortController()
    this.loadRequest = request
    this.pause()
    this.loading = true
    this.error = null
    this.emit('change', undefined)
    let replaced = false
    try {
      const [tk, data] = await Promise.all([
        getToolkit(),
        // Technique exercises are written here rather than fetched (practice/technique.ts).
        file ?? (isTechnique(piece.id) ? exercise(piece.id) : fetchMedia('library/' + piece.file, request.signal).then((r) => r.arrayBuffer())),
      ])
      if (request.signal.aborted) return
      replaced = true
      const shift = setup?.transpose ?? this.progress.get(piece.id)?.settings?.transpose ?? 0
      if (!loadInto(tk, data, piece.file, shift)) throw new Error(file ? 'Check that the file contains a readable score.' : 'The notation reader couldn’t open this score.')
      const score = buildScore(tk)
      if (!score.notes.length) throw new Error('The score contains no playable notes.')
      // The player's own file: its title and composer as the score gives them.
      if (file) piece = localPiece(piece.id, piece.file, tk.getMEI())
      this.tk = tk
      this.piece = piece
      this.score = score
      this.transpose = shift
      this.loaded = { data, file: piece.file }
      // Practise the keyboard part by default (a part on two staves), else the first part,
      // unless this piece was practised before: then pick up where it was left.
      const saved = this.progress.get(piece.id)?.settings ?? {}
      const keyboard = score.parts.findIndex((p) => p.staves.length === 2)
      this.partIndex = saved.partIndex !== undefined && saved.partIndex < score.parts.length ? saved.partIndex : keyboard >= 0 ? keyboard : 0
      this.prefs = {
        ...this.prefs,
        mode: setup?.mode ?? this.prefs.mode,
        tempo: setup?.tempo ?? saved.tempo ?? this.prefs.tempo,
        hands: setup?.wholePiece ? 'both' : (saved.hands as Hands | undefined) ?? this.prefs.hands,
      }
      const savedLoop = !setup?.wholePiece && saved.loop && saved.loop.to < score.measures.length ? saved.loop : null
      this.loop = savedLoop
      this.loopOn = !!savedLoop
      this.passes = []
      this.lastPass = null
      this.finishedStats = null
      this.summary = null
      this.resetPedal()
      this.engine = new PracticeEngine(
        score,
        { ...this.engineTiming(), mode: this.prefs.mode, tempo: this.prefs.tempo, accompany: this.prefs.accompany, practise: this.practiseStaves(), loop: this.loopOn ? this.loop : null },
        {
          wrong: (pitch, near) => this.emit('wrong', { pitch, near }),
          play: (n, dur) => this.synth?.noteOn(channelForPart(n.part), n.pitch, this.isPractised(n) ? 80 : 62, dur),
          result: (note, result) => {
            if (result) this.runDirty = true
            this.emit('result', { note, result })
          },
          step: (s) => this.emit('step', s),
          finished: (stats) => {
            this.finishedStats = stats
            this.recordPass(stats)
            this.emit('change', undefined)
          },
          pass: (stats) => {
            this.lastPass = stats
            this.recordPass(stats)
            const acc = this.engine?.accuracy() ?? null
            if (acc !== null) this.passes = [...this.passes, acc].slice(-8)
            this.coachNote = this.coachAfterPass(stats, acc)
            this.emit('change', undefined)
          },
        },
      )
      this.applyPrograms()
      // Remembered with the preferences on every open, so the home page can offer it again.
      this.setPrefs({
        recent: withRecent(this.prefs.recent, {
          id: piece.id,
          title: piece.title,
          composer: piece.composer,
          at: Date.now(),
          ...(file ? { file: piece.file } : {}),
        }),
      })
    } catch (e) {
      if (!request.signal.aborted) this.error = `Could not ${file ? `open ${piece.file}` : `load ${piece.title}`}: ${(e as Error).message}`
      // The toolkit is shared: put back the score that is still open, or the staff would go blank.
      if (replaced && this.tk && this.loaded) loadInto(this.tk, this.loaded.data, this.loaded.file, this.transpose)
    } finally {
      if (this.loadRequest === request) {
        this.loadRequest = null
        this.loading = false
        this.emit('score', undefined)
        this.emit('change', undefined)
      }
    }
  }

  private isPractised(n: ScoreNote): boolean {
    return this.prefs.mode !== 'listen' && this.practiseStaves().includes(n.staff)
  }

  private applyPrograms(): void {
    if (!this.synth || !this.score) return
    this.synth.studio.setParts(this.score.parts.map((p) => ({ index: p.index, name: p.name, program: p.program, channel: channelForPart(p.index) })), this.partIndex, this.piece?.id ?? null)
    for (const p of this.score.parts) this.synth.program(channelForPart(p.index), p.program)
    this.synth.program(ECHO_CHANNEL, 0)
  }

  /** What the loop coach did after the last pass, for the toast. */
  coachNote: string | null = null
  private roughPasses = 0

  /** Loop coach: +5% after a clean pass (no wrong or missed notes, 95%+), up to full tempo; -5% after two passes under 70%. */
  private coachAfterPass(stats: Stats, accuracy: number | null): string | null {
    if (!this.prefs.coach || this.prefs.mode === 'listen' || accuracy === null) return null
    const pct = (t: number) => `${Math.round(t * 100)}%`
    const tempo = this.prefs.tempo
    if (stats.wrong === 0 && stats.missed === 0 && accuracy >= 95) {
      this.roughPasses = 0
      if (tempo >= 1 - 1e-6) return 'Clean pass at full tempo'
      const next = Math.min(1, Math.round((tempo + 0.05) * 100) / 100)
      this.setPrefs({ tempo: next })
      return `Clean pass · next tempo ${pct(next)}`
    }
    if (accuracy < 70) {
      this.roughPasses++
      if (this.roughPasses >= 2 && tempo > 0.3 + 1e-6) {
        this.roughPasses = 0
        const next = Math.max(0.3, Math.round((tempo - 0.05) * 100) / 100)
        this.setPrefs({ tempo: next })
        return `Next tempo ${pct(next)} after two passes below 70%`
      }
    } else this.roughPasses = 0
    return null
  }

  /** While set, key presses go here instead of to the practice engine (the timing check uses it). */
  private capture: ((e: NoteInput) => void) | null = null
  private tracer: ((e: NoteInput, posted: number) => void) | null = null
  /** Keys sounding through the trace, let go when it closes. */
  private traced = new Set<number>()

  setCapture(fn: ((e: NoteInput) => void) | null): void {
    this.capture = fn
  }

  /**
   * While the latency trace is open, the player's notes only sound (whatever the MIDI sound setting) and are
   * timed: `fn` is called straight after each is posted to the synth.
   */
  setTracer(fn: ((e: NoteInput, posted: number) => void) | null): void {
    for (const pitch of this.traced) this.synth?.noteOff(ECHO_CHANNEL, pitch)
    this.traced.clear()
    this.tracer = fn
  }

  private onInput(e: NoteInput): void {
    if (!this.active) return
    if (this.capture) {
      if (e.on) this.capture(e)
      return
    }
    if (this.tracer) {
      if (!this.audioReady || !this.synth) return
      if (!e.on) {
        this.synth.noteOff(ECHO_CHANNEL, e.pitch)
        this.traced.delete(e.pitch)
      } else {
        this.synth.noteOn(ECHO_CHANNEL, e.pitch, e.velocity)
        this.tracer(e, performance.now())
        this.traced.add(e.pitch)
      }
      return
    }
    if (e.on) {
      if (e.source !== 'midi' || this.prefs.echo) {
        if (this.audioReady) this.synth?.noteOn(ECHO_CHANNEL, e.pitch, e.velocity)
        else {
          this.pendingSound.set(e.pitch, e)
          if (e.source !== 'midi') void this.enableAudio()
        }
      }
      const wasRunning = this.engine?.running
      const judgement = this.engine?.noteOn(e.pitch, e.time) ?? 'ignored'
      if (judgement !== 'ignored' && this.tracking) this.pendingNotes++
      if (!wasRunning && this.engine?.running) this.finishedStats = null
      this.held.set(e.pitch, judgement)
    } else {
      this.held.delete(e.pitch)
      this.pendingSound.delete(e.pitch)
      if (e.source !== 'midi' || this.prefs.echo) this.synth?.noteOff(ECHO_CHANNEL, e.pitch)
    }
    this.emit('played', undefined)
  }

  async play(): Promise<void> {
    const engine = this.engine
    if (!engine || this.loading || this.countIn || this.startingPlayback) return
    if (!this.audioReady && engine.settings.mode !== 'wait') {
      const request = {}
      this.playbackRequest = request
      this.emit('change', undefined)
      const ready = await this.enableAudio()
      if (this.playbackRequest !== request) return
      this.playbackRequest = null
      if (!ready && engine.settings.mode === 'listen') {
        this.emit('change', undefined)
        return
      }
    } else if (!this.audioReady) {
      void this.enableAudio()
    }
    this.finishedStats = null
    if (engine.finished) engine.seek(engine.rangeStart())
    this.clickedUpTo = engine.position - 1
    const now = performance.now()
    if (this.prefs.countIn && engine.settings.mode !== 'wait' && this.score?.beats.length) {
      // One bar of clicks at the current tempo before the music starts.
      const beats = this.score.beats
      let i = beats.findIndex((b) => b.ms >= engine.position - 1)
      if (i < 0) i = beats.length - 1
      const next = beats[i + 1] ?? beats[i - 1]
      const beatScoreMs = next ? Math.abs(next.ms - beats[i].ms) : 500
      const beatMs = beatScoreMs / engine.settings.tempo
      const m = this.score.measures[beats[i].measure].meter
      const perBar = m.unit === 8 && m.count % 3 === 0 && m.count > 3 ? m.count / 3 : m.count
      const lead = 60
      this.countIn = { start: now + lead, beatMs, beats: perBar, perBar }
      if (this.synth?.ready) {
        for (let k = 0; k < perBar; k++) this.synth.click(k === 0, this.synth.ctx.currentTime + (lead + k * beatMs) / 1000)
      }
    } else {
      engine.start(now)
    }
    this.emit('change', undefined)
  }

  pause(): void {
    this.playbackRequest = null
    this.pendingSound.clear()
    this.countIn = null
    this.engine?.pause()
    this.synth?.silence()
    this.flushPractice()
    this.emit('change', undefined)
  }

  toggle(): void {
    if (this.engine?.running || this.countIn || this.startingPlayback) this.pause()
    else void this.play()
  }

  seek(ms: number): void {
    if (!this.engine) return
    const wasRunning = this.engine.running
    this.pause()
    this.engine.seek(ms)
    this.finishedStats = null
    if (wasRunning) void this.play()
    this.emit('change', undefined)
  }

  restart(): void {
    if (!this.engine) return
    this.seek(this.engine.rangeStart())
    this.pedalLog = []
    this.pedalAtStart = this.sustained
  }

  seekMeasure(delta: number): void {
    if (!this.engine || !this.score) return
    const m = Math.min(Math.max(this.engine.measureAt(this.engine.position) + delta, 0), this.score.measures.length - 1)
    this.seek(this.score.measures[m].startMs)
  }

  setLoop(from: number, to: number, on = true): void {
    if (!this.score) return
    const last = this.score.measures.length - 1
    const a = Math.min(Math.max(Math.min(from, to), 0), last)
    const b = Math.min(Math.max(Math.max(from, to), 0), last)
    this.loop = { from: a, to: b }
    this.loopOn = on
    this.passes = []
    this.coachNote = null
    this.roughPasses = 0
    this.engine?.configure({ loop: on ? this.loop : null })
    this.rememberSettings()
    this.emit('change', undefined)
  }

  clearLoop(): void {
    this.loop = null
    this.loopOn = false
    this.engine?.configure({ loop: null })
    this.rememberSettings()
    this.emit('change', undefined)
  }

  toggleLoop(): void {
    if (!this.engine || !this.score) return
    if (!this.loop) {
      const m = this.engine.measureAt(this.engine.position)
      this.setLoop(m, Math.min(m + 3, this.score.measures.length - 1))
    } else this.setLoop(this.loop.from, this.loop.to, !this.loopOn)
  }

  /** Verovio layout for the staff view. Width is the space available in CSS pixels. */
  renderSvg(width: number): string {
    if (!this.tk) return ''
    const { layout, zoom } = this.prefs
    this.tk.setOptions({
      scale: zoom,
      breaks: layout === 'strip' ? 'none' : 'auto',
      pageWidth: Math.max(600, Math.round((width * 100) / zoom)),
      adjustPageWidth: layout === 'strip',
      pageHeight: 60000,
      adjustPageHeight: true,
    })
    this.relayout(layout === 'strip' ? 'none' : 'auto')
    return this.tk.renderToSVG(1)
  }

  private lastBreaks = ''

  /**
   * Verovio's first layout after an unbroken strip keeps the strip's page width for its line breaks, so
   * coming back from the strip lays out twice.
   */
  private relayout(breaks: 'auto' | 'none'): void {
    this.tk!.redoLayout()
    if (this.lastBreaks === 'none' && breaks !== 'none') this.tk!.redoLayout()
    this.lastBreaks = breaks
  }

  /** Verovio pages of a given size in CSS pixels, for the two-page book layout. */
  renderPages(width: number, height: number): string[] {
    if (!this.tk) return []
    const { zoom } = this.prefs
    this.tk.setOptions({
      scale: zoom,
      breaks: 'auto',
      pageWidth: Math.max(300, Math.round((width * 100) / zoom)),
      pageHeight: Math.max(300, Math.round((height * 100) / zoom)),
      adjustPageWidth: false,
      adjustPageHeight: false,
    })
    this.relayout('auto')
    const pages: string[] = []
    for (let i = 1; i <= this.tk.getPageCount(); i++) pages.push(this.tk.renderToSVG(i))
    return pages
  }
}
