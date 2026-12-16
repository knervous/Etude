import type { Score } from '../score/types'
import { BAKE_CHUNK, BAKE_STEP, type RigData } from './bake'
import type { FromWorker, ToWorker } from './bake.worker'
import { hashText, type Kept } from './bakeCache'
import { initKernel } from './kernel'
import type { PerformancePlan } from './motion'
import type { HandProfile } from './profile'
import type { Finger, Side } from './rig'
import type { HandSize } from './spec'

/**
 * The hands' workers (bake.worker.ts), for the page: the first plans each performance, then every worker bakes
 * one second of one hand at a time, nearest the playhead first. So the next seconds the page needs arrive about
 * as many times sooner as there are workers, and a whole piece bakes far ahead of playing. A long piece is planned
 * twice: first the seconds about the playhead (a first look within a fraction of a second), then the whole, which
 * replaces it and is baked again. Whole plans and their poses are kept between visits (bakeCache.ts), each hand
 * packed again as one once the piece is baked through.
 *
 * The first worker plans one plan at a time, and only the latest asked waits for it: settings changed again and
 * again (tempo steps, a loop speeding up) cost at most the one plan already under way. A playhead moved out of the
 * first look before the whole plan is in gets a first look of its own there, from another worker.
 */

export type ToPool =
  | { type: 'rigs'; size: string; rigs: Record<Side, RigData> }
  | { type: 'plan'; key: string; score: Score; part: number; tempo: number; hand: HandSize; pins: Map<string, Finger>; profile: HandProfile; from: number; single?: 'left' | 'right' }
  | { type: 'want'; key: string; t: number }

export type FromPool =
  | { type: 'planned'; key: string; plan: PerformancePlan; size: Record<Side, number> }
  | { type: 'chunk'; key: string; side: Side; chunk: number; data: Float32Array }
  /** How far the plan's bake has got: chunks baked of all it has, and whether the plan is the whole piece's. */
  | { type: 'progress'; key: string; whole: boolean; done: number; total: number }

type Listener = (e: { data: FromPool }) => void

const chunkOf = (t: number) => Math.floor(Math.floor(t / BAKE_STEP) / BAKE_CHUNK)

/** Notes from which a piece is planned about the playhead first (the whole takes about a second per thousand). */
const LONG = 600
/** The first look: score time (ms) planned before and after the playhead. */
const BEFORE = 2000
const AFTER = 12000
const lookAt = (t: number): [number, number] => [t - BEFORE, t + AFTER]
/** A first look's key names where it looks: `<page key>#first@<score ms>`. */
const firstKey = (key: string, t: number) => `${key}#first@${Math.round(t)}`
const firstAt = (key: string, asked: string) => key.startsWith(asked + '#first@') ? Number(key.slice(asked.length + 7)) : null
/** In development the code changes under a running server: keep baked hands for this page's life only. */
const LOADED = Date.now()

/**
 * Workers to bake with: all cores but two (the page, and the synth's audio thread), at most six (past the
 * physical cores a worker adds little), two on a device short of memory.
 */
function workerCount(): number {
  const cores = navigator.hardwareConcurrency || 4
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  const n = Math.max(1, Math.min(6, cores - 2))
  return memory !== undefined && memory <= 2 ? Math.min(n, 2) : n
}

interface Job {
  /** The workers' key for this plan: the page's, and whether it is the first look or the whole. */
  key: string
  sides: Side[]
  first: number
  last: number
  focus: number
  /** Chunks baked or being baked, as side + chunk. */
  taken: Set<string>
  /** Chunks arrived, as side + chunk. */
  arrived: Set<string>
  total: number
  /** Hands kept as one already (or joined since). */
  joined: Set<Side>
}

export class BakePool {
  private workers: Worker[]
  /** Each worker's chunk being baked, if any. */
  private busy: Array<string | null>
  /** Whether the first worker has a plan under way; it takes no chunks meanwhile, nor while plans wait for it. */
  private planning = false
  /** Plans waiting for the first worker: the latest asked's only. */
  private queue: ToWorker[] = []
  /** The latest asked plan, to look elsewhere in it while the whole is planned. */
  private request: Extract<ToWorker, { type: 'plan' }> | null = null
  /** Whether another worker is planning a first look about a moved playhead (it takes no chunks meanwhile). */
  private looking = false
  /** Chunks of the plan being baked that came back unbaked once. */
  private retried = new Set<string>()
  private listeners = new Set<Listener>()
  private asked = ''
  private hand = ''
  private from = 0
  private job: Job | null = null
  private version: Promise<string>
  /** The asked plan's key in the cache, once known. */
  private kept = ''

