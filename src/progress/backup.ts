import type { DayLog, PieceProgress } from './store'
import { mergePins, PINS_KEY, type StoredPins } from '../hands/pins'

/**
 * Moving Étude's saved data between browsers: settings, progress per piece and the practice calendar all
 * live in localStorage under keys starting "etude.". A backup is one JSON file holding every such key, so
 * keys added later travel too.
 */

export const BACKUP_FORMAT = 'etude-backup'
export const BACKUP_VERSION = 1
const PREFIX = 'etude.'
const KEY_RE = /^etude\.[A-Za-z0-9_.-]{1,64}$/
/** Far above any real backup; stops a wrong file from filling the browser's storage. */
const MAX_BYTES = 8 * 1024 * 1024

export interface Backup {
  format: typeof BACKUP_FORMAT
  version: number
  exportedAt: string
  data: Record<string, unknown>
}

export type StorageLike = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>

function ownKeys(storage: StorageLike): string[] {
  const keys: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i)
    if (k && k.startsWith(PREFIX)) keys.push(k)
  }
  return keys.sort()
}

function parse(raw: string | null): unknown {
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** Everything Étude has saved in this browser. */
export function collect(storage: StorageLike, now = new Date()): Backup {
  const data: Record<string, unknown> = {}
  for (const k of ownKeys(storage)) data[k] = parse(storage.getItem(k))
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: now.toISOString(), data }
}

export function backupFileName(now = new Date()): string {
  const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return `etude-backup-${d}.json`
}

/** Reads a backup file, refusing anything that is not one. */
export function readBackup(text: string): { backup: Backup } | { error: string } {
  if (text.length > MAX_BYTES) return { error: 'This file exceeds the Étude backup size limit.' }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { error: 'Choose the JSON file you exported from Étude.' }
  }
  const b = value as Partial<Backup> | null
  if (!b || typeof b !== 'object' || b.format !== BACKUP_FORMAT) return { error: 'Choose a backup exported from Étude.' }
  if (typeof b.version !== 'number' || b.version > BACKUP_VERSION) return { error: 'This backup needs a newer version of Étude. Reload the page and try again.' }
  if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) return { error: 'This backup doesn’t contain any practice data or settings.' }
  const data: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(b.data)) {
    if (!KEY_RE.test(k)) return { error: `This backup has an entry Étude does not use (${k.slice(0, 40)}).` }
    data[k] = v
  }
  return { backup: { format: BACKUP_FORMAT, version: b.version, exportedAt: typeof b.exportedAt === 'string' ? b.exportedAt : '', data } }
}

export interface BackupSummary {
  pieces: number
  passes: number
  days: number
  exportedAt: Date | null
  hasSettings: boolean
}

const progressOf = (data: Record<string, unknown>) => (data['etude.progress.v1'] ?? {}) as Record<string, PieceProgress>
const daysOf = (data: Record<string, unknown>) => (data['etude.days.v1'] ?? {}) as DayLog

/** What a backup (or this browser) holds, for the import preview. */
export function summarize(data: Record<string, unknown>, exportedAt = ''): BackupSummary {
  const progress = progressOf(data)
  const pieces = Object.values(progress).filter((p) => p && typeof p === 'object')
  const at = exportedAt ? new Date(exportedAt) : null
  return {
    pieces: pieces.length,
    passes: pieces.reduce((n, p) => n + (Array.isArray(p.passes) ? p.passes.length : 0), 0),
    days: Object.keys(daysOf(data)).length,
    exportedAt: at && !Number.isNaN(at.getTime()) ? at : null,
    hasSettings: 'etude.prefs' in data,
  }
}

/** Replaces everything Étude has saved here with the backup. */
export function replaceWith(storage: StorageLike, backup: Backup): void {
  for (const k of ownKeys(storage)) storage.removeItem(k)
  for (const [k, v] of Object.entries(backup.data)) storage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))
}

