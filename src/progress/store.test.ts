import { describe, expect, it } from 'vitest'
import { dayKey, median, ProgressStore } from './store'

const memory = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }
}
const stats = { good: 9, early: 0, late: 1, retry: 0, hinted: 0, missed: 0, wrong: 0, total: 10 }
const pass = { mode: 'play' as const, tempo: 0.8, part: 'Piano', accuracy: 95, stats, loop: null, medianOffset: 12 }

describe('ProgressStore', () => {
  it('records passes, best accuracy and best tempo, and persists them', () => {
    const storage = memory()
    const s = new ProgressStore(storage)
    s.record('p', pass, new Map([[0, { good: 4, close: 0, missed: 0, wrong: 0, total: 4 }]]), 1000)
    s.record('p', { ...pass, accuracy: 80, tempo: 1 }, new Map(), 2000)
    const again = new ProgressStore(storage).get('p')!
    expect(again.passes).toHaveLength(2)
    expect(again.best).toBe(95)
    expect(again.bestTempo).toBe(0.8)
    expect(again.bars[0]).toEqual({ score: 100, attempts: 1 })
  })

  it('remembers bar scores as a moving average and finds the weakest bars', () => {
    const s = new ProgressStore(memory())
    const bar = (good: number, missed: number) => ({ good, close: 0, missed, wrong: 0, total: good + missed })
    s.record('p', pass, new Map([[0, bar(4, 0)], [1, bar(0, 4)], [2, bar(2, 2)]]))
    s.record('p', pass, new Map([[1, bar(4, 0)]]))
    expect(s.get('p')!.bars[1]).toEqual({ score: 40, attempts: 2 })
    expect(s.weakestBars('p')).toEqual([1, 2])
  })

  it('ignores loop passes for the best score, and counts a streak of days', () => {
    const s = new ProgressStore(memory())
    s.record('p', { ...pass, loop: { from: 0, to: 1 } }, new Map())
    expect(s.get('p')!.best).toBeNull()
    const day = 86_400_000
    const now = new Date(2026, 11, 9, 12).getTime()
    s.logPractice(10, 60_000, now - 2 * day)
    s.logPractice(10, 60_000, now - day)
    expect(s.streak(now)).toBe(2)
    s.logPractice(5, 1000, now)
    expect(s.streak(now)).toBe(3)
    expect(Object.keys(s.dayLog())).toContain(dayKey(now))
  })

  it('keeps a run finished early in the history without counting it as a best', () => {
    const s = new ProgressStore(memory())
    s.record('p', { ...pass, accuracy: 100, partial: true, wholeScore: true }, new Map(), 1000)
    const p = s.get('p')!
    expect(p.passes).toHaveLength(1)
    expect(p.best).toBeNull()
    expect(p.bestTempo).toBeNull()
    expect(p.wholeScoreBest).toBeUndefined()
  })

  it('takes medians', () => {
    expect(median([])).toBeNull()
    expect(median([30, -10, 5])).toBe(5)
    expect(median([1, 2, 3, 4])).toBe(3)
  })

  it('keeps whole-score results by mode and tracks only qualifying passes in the daily routine', () => {
    const storage = memory()
    const s = new ProgressStore(storage)
    const now = new Date(2026, 11, 9, 12).getTime()
    s.record('p', { ...pass, wholeScore: false }, new Map(), now)
    s.record('p', { ...pass, wholeScore: true, loop: { from: 0, to: 0 } }, new Map(), now)
    s.record('p', { ...pass, wholeScore: true, mode: 'wait', accuracy: 85 }, new Map(), now)
    for (let i = 0; i < 30; i++) s.record('p', { ...pass, wholeScore: true, accuracy: 60 }, new Map(), now)
    const restored = new ProgressStore(storage)
    expect(restored.get('p')?.wholeScoreBest).toEqual({ wait: 85, play: 60 })
    expect(restored.dayLog()[dayKey(now)]).toEqual({ fullPasses: 31, targetPasses: 1, notes: 0, ms: 0 })
  })
})