  constructor(make: () => Worker, count = workerCount()) {
    this.workers = Array.from({ length: count }, make)
    this.busy = this.workers.map(() => null)
    let known: (version: string) => void = () => {}
    this.version = new Promise((resolve) => (known = resolve))
    this.workers.forEach((w, i) => w.addEventListener('message', (e: MessageEvent<FromWorker>) => {
      if (e.data.type === 'version') known(import.meta.env.DEV ? `${e.data.version}@${LOADED}` : e.data.version)
      else this.onWorker(i, e.data)
    }))
  }

  addEventListener(_type: 'message', fn: Listener): void {
    this.listeners.add(fn)
  }

  removeEventListener(_type: 'message', fn: Listener): void {
    this.listeners.delete(fn)
  }

  postMessage(m: ToPool): void {
    if (m.type === 'rigs') {
      for (const w of this.workers) w.postMessage(m satisfies ToWorker)
    } else if (m.type === 'plan') {
      // The first worker plans; the others wait for its plan (what they are baking finishes and is dropped).
      this.asked = m.key
      this.hand = m.hand
      this.from = m.from
      this.job = null
      this.kept = ''
      this.queue = []
      this.request = null
      // From the cache if the piece was played before; else planned, without waiting long on a slow cache.
      let settled = false
      const go = (found: boolean) => {
        if (settled) return
        settled = true
        if (found || this.asked !== m.key) return
        const { from: _, ...plan } = m
        const whole = { ...plan, key: m.key + '#whole', keep: this.kept || undefined } satisfies ToWorker
        this.request = whole
        // The first look about wherever the playhead is by the time the first worker takes it up (`plan`).
        this.queue = m.score.notes.length > LONG ? [{ ...whole, key: '', keep: undefined }, whole] : [whole]
        this.plan()
      }
      void this.fromCache(m, () => !settled).then(go)
      setTimeout(() => go(false), 1500)
    } else if (m.type === 'want') {
      if (!this.job || m.key !== this.asked) return
      this.from = m.t
      this.job.focus = chunkOf(m.t)
      this.recentre()
      this.dispatch()
    }
  }

  /** The first worker's next plan, if it has none under way. */
  private plan(): void {
    if (this.planning || !this.queue.length) return
    const next = this.queue.shift()!
    this.planning = true
    this.workers[0].postMessage(next.type === 'plan' && !next.key ? { ...next, key: firstKey(this.asked, this.from), window: lookAt(this.from) } : next)
  }

  /**
   * A first look about the playhead, from another worker, when it has moved out of the one being baked and the whole
   * plan is still to come. One at a time: when it comes, the playhead is looked at again.
   */
  private recentre(): void {
    const at = this.job && firstAt(this.job.key, this.asked)
    if (at === null || at === undefined || this.looking || !this.request || this.workers.length < 2) return
    const [lo, hi] = lookAt(at)
    if (this.from >= lo && this.from < hi - 1000) return
    this.looking = true
    this.workers[1].postMessage({ ...this.request, key: firstKey(this.asked, this.from), window: lookAt(this.from), keep: undefined } satisfies ToWorker)
  }

  dispose(): void {
    for (const w of this.workers) w.terminate()
    this.listeners.clear()
  }

  private emit(data: FromPool): void {
    for (const fn of this.listeners) fn({ data })
  }

  /** Takes a piece played before from the cache: its whole plan, and as many chunks as were baked. */
  private async fromCache(m: Extract<ToPool, { type: 'plan' }>, live: () => boolean): Promise<boolean> {
    const kept = hashText(JSON.stringify([await this.version, m.score.parts, m.score.notes, m.part, m.tempo, m.hand, [...m.pins], m.profile, m.single ?? null]))
    if (this.asked !== m.key) return true
    this.kept = kept
    const hit = await this.load(kept)
    if (this.asked !== m.key || !live()) return true
    if (!hit) return false
    this.start(m.key + '#whole', hit.plan, hit.size, -1)
    const job = this.job!
    for (const side of hit.joined) job.joined.add(side)
    for (const c of hit.chunks) {
      job.taken.add(c.side + c.chunk)
      job.arrived.add(c.side + c.chunk)
      this.emit({ type: 'chunk', key: this.asked, side: c.side, chunk: c.chunk, data: c.data })
    }
    this.arrive(job)
    this.dispatch()
    return true
  }

  /** A piece kept before, read back by a worker (one that does not plan, where there are two or more). */
  private load(keep: string): Promise<Kept | null> {
    const w = this.workers[this.workers.length > 1 ? 1 : 0]
    return new Promise((resolve) => {
      const done = (e: MessageEvent<FromWorker>) => {
        if (e.data.type !== 'loaded' || e.data.keep !== keep) return
        w.removeEventListener('message', done)
        resolve(e.data.found)
      }
      w.addEventListener('message', done)
      w.postMessage({ type: 'load', keep } satisfies ToWorker)
    })
  }

