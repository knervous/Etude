import type { VerovioToolkit } from 'verovio/esm'
import { channelForPart, ECHO_CHANNEL, Synth } from './audio/synth'
import { InputHub, type NoteInput } from './input/input'
import { fetchMedia } from './media'
import { PracticeEngine, type BarStats, type Judgement, type Mode, type Result, type Stats, type Step } from './practice/engine'
import { median, ProgressStore } from './progress/store'
import { buildScore } from './score/build'
import type { Score, ScoreNote } from './score/types'
import { getToolkit, loadInto } from './score/verovio'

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
}
export interface Prefs {
  mode: Mode
  tempo: number
  hands: Hands
  accompany: boolean
  layout: 'sheet' | 'strip'
  /** staff: notation only; keys: notation over a keyboard; both: notation over falling notes; roll: falling notes only. */
  view: 'staff' | 'keys' | 'both' | 'roll'
  /** Light the keys of the next notes on the keyboard (off by default: read the staff). */
  targets: boolean
  echo: boolean
  zoom: number
  rollSeconds: number
  metronome: boolean
  countIn: boolean
  /** Wait mode: show the keys when stuck (3 s, or after a wrong note). */
  hints: boolean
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
  layout: 'sheet',
  view: 'keys',
  targets: false,
  echo: true,
  zoom: 50,
  rollSeconds: 3,
  metronome: false,
  countIn: true,
  hints: true,
  latency: 0,
  readAhead: 'off',
  coach: true,
}