const MAX_PASSES = 25
const maxOf = (a: number | null | undefined, b: number | null | undefined) => (a == null ? b ?? null : b == null ? a : Math.max(a, b))

/** Two computers' records of one piece: every pass from both, the better bests, the newer settings. */
export function mergePiece(a: PieceProgress, b: PieceProgress): PieceProgress {
  const newer = (b.lastPlayed ?? 0) > (a.lastPlayed ?? 0) ? b : a
  const seen = new Set<string>()
  const passes = [...(a.passes ?? []), ...(b.passes ?? [])]
    .filter((p) => {
      const id = `${p.at}|${p.mode}|${p.tempo}|${p.accuracy}`
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
    .sort((x, y) => x.at - y.at)
    .slice(-MAX_PASSES)
  const wholeScoreBest: PieceProgress['wholeScoreBest'] = { ...(a.wholeScoreBest ?? {}) }
  for (const [mode, v] of Object.entries(b.wholeScoreBest ?? {}) as Array<[keyof NonNullable<PieceProgress['wholeScoreBest']>, number]>) {
    wholeScoreBest[mode] = Math.max(wholeScoreBest[mode] ?? 0, v)
  }
  // Bar scores are running averages and cannot be combined exactly: keep the newer computer's.
  const bars = { ...(newer === a ? b.bars : a.bars), ...newer.bars }
  return {
    firstPlayed: Math.min(a.firstPlayed ?? Infinity, b.firstPlayed ?? Infinity),
    lastPlayed: Math.max(a.lastPlayed ?? 0, b.lastPlayed ?? 0),
    passes,
    best: maxOf(a.best, b.best),
    bestTempo: maxOf(a.bestTempo, b.bestTempo),
    ...(Object.keys(wholeScoreBest).length ? { wholeScoreBest } : {}),
    bars,
    settings: newer.settings ?? {},
  }
}

/**
 * Adds a backup to what this browser has saved. Progress keeps both computers' passes and the better bests;
 * a day practised on both keeps the larger figures (importing the same file twice changes nothing); this
 * browser's own settings stay, since timing calibration and MIDI sound belong to the computer.
 */
export function mergeInto(storage: StorageLike, backup: Backup): void {
  const local = collect(storage).data
  for (const [k, incoming] of Object.entries(backup.data)) {
    const here = local[k]
    let next: unknown
    if (here === undefined) next = incoming
    else if (k === 'etude.progress.v1') {
      const merged: Record<string, PieceProgress> = { ...progressOf(local) }
      for (const [id, p] of Object.entries(progressOf(backup.data))) merged[id] = merged[id] ? mergePiece(merged[id], p) : p
      next = merged
    } else if (k === 'etude.days.v1') {
      const merged: DayLog = { ...daysOf(local) }
      for (const [day, d] of Object.entries(daysOf(backup.data))) {
        const h = merged[day]
        merged[day] = h
          ? {
              notes: Math.max(h.notes, d.notes),
              ms: Math.max(h.ms, d.ms),
              ...(h.fullPasses != null || d.fullPasses != null ? { fullPasses: Math.max(h.fullPasses ?? 0, d.fullPasses ?? 0) } : {}),
              ...(h.targetPasses != null || d.targetPasses != null ? { targetPasses: Math.max(h.targetPasses ?? 0, d.targetPasses ?? 0) } : {}),
            }
          : d
      }
      next = merged
    } else if (k === PINS_KEY && here && typeof here === 'object' && incoming && typeof incoming === 'object') {
      // Fingers chosen for notes: both sides' choices, the newer one where they differ.
      next = mergePins(here as StoredPins, incoming as StoredPins)
    } else if (k === 'etude.prefs' && here && typeof here === 'object' && incoming && typeof incoming === 'object') {
      next = { ...(incoming as object), ...(here as object) }
    } else continue
    storage.setItem(k, typeof next === 'string' ? next : JSON.stringify(next))
  }
}