  /**
   * Every worker takes the plan (the one that made it, by its key: a plan it made since may have replaced it there);
   * baking starts at the focus; the page gets the plan.
   */
  private start(key: string, plan: PerformancePlan, size: Record<Side, number>, planner: number): void {
    for (const [j, w] of this.workers.entries()) w.postMessage({ type: 'track', key, hand: this.hand, plan: j === planner ? undefined : plan } satisfies ToWorker)
    this.retried.clear()
    let end = 0
    for (const track of Object.values(plan.hands)) for (const c of track?.contacts ?? []) end = Math.max(end, c.off)
    const at = firstAt(key, this.asked)
    const span = at !== null ? lookAt(at) : [-1000, end + 1000]
    const sides = (['left', 'right'] as const).filter((s) => plan.hands[s] && size[s])
    const first = chunkOf(span[0])
    const last = chunkOf(span[1])
    this.job = {
      key, sides, first, last, focus: chunkOf(this.from), taken: new Set(), arrived: new Set(), total: sides.length * (last - first + 1), joined: new Set(),
    }
    this.emit({ type: 'planned', key: this.asked, plan, size })
    this.arrive(this.job)
  }

  /** After chunks arrive: the page told how far the bake has got; a whole piece baked through kept as one per hand. */
  private arrive(job: Job): void {
    const whole = job.key.endsWith('#whole')
    this.emit({ type: 'progress', key: this.asked, whole, done: job.arrived.size, total: job.total })
    const keep = this.kept
    if (!whole || !keep || job.arrived.size < job.total) return
    for (const side of job.sides) {
      if (job.joined.has(side)) continue
      job.joined.add(side)
      const i = this.busy.indexOf(null)
      this.workers[i < 0 ? 0 : i].postMessage({ type: 'join', keep, side, first: job.first, count: job.last - job.first + 1 } satisfies ToWorker)
    }
  }

  private onWorker(i: number, m: FromWorker): void {
    if (m.type === 'planned') {
      if (i === 0) this.planning = false
      else this.looking = false
      if (m.key === this.asked + '#whole') this.start(m.key, m.plan, m.size, i)
      else if (firstAt(m.key, this.asked) !== null && !this.job?.key.endsWith('#whole')) {
        // A first look, while the whole plan is still to come (once it is in, a first look comes too late).
        this.start(m.key, m.plan, m.size, i)
        this.recentre()
      }
      this.plan()
    } else if (m.type === 'chunk') {
      this.busy[i] = null
      const job = this.job
      if (!m.data && m.key === job?.key && !this.retried.has(m.side + m.chunk)) {
        // Not baked (the worker was not on this plan): baked again, once.
        this.retried.add(m.side + m.chunk)
        job.taken.delete(m.side + m.chunk)
      } else if (m.data && m.key === job?.key) {
        this.emit({ type: 'chunk', key: this.asked, side: m.side, chunk: m.chunk, data: m.data })
        job.arrived.add(m.side + m.chunk)
        this.arrive(job)
      }
    }
    this.dispatch()
  }

  /** The next chunk to bake: the first not taken at or after the focus (both hands), else from the start. */
  private next(): { side: Side; chunk: number } | null {
    const job = this.job
    if (!job) return null
    const at = (k: number) => {
      for (const side of job.sides) if (!job.taken.has(side + k)) return { side, chunk: k }
      return null
    }
    for (let k = Math.max(job.first, job.focus); k <= job.last; k++) {
      const task = at(k)
      if (task) return task
    }
    for (let k = job.first; k < job.focus && k <= job.last; k++) {
      const task = at(k)
      if (task) return task
    }
    return null
  }

  private dispatch(): void {
    const job = this.job
    if (!job) return
    for (const [i, w] of this.workers.entries()) {
      if (this.busy[i] || (i === 0 && (this.planning || this.queue.length > 0)) || (i === 1 && this.looking)) continue
      const task = this.next()
      if (!task) return
      job.taken.add(task.side + task.chunk)
      this.busy[i] = task.side + task.chunk
      const keep = job.key.endsWith('#whole') && this.kept ? this.kept : undefined
      w.postMessage({ type: 'bake', key: job.key, side: task.side, chunk: task.chunk, keep } satisfies ToWorker)
    }
  }
}

let pool: BakePool | null | undefined

/** The pool, shared by every view; null where workers are unavailable (the page then plans and solves itself). */
export function bakePool(): BakePool | null {
  if (pool === undefined) {
    // The page's own quick solves (before a chunk arrives) go through the WebAssembly kernel too.
    void initKernel()
    try {
      pool = new BakePool(() => new Worker(new URL('./bake.worker.ts', import.meta.url), { type: 'module' }))
    } catch {
      pool = null
    }
  }
  return pool
}
