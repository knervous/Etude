import type { VerovioToolkit } from 'verovio/esm'
import { channelForPart, ECHO_CHANNEL, Synth } from './audio/synth'
import { InputHub, type NoteInput } from './input/input'
import { PracticeEngine, type BarStats, type Judgement, type Mode, type Result, type Stats, type Step } from './practice/engine'
import { median, ProgressStore } from './progress/store'
import { buildScore } from './score/build'
import type { Score, ScoreNote } from './score/types'
import { getToolkit, loadInto } from './score/verovio'

export interface PieceEntry {
  id: string
  title: string
  composer: string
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
  view: 'both' | 'staff' | 'roll'
  echo: boolean
  zoom: number
  rollSeconds: number
}

const defaultPrefs: Prefs = {
  mode: 'wait',
  tempo: 0.8,
  hands: 'both',
  accompany: true,
  layout: 'sheet',
  view: 'both',
  echo: false,
  zoom: 50,
  rollSeconds: 3,
}

type Events = {
  change: void
  score: void
  frame: void
  result: { note: ScoreNote; result: Result | null }
  step: Step | null
  rerender: void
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

  constructor() {
    super()
    this.prefs = { ...defaultPrefs, ...JSON.parse(localStorage.getItem('etude.prefs') ?? '{}') }
    this.input.onNote((e) => this.onInput(e))
    this.input.onChange(() => this.emit('change', undefined))
    void this.input.enableMidi()
    const tick = (now: number) => {
      if (this.engine?.running && this.lastTick) this.pendingMs += Math.min(now - this.lastTick, 250)
      this.lastTick = now
      this.engine?.update(now)
      if (this.pendingMs > 15_000) this.flushPractice()
      this.emit('frame', undefined)
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
    window.addEventListener('pagehide', () => this.flushPractice())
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

  /** Starts audio; call from a click or key handler. */
  async enableAudio(): Promise<void> {
    this.synth ??= new Synth()
    try {
      await this.synth.ensure()
    } catch (e) {
      this.error = `Audio: ${(e as Error).message}`
    }
    this.applyPrograms()
    this.emit('change', undefined)
  }

  get audioReady(): boolean {
    return !!this.synth?.ready
  }

  setPrefs(patch: Partial<Prefs>): void {
    const before = this.prefs
    this.prefs = { ...before, ...patch }
    localStorage.setItem('etude.prefs', JSON.stringify(this.prefs))
    if (this.engine) {
      this.engine.configure({
        mode: this.prefs.mode,
        tempo: this.prefs.tempo,
        accompany: this.prefs.accompany,
        practise: this.practiseStaves(),
      })
    }
    if (patch.layout !== undefined && patch.layout !== before.layout || patch.zoom !== undefined && patch.zoom !== before.zoom) {
      this.emit('rerender', undefined)
    }
    if (patch.mode !== undefined || patch.hands !== undefined || patch.accompany !== undefined) this.synth?.silence()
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

  practiseStaves(): number[] {
    const part = this.score?.parts[this.partIndex]
    if (!part) return this.score?.staves ?? []
    if (part.staves.length === 2 && this.prefs.hands !== 'both') return [part.staves[this.prefs.hands === 'right' ? 0 : 1]]
    return part.staves
  }

  async load(piece: PieceEntry): Promise<void> {
    this.pause()
    this.loading = true
    this.error = null
    this.emit('change', undefined)
    try {
      const [tk, data] = await Promise.all([
        getToolkit(),
        fetch(`/library/${piece.file}`).then((r) => {
          if (!r.ok) throw new Error(`${r.status} ${r.statusText}`)
          return r.arrayBuffer()
        }),
      ])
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
        { mode: this.prefs.mode, tempo: this.prefs.tempo, accompany: this.prefs.accompany, practise: this.practiseStaves(), loop: this.loopOn ? this.loop : null },
        {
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
            const acc = this.engine?.accuracy()
            if (acc !== null && acc !== undefined) this.passes = [...this.passes, acc].slice(-8)
            this.emit('change', undefined)
          },
        },
      )
      this.applyPrograms()
      localStorage.setItem('etude.lastPiece', piece.id)
    } catch (e) {
      this.error = `Could not load ${piece.title}: ${(e as Error).message}`
    } finally {
      this.loading = false
      this.emit('score', undefined)
      this.emit('change', undefined)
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

  private onInput(e: NoteInput): void {
    if (e.on) {
      if (e.source !== 'midi' && !this.audioReady) void this.enableAudio()
      if (e.source !== 'midi' || this.prefs.echo) this.synth?.noteOn(ECHO_CHANNEL, e.pitch, e.velocity)
      const wasRunning = this.engine?.running
      const judgement = this.engine?.noteOn(e.pitch, e.time) ?? 'ignored'
      if (judgement !== 'ignored') this.pendingNotes++
      if (!wasRunning && this.engine?.running) this.finishedStats = null
      this.held.set(e.pitch, judgement)
    } else {
      this.held.delete(e.pitch)
      if (e.source !== 'midi' || this.prefs.echo) this.synth?.noteOff(ECHO_CHANNEL, e.pitch)
    }
    this.emit('change', undefined)
  }

  play(): void {
    if (!this.engine) return
    if (!this.audioReady) void this.enableAudio()
    this.finishedStats = null
    this.engine.start(performance.now())
    this.emit('change', undefined)
  }

  pause(): void {
    this.engine?.pause()
    this.synth?.silence()
    this.emit('change', undefined)
  }

  toggle(): void {
    if (this.engine?.running) this.pause()
    else this.play()
  }

  seek(ms: number): void {
    if (!this.engine) return
    const wasRunning = this.engine.running
    this.pause()
    this.engine.seek(ms)
    this.finishedStats = null
    if (wasRunning) this.play()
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
    this.engine?.configure({ loop: on ? this.loop : null })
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