type Events = {
  change: void
  score: void
  frame: void
  result: { note: ScoreNote; result: Result | null }
  step: Step | null
  rerender: void
  summary: Summary
  wrong: { pitch: number; near: ScoreNote | null }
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
  synth: Synth | null = null
  tk: VerovioToolkit | null = null
  piece: PieceEntry | null = null
  score: Score | null = null
  engine: PracticeEngine | null = null
  prefs: Prefs
  partIndex = 0
  loop: { from: number; to: number } | null = null
  loopOn = false
  loading = false
  error: string | null = null
  audioError: string | null = null
  instrument: { file: string; preset: string } | null = null
  instrumentLoading = false
  instrumentError: string | null = null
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
  private pendingSound = new Map<number, NoteInput>()
  private audioRequest: Promise<boolean> | null = null
  private playbackRequest: object | null = null

  constructor() {
    super()
    const stored: Partial<Prefs> & { midiSoundVersion?: number } = JSON.parse(localStorage.getItem('etude.prefs') ?? '{}')
    const { midiSoundVersion, ...saved } = stored
    // Older versions saved "off" even when the player had never chosen a MIDI sound setting.
    const echo = midiSoundVersion === 1 ? saved.echo ?? defaultPrefs.echo : defaultPrefs.echo
    this.prefs = { ...defaultPrefs, ...saved, echo }
    this.input.onNote((e) => this.onInput(e))
    this.input.onPedal((down) => {
      this.sustained = down
      if (this.active && this.prefs.echo) this.synth?.pedal(ECHO_CHANNEL, down)
    })
    this.input.onChange(() => this.emit('change', undefined))
    void this.input.enableMidi()
    const tick = (now: number) => {
      if (this.engine?.running && this.lastTick) this.pendingMs += Math.min(now - this.lastTick, 250)
      this.lastTick = now
      if (this.countIn && now >= this.countIn.start + this.countIn.beats * this.countIn.beatMs) {
        const startAt = this.countIn.start + this.countIn.beats * this.countIn.beatMs
        this.countIn = null
        this.engine?.start(startAt)
        this.emit('change', undefined)
      }
      this.engine?.update(now)
      this.scheduleClicks()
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

  /** Adds practice time and notes played to today's log. */
  flushPractice(): void {
    this.progress.logPractice(this.pendingNotes, Math.round(this.pendingMs))
    this.pendingMs = 0
    this.pendingNotes = 0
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

  private recordPass(stats: Stats): void {
    const engine = this.engine
    const piece = this.piece
    if (!engine || !piece) return
    const loop = engine.settings.loop
    const previousBest = this.progress.get(piece.id)?.best ?? null
    const accuracy = engine.accuracy()
    const medianOffset = median(engine.offsets)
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
    }
    this.emit('summary', this.summary)
    if (engine.settings.mode !== 'listen') {
      this.progress.record(piece.id, { mode: engine.settings.mode, tempo: engine.settings.tempo, part: this.partLabel(), accuracy, stats, loop, medianOffset }, engine.bars)
    }
    this.flushPractice()
  }

  private rememberSettings(): void {
    if (!this.piece) return
    this.progress.saveSettings(this.piece.id, {
      tempo: this.prefs.tempo,
      hands: this.prefs.hands,
      partIndex: this.partIndex,
      loop: this.loopOn ? this.loop : null,
    })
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

  async useLocalInstrument(file?: File): Promise<void> {
    if (this.instrumentLoading) return
    this.instrumentError = null
    this.instrumentLoading = true
    this.emit('change', undefined)
    try {
      if (file) {
        if (!(await this.enableAudio()) || !this.synth) throw new Error('Enable the studio audio before importing a SoundFont.')
        const preset = await this.synth.importSoundFont(file)
        this.instrument = { file: file.name, preset }
      } else {
        this.synth?.useBuiltInSound()
        this.instrument = null
      }
      this.synth?.pedal(ECHO_CHANNEL, this.prefs.echo && this.sustained)
    } catch (error) {
      this.instrumentError = (error as Error).message
    } finally {
      this.instrumentLoading = false
      this.emit('change', undefined)
    }
  }

  setPrefs(patch: Partial<Prefs>): void {
    const before = this.prefs
    this.prefs = { ...before, ...patch }
    localStorage.setItem('etude.prefs', JSON.stringify({ ...this.prefs, midiSoundVersion: 1 }))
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

  async load(piece: PieceEntry): Promise<void> {
    this.loadRequest?.abort()
    const request = new AbortController()
    this.loadRequest = request
    this.pause()
    this.loading = true
    this.error = null
    this.emit('change', undefined)
    try {
      const [tk, data] = await Promise.all([
        getToolkit(),
        fetchMedia('library/' + piece.file, request.signal).then((r) => r.arrayBuffer()),
      ])
      if (request.signal.aborted) return
      if (!loadInto(tk, data, piece.file)) throw new Error('Verovio could not read this file')
      const score = buildScore(tk)
      if (!score.notes.length) throw new Error('No notes found in this score')
      this.tk = tk
      this.piece = piece
      this.score = score
      // Practise the keyboard part by default (a part on two staves), else the first part,
      // unless this piece was practised before: then pick up where it was left.
      const saved = this.progress.get(piece.id)?.settings ?? {}
      const keyboard = score.parts.findIndex((p) => p.staves.length === 2)
      this.partIndex = saved.partIndex !== undefined && saved.partIndex < score.parts.length ? saved.partIndex : keyboard >= 0 ? keyboard : 0
      if (saved.tempo !== undefined || saved.hands !== undefined) {
        this.prefs = { ...this.prefs, ...(saved.tempo !== undefined ? { tempo: saved.tempo } : {}), ...(saved.hands ? { hands: saved.hands as Hands } : {}) }
      }
      const savedLoop = saved.loop && saved.loop.to < score.measures.length ? saved.loop : null
      this.loop = savedLoop
      this.loopOn = !!savedLoop
      this.passes = []
      this.lastPass = null
      this.finishedStats = null
      this.summary = null
      this.engine = new PracticeEngine(
        score,
        { ...this.engineTiming(), mode: this.prefs.mode, tempo: this.prefs.tempo, accompany: this.prefs.accompany, practise: this.practiseStaves(), loop: this.loopOn ? this.loop : null },
        {
          wrong: (pitch, near) => this.emit('wrong', { pitch, near }),
          play: (n, dur) => this.synth?.noteOn(channelForPart(n.part), n.pitch, this.isPractised(n) ? 80 : 62, dur),
          result: (note, result) => this.emit('result', { note, result }),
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
    } catch (e) {
      if (!request.signal.aborted) this.error = `Could not load ${piece.title}: ${(e as Error).message}`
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
      return `Clean pass: tempo ${pct(tempo)} → ${pct(next)}`
    }
    if (accuracy < 70) {
      this.roughPasses++
      if (this.roughPasses >= 2 && tempo > 0.3 + 1e-6) {
        this.roughPasses = 0
        const next = Math.max(0.3, Math.round((tempo - 0.05) * 100) / 100)
        this.setPrefs({ tempo: next })
        return `Two rough passes: easing to ${pct(next)}`
      }
    } else this.roughPasses = 0
    return null
  }

  /** While set, key presses go here instead of to the practice engine (the timing check uses it). */
  private capture: ((e: NoteInput) => void) | null = null

  setCapture(fn: ((e: NoteInput) => void) | null): void {
    this.capture = fn
  }

  private onInput(e: NoteInput): void {
    if (!this.active) return
    if (this.capture) {
      if (e.on) this.capture(e)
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
      if (judgement !== 'ignored') this.pendingNotes++
      if (!wasRunning && this.engine?.running) this.finishedStats = null
      this.held.set(e.pitch, judgement)
    } else {
      this.held.delete(e.pitch)
      this.pendingSound.delete(e.pitch)
      if (e.source !== 'midi' || this.prefs.echo) this.synth?.noteOff(ECHO_CHANNEL, e.pitch)
    }
    this.emit('change', undefined)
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
    if (this.engine) this.seek(this.engine.rangeStart())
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
    })
    this.tk.redoLayout()
    return this.tk.renderToSVG(1)
  }
}
