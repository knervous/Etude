import { describe, expect, test } from 'vitest'
import { backupFileName, collect, mergeInto, readBackup, replaceWith, summarize, type StorageLike } from './backup'
import type { PieceProgress } from './store'

function memory(init: Record<string, unknown> = {}): StorageLike & { dump(): Record<string, unknown> } {
  const m = new Map<string, string>(Object.entries(init).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]))
  return {
    get length() { return m.size },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    dump: () => Object.fromEntries([...m].map(([k, v]) => [k, JSON.parse(v)])),
  }
}

const pass = (at: number, accuracy: number) => ({ at, mode: 'play' as const, tempo: 0.8, part: 'Piano', accuracy, stats: { good: 10, early: 0, late: 0, retry: 0, hinted: 0, missed: 0, wrong: 0 }, loop: null, medianOffset: null })
const piece = (over: Partial<PieceProgress>): PieceProgress => ({ firstPlayed: 1000, lastPlayed: 1000, passes: [], best: null, bestTempo: null, bars: {}, settings: {}, ...over })

describe('backup', () => {
  test('collects every Étude key and nothing else', () => {
    const s = memory({ 'etude.prefs': { zoom: 60 }, 'etude.days.v1': { '2026-12-01': { notes: 5, ms: 1000 } }, 'other.app': 'x' })
    const b = collect(s, new Date('2026-12-10T12:00:00Z'))
    expect(Object.keys(b.data)).toEqual(['etude.days.v1', 'etude.prefs'])
    expect(b.data['etude.prefs']).toEqual({ zoom: 60 })
    expect(backupFileName(new Date(2026, 11, 10))).toBe('etude-backup-2026-12-10.json')
  })

  test('round trip through a file restores the same data', () => {
    const s = memory({ 'etude.prefs': { zoom: 60 }, 'etude.progress.v1': { a: piece({ best: 90 }) } })
    const file = JSON.stringify(collect(s))
    const read = readBackup(file)
    if (!('backup' in read)) throw new Error(read.error)
    const t = memory({ 'etude.prefs': { zoom: 40 }, 'etude.old': 1 })
    replaceWith(t, read.backup)
    expect(t.dump()).toEqual(s.dump())
  })

  test('refuses files that are not backups', () => {
    expect(readBackup('not json')).toHaveProperty('error')
    expect(readBackup(JSON.stringify({ hello: 1 }))).toHaveProperty('error')
    expect(readBackup(JSON.stringify({ format: 'etude-backup', version: 99, data: {} }))).toHaveProperty('error')
    expect(readBackup(JSON.stringify({ format: 'etude-backup', version: 1, data: { 'evil.key': 1 } }))).toHaveProperty('error')
    expect(readBackup(JSON.stringify({ format: 'etude-backup', version: 1, data: [] }))).toHaveProperty('error')
  })

  test('summarises what a backup holds', () => {
    const sum = summarize({ 'etude.progress.v1': { a: piece({ passes: [pass(1, 80), pass(2, 90)] }), b: piece({}) }, 'etude.days.v1': { d1: { notes: 1, ms: 1 } }, 'etude.prefs': {} }, '2026-12-10T12:00:00Z')
    expect(sum).toMatchObject({ pieces: 2, passes: 2, days: 1, hasSettings: true })
    expect(sum.exportedAt?.toISOString()).toBe('2026-12-10T12:00:00.000Z')
  })

  test('merging keeps both computers’ progress, is idempotent, and keeps this computer’s settings', () => {
    const here = memory({
      'etude.prefs': { zoom: 50, latency: 40 },
      'etude.progress.v1': { a: piece({ lastPlayed: 2000, passes: [pass(2000, 70)], best: 70, settings: { tempo: 0.7 } }) },
      'etude.days.v1': { d1: { notes: 100, ms: 60000 } },
    })
    const there = memory({
      'etude.prefs': { zoom: 70, latency: 90, view: 'hands' },
      'etude.progress.v1': { a: piece({ lastPlayed: 3000, passes: [pass(3000, 95)], best: 95, bestTempo: 0.8, settings: { tempo: 0.9 } }), b: piece({ best: 50 }) },
      'etude.days.v1': { d1: { notes: 40, ms: 90000 }, d2: { notes: 10, ms: 1000 } },
    })
    const backup = collect(there)
    mergeInto(here, backup)
    const once = JSON.stringify(here.dump())
    mergeInto(here, backup)
    expect(JSON.stringify(here.dump())).toBe(once)
    const out = here.dump() as Record<string, any>
    expect(out['etude.prefs']).toEqual({ zoom: 50, latency: 40, view: 'hands' })
    const a = out['etude.progress.v1'].a as PieceProgress
    expect(a.passes.map((p) => p.at)).toEqual([2000, 3000])
    expect(a).toMatchObject({ best: 95, bestTempo: 0.8, lastPlayed: 3000, settings: { tempo: 0.9 } })
    expect(out['etude.progress.v1'].b.best).toBe(50)
    expect(out['etude.days.v1']).toEqual({ d1: { notes: 100, ms: 90000 }, d2: { notes: 10, ms: 1000 } })
  })
})
