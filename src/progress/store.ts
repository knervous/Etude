import { accuracyOf, type BarStats, type Mode, type Stats } from '../practice/engine'
import { PRACTICE_TARGET } from '../learningPaths'

/** One finished pass through a piece or a loop. */
export interface PassRecord {
  at: number
  mode: Mode
  tempo: number
  /** Who played what, e.g. "Piano · right hand". */
  part: string
  accuracy: number | null
  stats: Stats
  loop: { from: number; to: number } | null
  /** Median timing offset in real ms (play mode), negative = early. */
  medianOffset: number | null
  wholeScore?: boolean
  /** Stopped before the end by the player: kept in the history, never counted towards a best. */
  partial?: boolean
}

export interface BarMemory {
  /** Exponential moving average of the bar's accuracy, 0-100. */
  score: number
  attempts: number
}

export interface PieceSettings {
  tempo?: number
  hands?: string
  partIndex?: number
  loop?: { from: number; to: number } | null
  /** Semitones up (+) or down (−) from the written key. */
  transpose?: number
}

export interface PieceProgress {
  firstPlayed: number
  lastPlayed: number
  passes: PassRecord[]
  best: number | null
  /** Fastest tempo at which a full pass scored 90% or more. */
  bestTempo: number | null
  wholeScoreBest?: Partial<Record<Exclude<Mode, 'listen'>, number>>
  bars: Record<number, BarMemory>
  settings: PieceSettings
}

/** Notes played per calendar day (local time), for the practice calendar and streak. */
export type DayLog = Record<string, { notes: number; ms: number; fullPasses?: number; targetPasses?: number }>

const KEY = 'etude.progress.v1'
const DAYS = 'etude.days.v1'
const MAX_PASSES = 25
const BAR_WEIGHT = 0.4

export const dayKey = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

export class ProgressStore {
  private data: Record<string, PieceProgress>
  private days: DayLog
  private listeners = new Set<() => void>()
  private storage: StorageLike | null

  constructor(storage: StorageLike | null = typeof localStorage === 'undefined' ? null : localStorage) {
    this.storage = storage
    this.data = this.read(KEY, {})
    this.days = this.read(DAYS, {})
  }

  private read<T>(key: string, fallback: T): T {
    try {
      const raw = this.storage?.getItem(key)
      return raw ? (JSON.parse(raw) as T) : fallback
    } catch {
      return fallback
    }
  }

  private save(): void {
    try {
      this.storage?.setItem(KEY, JSON.stringify(this.data))
      this.storage?.setItem(DAYS, JSON.stringify(this.days))
    } catch {
      // Storage full or blocked: keep working in memory.
    }
    for (const fn of this.listeners) fn()
  }

  /** Stops writing to storage (keeps working in memory), e.g. while saved data is being replaced. */
  detach(): void {
    this.storage = null
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  get(id: string): PieceProgress | undefined {
    return this.data[id]
  }

  all(): Record<string, PieceProgress> {
    return this.data
  }

  private ensure(id: string, now: number): PieceProgress {
    return (this.data[id] ??= { firstPlayed: now, lastPlayed: now, passes: [], best: null, bestTempo: null, bars: {}, settings: {} })
  }

  record(id: string, pass: Omit<PassRecord, 'at'>, bars: Map<number, BarStats>, now = Date.now()): PieceProgress {
    const p = this.ensure(id, now)
    p.lastPlayed = now
    p.passes = [...p.passes, { ...pass, at: now }].slice(-MAX_PASSES)
    const fullPiece = !pass.loop && pass.mode !== 'listen' && !pass.partial
    if (fullPiece && pass.accuracy !== null) {
      p.best = Math.max(p.best ?? 0, pass.accuracy)
      if (pass.accuracy >= 90) p.bestTempo = Math.max(p.bestTempo ?? 0, pass.tempo)
    }
    if (pass.wholeScore && !pass.partial && !pass.loop && pass.mode !== 'listen' && pass.accuracy !== null) {
      const best = (p.wholeScoreBest ??= {})
      best[pass.mode] = Math.max(best[pass.mode] ?? 0, pass.accuracy)
      const { good, early, late, retry, hinted } = pass.stats
      if (good + early + late + retry + hinted > 0) {
        const day = (this.days[dayKey(now)] ??= { notes: 0, ms: 0 })
        day.fullPasses = (day.fullPasses ?? 0) + 1
        if (pass.accuracy >= PRACTICE_TARGET) day.targetPasses = (day.targetPasses ?? 0) + 1
      }
    }
    if (pass.mode !== 'listen') {
      for (const [m, b] of bars) {
        const acc = accuracyOf(b)
        if (acc === null) continue
        const prev = p.bars[m]
        p.bars[m] = prev
          ? { score: Math.round(prev.score * (1 - BAR_WEIGHT) + acc * BAR_WEIGHT), attempts: prev.attempts + 1 }
          : { score: acc, attempts: 1 }
      }
    }
    this.save()
    return p
  }

  saveSettings(id: string, settings: PieceSettings, now = Date.now()): void {
    const p = this.ensure(id, now)
    p.settings = { ...p.settings, ...settings }
    this.save()
  }

  logPractice(notes: number, ms: number, now = Date.now()): void {
    if (notes <= 0 && ms <= 0) return
    const d = (this.days[dayKey(now)] ??= { notes: 0, ms: 0 })
    d.notes += notes
    d.ms += ms
    this.save()
  }

  dayLog(): DayLog {
    return this.days
  }

  /** Consecutive days with practice, ending today (or yesterday, if today has none yet). */
  streak(now = Date.now()): number {
    let n = 0
    let t = now
    if (!this.days[dayKey(t)]) t -= 86_400_000
    while (this.days[dayKey(t)]) {
      n++
      t -= 86_400_000
    }
    return n
  }

  /** The bars that need the most work: lowest remembered score first. */
  weakestBars(id: string, count = 4): number[] {
    const bars = this.data[id]?.bars ?? {}
    return Object.entries(bars)
      .filter(([, b]) => b.score < 90)
      .sort((a, b) => a[1].score - b[1].score)
      .slice(0, count)
      .map(([m]) => Number(m))
      .sort((a, b) => a - b)
  }
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return Math.round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2)
}
