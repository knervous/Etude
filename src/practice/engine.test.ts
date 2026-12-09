import { describe, expect, it } from 'vitest'
import { PracticeEngine, windowScale, type Result } from './engine'
import type { Score, ScoreNote } from '../score/types'

// Two bars of 4/4 at 120 bpm (500 ms a beat). Right hand on staff 1, left hand on staff 2.
function note(id: string, staff: number, pitch: number, onMs: number, durMs = 500, extra: Partial<ScoreNote> = {}): ScoreNote {
  return { id, staff, layer: 1, part: 0, pitch, onMs, durMs, measure: onMs >= 2000 ? 1 : 0, grace: false, tied: [], ...extra }
}
function score(): Score {
  const notes = [
    note('r1', 1, 72, 0), note('l1', 2, 48, 0, 2000),
    note('r2', 1, 74, 500), note('r3', 1, 76, 1000), note('r4', 1, 77, 1500),
    note('r5', 1, 79, 2000), note('l2', 2, 43, 2000, 2000), note('r6', 1, 77, 2500),
  ].sort((a, b) => a.onMs - b.onMs || a.pitch - b.pitch)
  return {
    parts: [{ index: 0, name: 'Piano', staves: [1, 2], program: 0 }],
    staves: [1, 2],
    measures: [{ id: 'm1', index: 0, label: '1', startMs: 0 }, { id: 'm2', index: 1, label: '2', startMs: 2000 }],
    notes,
    onsets: [],
    tieHead: new Map(),
    endMs: 4000,
    minPitch: 43,
    maxPitch: 79,
  }
}

function harness(settings = {}) {
  const played: string[] = []
  const results: Record<string, Result | null> = {}
  const e = new PracticeEngine(score(), settings, {
    play: (n) => played.push(n.id),
    result: (n, r) => (results[n.id] = r),
  })
  return { e, played, results }
}

describe('wait mode', () => {
  it('starts on the first correct note and waits at each step', () => {
    const { e, results } = harness({ mode: 'wait', practise: [1], accompany: true })
    expect(e.running).toBe(false)
    expect(e.noteOn(72, 0)).toBe('match')
    expect(e.running).toBe(true)
    expect(results.r1).toBe('good')
    e.update(2000) // two seconds pass, but the clock stops just before the next step (500 ms)
    expect(e.position).toBeCloseTo(499.5)
    expect(e.waiting).toBe(true)
    expect(e.noteOn(74, 2000)).toBe('match')
    e.update(2100)
    expect(e.position).toBeCloseTo(599.5)
  })

  it('catches up when the player is ahead of the clock', () => {
    const { e } = harness({ mode: 'wait', practise: [1], tempo: 0.5 })
    e.noteOn(72, 0)
    e.noteOn(74, 50)
    e.noteOn(76, 100) // three steps in 100 ms; the clock at half speed would need 2 s to reach 1000 ms
    e.update(100)
    const caughtUpAt = (() => { for (let t = 116; t < 2000; t += 16) { e.update(t); if (e.position >= 999) return t } return Infinity })()
    expect(caughtUpAt).toBeLessThan(900)
    expect(e.position).toBeLessThan(1500) // and it still stops at the next unplayed step
  })

  it('reports the bar of the note it waits on, even at a barline', () => {
    const { e } = harness({ mode: 'wait', practise: [1] })
    for (const [p, t] of [[72, 0], [74, 600], [76, 1200], [77, 1800]]) { e.update(t); e.noteOn(p, t) }
    e.update(4000)
    expect(e.waiting).toBe(true)
    expect(e.position).toBeCloseTo(1999.5)
    expect(e.measureAt(e.position)).toBe(1)
  })

  it('counts a wrong note and grades the step as a retry', () => {
    const { e, results } = harness({ mode: 'wait', practise: [1] })
    e.noteOn(72, 0)
    e.update(600)
    expect(e.noteOn(60, 600)).toBe('wrong')
    expect(e.noteOn(74, 700)).toBe('match')
    expect(results.r2).toBe('retry')
    expect(e.stats.wrong).toBe(1)
  })

  it('needs every note of a chord across both hands', () => {
    const { e } = harness({ mode: 'wait', practise: [1, 2] })
    expect(e.noteOn(72, 0)).toBe('match')
    expect(e.stepIndex).toBe(0)
    expect(e.noteOn(48, 10)).toBe('match')
    expect(e.stepIndex).toBe(1)
  })

  it('sounds the other hand when the player arrives, not before', () => {
    const { e, played } = harness({ mode: 'wait', practise: [1], accompany: true })
    e.noteOn(72, 0)
    e.update(16)
    expect(played).toEqual(['l1'])
    for (const [p, t] of [[74, 600], [76, 1200], [77, 1800]]) { e.update(t); e.noteOn(p, t) }
    e.update(2600)
    expect(played).toEqual(['l1']) // waiting at bar 2: the left-hand G is held back
    e.noteOn(79, 2600)
    e.update(2616)
    expect(played).toEqual(['l1', 'l2'])
  })
})

