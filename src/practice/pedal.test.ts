import { describe, expect, it } from 'vitest'
import { comparePedal, pedalMarks, spanAt } from './pedal'

const spans = [
  { part: 0, onMs: 0, offMs: 1000 },
  { part: 0, onMs: 1000, offMs: 2000 },
  { part: 0, onMs: 3000, offMs: 4000 },
]

describe('pedal', () => {
  it('finds the span sounding at a moment', () => {
    expect(spanAt(spans, 0)).toBe(0)
    expect(spanAt(spans, 999)).toBe(0)
    expect(spanAt(spans, 1000)).toBe(1)
    expect(spanAt(spans, 2500)).toBe(-1)
    expect(spanAt(spans, 3999)).toBe(2)
    expect(spanAt(spans, 4000)).toBe(-1)
    expect(spanAt([], 10)).toBe(-1)
  })

  it('lists presses, changes and releases', () => {
    expect(pedalMarks(spans, 0, 5000)).toEqual([
      { ms: 0, kind: 'press' },
      { ms: 1000, kind: 'change' },
      { ms: 2000, kind: 'release' },
      { ms: 3000, kind: 'press' },
      { ms: 4000, kind: 'release' },
    ])
    expect(pedalMarks(spans, 1500, 3500).map((m) => m.kind)).toEqual(['release', 'press'])
  })

  it('judges each mark by the nearest move and measures how much of the marked time was held', () => {
    const report = comparePedal(spans, [
      { ms: 20, down: true },
      { ms: 980, down: false },
      { ms: 1250, down: true }, // the change, 250 ms late
      { ms: 2010, down: false },
      // the press at 3000 is missed; the release at 4000 finds no press to lift
    ], 0, 5000, 100, false)
    expect(report.marks.map((m) => m.result)).toEqual(['on-time', 'late', 'on-time', 'missed', 'missed'])
    expect(report.onTime).toBe(2)
    expect(report.late).toBe(1)
    expect(report.missed).toBe(2)
    // Held 20–980 and 1250–2000 of the marked 3000 ms.
    expect(report.held).toBeCloseTo((960 + 750) / 3000, 3)
    // 10 ms held into the unmarked 2000 ms.
    expect(report.blurred).toBeCloseTo(10 / 2000, 3)
  })

  it('counts a pedal already down at the start of the stretch', () => {
    const report = comparePedal([{ part: 0, onMs: 0, offMs: 1000 }], [{ ms: 1000, down: false }], 0, 1000, 100, true)
    expect(report.held).toBe(1)
    expect(report.marks).toEqual([{ ms: 0, kind: 'press', result: 'missed' }, { ms: 1000, kind: 'release', result: 'on-time' }])
  })
})
