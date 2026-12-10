import type { Score, ScoreNote } from '../score/types'

export type Mode = 'wait' | 'play' | 'listen'
/**
 * good: right note in time · early/late: right note outside the tight window · retry: right note after a wrong
 * one (wait mode) · hinted: right note after the app showed the key (wait mode) · missed: never played (play mode).
 */
export type Result = 'good' | 'early' | 'late' | 'retry' | 'hinted' | 'missed'
export type Judgement = 'match' | 'wrong' | 'ignored'

export interface EngineSettings {
  mode: Mode
  /** Playback speed factor: 1 is the score's own tempo. */
  tempo: number
  /** Staves the player plays. */
  practise: number[]
  /** Whether the other staves sound. */
  accompany: boolean
  /** Measure indices, inclusive. */
  loop: { from: number; to: number } | null
  /** Timing windows in real milliseconds at full tempo (play mode); they widen as the tempo drops. */
  goodMs: number
  okMs: number
  /** Delay from hearing a note to its key press arriving (audio out + MIDI in); subtracted from every press. */
  latencyMs: number
  /** Wait mode: show the keys after this long stuck on one step (real ms). null: never. */
  hintAfterMs: number | null
}

export const defaultSettings: EngineSettings = {
  mode: 'wait',
  tempo: 1,
  practise: [],
  accompany: true,
  loop: null,
  goodMs: 90,
  okMs: 250,
  latencyMs: 0,
  hintAfterMs: 3000,
}

/**
 * Windows widen as the tempo drops (by √(1/tempo), at most double), so a slow practice tempo is not
 * judged more strictly in musical terms than the full one.
 */
export function windowScale(tempo: number): number {
  return Math.min(2, Math.max(1, Math.sqrt(1 / Math.max(tempo, 0.01))))
}

export interface Stats {
  good: number
  early: number
  late: number
  retry: number
  hinted: number
  missed: number
  wrong: number
  /** Practised notes in the current pass range. */
  total: number
}

export interface Step {
  onMs: number
  notes: ScoreNote[]
}

export interface EngineEvents {
  result?(note: ScoreNote, result: Result | null): void
  /** A wrong key, with the expected note nearest to it (for showing what was meant), if any. */
  wrong?(pitch: number, near: ScoreNote | null): void
  /** A note the app should sound: its real-time length is durMs / tempo. */
  play?(note: ScoreNote, realDurMs: number): void
  step?(step: Step | null): void
  finished?(stats: Stats): void
  pass?(stats: Stats): void
}

const emptyStats = (total: number): Stats => ({ good: 0, early: 0, late: 0, retry: 0, hinted: 0, missed: 0, wrong: 0, total })

/** Per-bar tallies for the current pass: the heat map and "practise the weakest bars". */
export interface BarStats {
  good: number
  close: number
  missed: number
  wrong: number
  total: number
}

/** Score for a set of results: wrong and late notes cost half, misses cost all. 0-100, or null if nothing judged. */
export function accuracyOf(s: { good: number; close: number; missed: number; wrong: number }): number | null {
  const judged = s.good + s.close + s.missed
  if (!judged) return null
  return Math.round((100 * (s.good + 0.5 * s.close)) / (judged + 0.5 * s.wrong))
}