describe('play-along mode', () => {
  it('grades by timing and marks unplayed notes missed', () => {
    const { e, results } = harness({ mode: 'play', practise: [1], tempo: 1 })
    e.start(0)
    e.update(10)
    expect(e.noteOn(72, 10)).toBe('match') // 10 ms late
    e.update(400)
    expect(e.noteOn(74, 380)).toBe('match') // 120 ms early
    e.update(1600)
    expect(results).toMatchObject({ r1: 'good', r2: 'early', r3: 'missed' })
    expect(e.noteOn(60, 1600)).toBe('wrong')
  })

  it('widens the windows as the tempo drops (by the square root, up to double)', () => {
    expect(windowScale(1)).toBe(1)
    expect(windowScale(0.5)).toBeCloseTo(Math.SQRT2)
    expect(windowScale(0.1)).toBe(2)
    const { e, results } = harness({ mode: 'play', practise: [1], tempo: 0.5 })
    e.start(0)
    e.update(1100) // half speed: 1100 real ms = 550 score ms
    expect(e.noteOn(74, 1100)).toBe('match') // 100 real ms late: inside the widened 127 ms
    expect(results.r2).toBe('good')
    e.update(2150)
    expect(e.noteOn(76, 2150)).toBe('match') // 150 real ms late
    expect(results.r3).toBe('late')
  })

  it("won't let a stray repeat of a pitch take the next note of that pitch", () => {
    const notes = [note('a', 1, 72, 0), note('b', 1, 72, 400), note('c', 1, 74, 800)]
    const e = new PracticeEngine({ ...score(), notes }, { mode: 'play', practise: [1] })
    e.start(0)
    e.update(5)
    expect(e.noteOn(72, 5)).toBe('match')
    e.update(150)
    expect(e.noteOn(72, 150)).toBe('wrong') // 250 ms before 'b', but past half the 400 ms gap
  })

  it('subtracts the measured latency from each press', () => {
    const { e, results } = harness({ mode: 'play', practise: [1], latencyMs: 60 })
    e.start(0)
    e.update(70)
    e.noteOn(72, 70)
    expect(results.r1).toBe('good')
    expect(e.offsets).toEqual([10])
  })
})

describe('hints and wrong notes', () => {
  it('shows the keys after a hesitation and grades the note as hinted', () => {
    const { e, results } = harness({ mode: 'wait', practise: [1] })
    e.noteOn(72, 0)
    e.update(600)
    expect(e.hint()).toEqual([])
    e.update(3000)
    expect(e.hint()).toEqual([])
    e.update(3700) // waiting since 600
    expect(e.hint().map((n) => n.id)).toEqual(['r2'])
    e.noteOn(74, 3800)
    expect(results.r2).toBe('hinted')
    expect(e.hint()).toEqual([])
    expect(e.accuracy()).toBe(75)
  })

  it('shows the keys after a wrong note, and reports the note that was meant', () => {
    const wrongs: Array<[number, string | undefined]> = []
    const e = new PracticeEngine(score(), { mode: 'wait', practise: [1, 2] }, { wrong: (p, near) => wrongs.push([p, near?.id]) })
    e.noteOn(72, 0)
    e.noteOn(50, 10) // left hand C3 expected (48): the nearest open note is l1
    expect(wrongs).toEqual([[50, 'l1']])
    expect(e.hint().map((n) => n.id)).toEqual(['l1'])
  })

  it('gives no hints when they are off', () => {
    const { e } = harness({ mode: 'wait', practise: [1], hintAfterMs: null })
    e.noteOn(72, 0)
    e.update(600)
    e.noteOn(60, 600)
    e.update(9000)
    expect(e.hint()).toEqual([])
  })
})

describe('per-bar stats', () => {
  it('tallies results and wrong notes by bar, and records play-mode offsets', () => {
    const { e } = harness({ mode: 'play', practise: [1] })
    expect(e.bars.get(0)?.total).toBe(4)
    expect(e.bars.get(1)?.total).toBe(2)
    e.start(0)
    e.update(10)
    e.noteOn(72, 10)
    e.update(380)
    e.noteOn(74, 380)
    e.update(2100)
    e.noteOn(60, 2100)
    expect(e.bars.get(0)).toMatchObject({ good: 1, close: 1, missed: 2 })
    expect(e.bars.get(1)).toMatchObject({ wrong: 1 })
    expect(e.offsets).toEqual([10, -120])
  })
})

describe('looping', () => {
  it('restarts the loop and reports each pass', () => {
    const passes: number[] = []
    const e = new PracticeEngine(score(), { mode: 'listen', loop: { from: 1, to: 1 } }, { pass: (s) => passes.push(s.total) })
    expect(e.position).toBe(2000)
    e.start(0)
    e.update(2100)
    expect(passes).toHaveLength(1)
    expect(e.position).toBe(2000)
  })
})
