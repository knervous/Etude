import { describe, expect, test } from 'vitest'
import type { Score } from '../score/types'
import type { FromWorker, ToWorker } from './bake.worker'
import { BakePool, type FromPool, type ToPool } from './bakePool'
import type { PerformancePlan } from './motion'
import type { HandProfile } from './profile'

/** A worker that only records what it is asked; the test answers for it. */
class FakeWorker {
  received: ToWorker[] = []
  private listeners = new Set<(e: { data: FromWorker }) => void>()

  addEventListener(_type: 'message', fn: (e: { data: FromWorker }) => void): void {
    this.listeners.add(fn)
  }

  removeEventListener(_type: 'message', fn: (e: { data: FromWorker }) => void): void {
    this.listeners.delete(fn)
  }

  postMessage(m: ToWorker): void {
    this.received.push(m)
    // Nothing kept from before.
    if (m.type === 'load') queueMicrotask(() => this.send({ type: 'loaded', keep: m.keep, found: null }))
  }

  terminate(): void {}

  send(data: FromWorker): void {
    for (const fn of [...this.listeners]) fn({ data })
  }

  plans(): string[] {
    return this.received.flatMap((m) => (m.type === 'plan' ? [m.key] : []))
  }

  bakes(): Array<{ key: string; chunk: number }> {
    return this.received.flatMap((m) => (m.type === 'bake' ? [{ key: m.key, chunk: m.chunk }] : []))
  }
}

/** A long piece (planned about the playhead first): 700 notes over 210 s. */
const score = { parts: [], notes: Array.from({ length: 700 }, (_, i) => ({ id: `n${i}`, onMs: i * 300 })) } as unknown as Score
const plan = { hands: { left: null, right: { contacts: [{ off: 210_000 }] } } } as unknown as PerformancePlan
const size = { left: 0, right: 88 }
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

function setup(count = 3) {
  const workers: FakeWorker[] = []
  const pool = new BakePool(() => {
    const w = new FakeWorker()
    workers.push(w)
    return w as unknown as Worker
  }, count)
  for (const w of workers) w.send({ type: 'version', version: 'test' })
  const heard: FromPool[] = []
  pool.addEventListener('message', (e) => heard.push(e.data))
  const ask = (key: string, from = 0) => pool.postMessage({
    type: 'plan', key, score, part: 0, tempo: 1, hand: 'medium', pins: new Map(), profile: {} as HandProfile, from,
  } satisfies ToPool)
  const planned = (w: FakeWorker, key: string) => w.send({ type: 'planned', key, plan, size })
  return { pool, workers, heard, ask, planned }
}

describe('the bake pool under a moving playhead and changing settings', () => {
  test('settings changed again and again: the first worker plans the latest only, after the one under way', async () => {
    const { workers: [first], ask, planned } = setup()
    ask('A')
    await settle()
    ask('B')
    ask('C')
    await settle()
    expect(first.plans()).toEqual(['A#first@0'])
    planned(first, 'A#first@0')
    expect(first.plans()).toEqual(['A#first@0', 'C#first@0'])
    planned(first, 'C#first@0')
    expect(first.plans()).toEqual(['A#first@0', 'C#first@0', 'C#whole'])
  })

  test('a playhead moved out of the first look gets one of its own from another worker, until the whole plan is in', async () => {
    const { pool, workers: [first, second, third], heard, ask, planned } = setup()
    const done = (w: FakeWorker) => {
      const task = w.bakes().at(-1)!
      w.send({ type: 'chunk', key: task.key, side: 'right', chunk: task.chunk, data: new Float32Array(0) })
    }
    ask('P')
    await settle()
    planned(first, 'P#first@0')
    expect(first.plans()).toEqual(['P#first@0', 'P#whole'])
    // Every worker bakes from the first look; the one that made it by its key.
    for (const w of [first, second, third]) expect(w.received.filter((m) => m.type === 'track').at(-1)).toMatchObject({ key: 'P#first@0' })
    expect(first.received.find((m) => m.type === 'track')).toMatchObject({ plan: undefined })
    expect(third.bakes()).toEqual([{ key: 'P#first@0', chunk: 1 }])

    pool.postMessage({ type: 'want', key: 'P', t: 90_000 })
    expect(second.plans()).toEqual(['P#first@90000'])
    expect(second.received.at(-1)).toMatchObject({ window: [88_000, 102_000] })
    planned(second, 'P#first@90000')
    expect(heard.filter((m) => m.type === 'planned')).toHaveLength(2)
    // A worker that finishes what it was baking bakes about the playhead next.
    done(third)
    expect(third.bakes().at(-1)).toEqual({ key: 'P#first@90000', chunk: 90 })

    // Asked once while it looks, however often the playhead moves; then again where the playhead has gone.
    pool.postMessage({ type: 'want', key: 'P', t: 150_000 })
    pool.postMessage({ type: 'want', key: 'P', t: 160_000 })
    expect(second.plans()).toEqual(['P#first@90000', 'P#first@150000'])

    planned(first, 'P#whole')
    // A first look that comes after the whole plan is too late.
    planned(second, 'P#first@150000')
    expect(heard.filter((m) => m.type === 'planned')).toHaveLength(3)
    expect(heard.filter((m) => m.type === 'progress').at(-1)).toMatchObject({ whole: true, done: 0 })
    // The first worker, free of planning, bakes the whole plan at the playhead; the next free worker the second after.
    expect(first.bakes().at(-1)).toEqual({ key: 'P#whole', chunk: 160 })
    done(third)
    expect(third.bakes().at(-1)).toEqual({ key: 'P#whole', chunk: 161 })
  })

  test('a chunk that comes back unbaked is baked again, once', async () => {
    const { pool, workers: [first, , third], ask, planned } = setup()
    ask('Q')
    await settle()
    planned(first, 'Q#first@0')
    planned(first, 'Q#whole')
    pool.postMessage({ type: 'want', key: 'Q', t: 30_000 })
    // What it was baking from the first look comes back too late; it takes the whole plan's chunk at the playhead.
    const stale = third.bakes().at(-1)!
    third.send({ type: 'chunk', key: stale.key, side: 'right', chunk: stale.chunk, data: new Float32Array(0) })
    const task = third.bakes().at(-1)!
    expect(task.key).toBe('Q#whole')
    const tries = () => third.bakes().filter((b) => b.key === task.key && b.chunk === task.chunk)
    third.send({ type: 'chunk', key: task.key, side: 'right', chunk: task.chunk, data: null })
    expect(tries()).toHaveLength(2)
    third.send({ type: 'chunk', key: task.key, side: 'right', chunk: task.chunk, data: null })
    expect(tries()).toHaveLength(2)
  })
})