function lowerBound<T>(items: T[], value: number, key: (t: T) => number): number {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (key(items[mid]) < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

export class PracticeEngine {
  readonly score: Score
  settings: EngineSettings
  events: EngineEvents
  position = 0
  running = false
  waiting = false
  finished = false
  results = new Map<string, Result>()
  stats: Stats = emptyStats(0)
  bars = new Map<number, BarStats>()
  /** Signed timing offsets (real ms, negative = early) of notes matched in play mode this pass. */
  offsets: number[] = []
  steps: Step[] = []
  stepIndex = 0

  private practised: ScoreNote[] = []
  private autoplay: ScoreNote[] = []
  private autoCursor = 0
  private missCursor = 0
  private stepHadWrong = false
  private stepHinted = false
  /** Real time the clock started waiting at the current step, while running. */
  private waitSince: number | null = null
  /** Per practised note: half the gap to the nearest same-pitch note (score ms), so a late press can't take the next one. */
  private reach = new Map<string, number>()
  private lastReal = 0
  private byId: Map<string, ScoreNote>

  constructor(score: Score, settings: Partial<EngineSettings> = {}, events: EngineEvents = {}) {
    this.score = score
    this.settings = { ...defaultSettings, practise: score.staves, ...settings }
    this.events = events
    this.byId = new Map(score.notes.map((n) => [n.id, n]))
    this.rebuild()
    this.seek(this.rangeStart())
  }

  configure(patch: Partial<EngineSettings>): void {
    const before = this.settings
    this.settings = { ...before, ...patch }
    const structural =
      patch.mode !== undefined && patch.mode !== before.mode ||
      patch.practise !== undefined && patch.practise.join() !== before.practise.join() ||
      patch.accompany !== undefined && patch.accompany !== before.accompany ||
      patch.loop !== undefined && JSON.stringify(patch.loop) !== JSON.stringify(before.loop)
    if (!structural) return
    this.rebuild()
    const start = this.rangeStart()
    const end = this.rangeEnd()
    this.seek(this.position < start || this.position >= end ? start : this.position)
  }

  /** Score time at which the current pass starts (loop start or 0). */
  rangeStart(): number {
    const loop = this.settings.loop
    return loop ? this.score.measures[loop.from]?.startMs ?? 0 : 0
  }

  rangeEnd(): number {
    const loop = this.settings.loop
    if (!loop) return this.score.endMs
    return this.score.measures[loop.to + 1]?.startMs ?? this.score.endMs
  }

  currentStep(): Step | null {
    return this.settings.mode === 'wait' ? this.steps[this.stepIndex] ?? null : null
  }

  /** The bar at ms. Allows 1 ms of slack, because the clock parks just before a waiting note. */
  measureAt(ms: number): number {
    const i = lowerBound(this.score.measures, ms + 1, (m) => m.startMs) - 1
    return Math.max(0, i)
  }

  private rebuild(): void {
    const { mode, practise, accompany } = this.settings
    const mine = new Set(mode === 'listen' ? [] : practise)
    this.practised = this.score.notes.filter((n) => mine.has(n.staff) && !n.grace)
    this.autoplay = this.score.notes.filter((n) => (mine.has(n.staff) ? false : mode === 'listen' || accompany))
    const steps: Step[] = []
    for (const n of this.practised) {
      const last = steps[steps.length - 1]
      if (last && Math.abs(last.onMs - n.onMs) < 1) last.notes.push(n)
      else steps.push({ onMs: n.onMs, notes: [n] })
    }
    this.steps = steps
    this.reach = new Map()
    const lastByPitch = new Map<number, ScoreNote>()
    for (const n of this.practised) {
      const prev = lastByPitch.get(n.pitch)
      if (prev && n.onMs - prev.onMs > 1) {
        const half = (n.onMs - prev.onMs) / 2
        this.reach.set(n.id, half)
        this.reach.set(prev.id, Math.min(this.reach.get(prev.id) ?? Infinity, half))
      }
      lastByPitch.set(n.pitch, n)
    }
  }

  /** Real-ms windows at the current tempo. */
  windows(): { good: number; ok: number } {
    const k = windowScale(this.settings.tempo)
    return { good: this.settings.goodMs * k, ok: this.settings.okMs * k }
  }

  /** Wait mode: the notes to show on the keys, once the player has hesitated or played a wrong note. */
  hint(): ScoreNote[] {
    const step = this.currentStep()
    if (!step || this.settings.hintAfterMs === null || !(this.stepHinted || this.stepHadWrong)) return []
    return step.notes.filter((n) => !this.results.has(n.id))
  }

  private nextStep(): void {
    this.stepIndex++
    this.stepHadWrong = false
    this.stepHinted = false
    this.waitSince = null
    this.events.step?.(this.currentStep())
  }

  seek(ms: number): void {
    const start = this.rangeStart()
    const end = this.rangeEnd()
    this.position = Math.min(Math.max(ms, 0), this.score.endMs)
    this.finished = false
    this.waiting = false
    this.stepHadWrong = false
    this.stepHinted = false
    this.waitSince = null
    for (const [id] of this.results) {
      this.results.delete(id)
      const note = this.byId.get(id)
      if (note) this.events.result?.(note, null)
    }
    this.autoCursor = lowerBound(this.autoplay, this.position - 0.5, (n) => n.onMs)
    this.missCursor = lowerBound(this.practised, this.position - 0.5, (n) => n.onMs)
    this.stepIndex = lowerBound(this.steps, this.position - 0.5, (s) => s.onMs)
    const inRange = this.practised.filter((n) => n.onMs >= Math.max(start, this.position - 0.5) && n.onMs < end)
    this.stats = emptyStats(inRange.length)
    this.bars = new Map()
    for (const n of inRange) this.bar(n.measure).total++
    this.offsets = []
    this.events.step?.(this.currentStep())
  }

  coversWholePiece(): boolean {
    return !this.settings.loop && this.stats.total > 0 && this.stats.total === this.practised.length
  }

  start(realNow: number): void {
    if (this.finished) this.seek(this.rangeStart())
    this.running = true
    this.lastReal = realNow
  }

  pause(): void {
    this.running = false
    this.waiting = false
    this.waitSince = null
  }

  /** Advance the clock to realNow (performance.now() milliseconds). */
  update(realNow: number): void {
    if (!this.running) {
      this.lastReal = realNow
      return
    }
    const { tempo, mode, loop } = this.settings
    // In wait mode the player may get ahead of the clock; catch up quickly but smoothly rather than jump,
    // so the cursor stays with the player and accompaniment in between still sounds in order.
    let rate = tempo
    const lastDone = mode === 'wait' && this.stepIndex > 0 ? this.steps[this.stepIndex - 1] : undefined
    if (lastDone && lastDone.onMs - this.position > 5) rate = tempo * Math.min(4, 1 + (lastDone.onMs - this.position) / 300)
    let target = this.position + (realNow - this.lastReal) * rate
    this.lastReal = realNow

    this.waiting = false
    const step = mode === 'wait' ? this.steps[this.stepIndex] : undefined
    if (step) {
      // Stop just before the step so notes of other staves at the same instant sound with the player's notes.
      const limit = step.onMs - 0.5
      if (target >= limit) {
        target = Math.max(this.position, limit)
        this.waiting = true
        this.waitSince ??= realNow
        const after = this.settings.hintAfterMs
        if (after !== null && realNow - this.waitSince >= after) this.stepHinted = true
      }
    }

    const end = this.rangeEnd()
    if (target >= end && !(mode === 'wait' && step && step.onMs < end)) {
      this.cross(this.position, end)
      this.position = end
      if (loop) {
        this.events.pass?.({ ...this.stats })
        this.seek(this.rangeStart())
        this.lastReal = realNow
        return
      }
      this.running = false
      this.finished = true
      this.events.finished?.({ ...this.stats })
      return
    }
    this.cross(this.position, target)
    this.position = target
  }

  private cross(from: number, to: number): void {
    const { tempo, mode, latencyMs } = this.settings
    while (this.autoCursor < this.autoplay.length && this.autoplay[this.autoCursor].onMs < to) {
      const n = this.autoplay[this.autoCursor++]
      if (n.onMs >= from - 1) this.events.play?.(n, n.durMs / tempo)
    }
    if (mode !== 'play') return
    // A note is missed once its window has passed, allowing for the time a press takes to arrive.
    const window = (this.windows().ok + latencyMs) * tempo
    while (this.missCursor < this.practised.length && this.practised[this.missCursor].onMs + window < to) {
      const n = this.practised[this.missCursor++]
      if (!this.results.has(n.id)) this.mark(n, 'missed')
    }
  }

  private bar(measure: number): BarStats {
    let b = this.bars.get(measure)
    if (!b) this.bars.set(measure, (b = { good: 0, close: 0, missed: 0, wrong: 0, total: 0 }))
    return b
  }

  private wrongAt(pitch: number, measure: number, near: ScoreNote | null): void {
    this.stats.wrong++
    this.bar(measure).wrong++
    this.events.wrong?.(pitch, near)
  }

  private nearestPitch(notes: ScoreNote[], pitch: number): ScoreNote | null {
    let best: ScoreNote | null = null
    for (const n of notes) if (!best || Math.abs(n.pitch - pitch) < Math.abs(best.pitch - pitch)) best = n
    return best
  }

  private mark(note: ScoreNote, result: Result): void {
    this.results.set(note.id, result)
    this.stats[result]++
    const b = this.bar(note.measure)
    if (result === 'good') b.good++
    else if (result === 'missed') b.missed++
    else b.close++
    this.events.result?.(note, result)
  }

  /** A key went down. realTime is the event's performance.now() timestamp. */
  noteOn(pitch: number, realTime: number): Judgement {
    const { mode, tempo, latencyMs } = this.settings
    if (mode === 'listen') return 'ignored'
    realTime -= latencyMs

    if (mode === 'wait') {
      const step = this.steps[this.stepIndex]
      if (!step) return 'ignored'
      const open = step.notes.filter((n) => n.pitch === pitch && !this.results.has(n.id))
      if (open.length) {
        for (const n of open) this.mark(n, this.stepHadWrong ? 'retry' : this.stepHinted ? 'hinted' : 'good')
        if (step.notes.every((n) => this.results.has(n.id))) this.nextStep()
        // Playing the first note starts the clock: no need to reach for the space bar.
        if (!this.running) this.start(realTime)
        return 'match'
      }
      if (step.notes.some((n) => n.pitch === pitch)) return 'ignored'
      if (this.isGraceNear(pitch, step.onMs)) return 'ignored'
      this.stepHadWrong = true
      const unplayed = step.notes.filter((n) => !this.results.has(n.id))
      this.wrongAt(pitch, step.notes[0].measure, this.nearestPitch(unplayed.length ? unplayed : step.notes, pitch))
      return 'wrong'
    }

    // Play-along: match the nearest unplayed note of that pitch inside the window.
    const at = this.running ? this.position - (this.lastReal - realTime) * tempo : this.position
    const { good, ok } = this.windows()
    const window = ok * tempo
    let best: ScoreNote | null = null
    const nearby: ScoreNote[] = []
    for (let i = lowerBound(this.practised, at - window, (n) => n.onMs); i < this.practised.length; i++) {
      const n = this.practised[i]
      if (n.onMs > at + window) break
      if (this.results.has(n.id)) continue
      nearby.push(n)
      if (n.pitch !== pitch || Math.abs(n.onMs - at) > (this.reach.get(n.id) ?? Infinity)) continue
      if (!best || Math.abs(n.onMs - at) < Math.abs(best.onMs - at)) best = n
    }
    if (!best) {
      if (this.isGraceNear(pitch, at)) return 'ignored'
      this.wrongAt(pitch, this.measureAt(at), this.nearestPitch(nearby, pitch))
      return 'wrong'
    }
    const offset = (at - best.onMs) / tempo
    this.offsets.push(offset)
    this.mark(best, Math.abs(offset) <= good ? 'good' : offset < 0 ? 'early' : 'late')
    return 'match'
  }

  private isGraceNear(pitch: number, ms: number): boolean {
    const mine = new Set(this.settings.practise)
    const i = lowerBound(this.score.notes, ms - 1500, (n) => n.onMs)
    for (let k = i; k < this.score.notes.length && this.score.notes[k].onMs <= ms + 200; k++) {
      const n = this.score.notes[k]
      if (n.grace && n.pitch === pitch && mine.has(n.staff)) return true
    }
    return false
  }

  accuracy(): number | null {
    const s = this.stats
    return accuracyOf({ good: s.good, close: s.early + s.late + s.retry + s.hinted, missed: s.missed, wrong: s.wrong })
  }

}
