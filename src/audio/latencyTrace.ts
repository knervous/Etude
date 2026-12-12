import probeUrl from './latencyProbe.worklet.ts?worker&url'
import type { NoteInput, Source } from '../input/input'
import { PROBE_NAME, type ProbeIn, type ProbeOut } from './latencyProtocol'
import { firstArrival } from './latencyStats'
import type { Synth } from './synth'
import type { KeyboardIn, KeyboardOut } from './testKeyboard.worker'

/**
 * Times each note the player plays from the moment the browser receives it to the moment its first sound reaches
 * the speakers, stage by stage, for the timing check. Times are performance.now() milliseconds. The page's stages
 * are stamped where they happen; the audio thread's come from the probe worklet (latencyProbe.worklet.ts), whose
 * millisecond wall clock makes the stages either side of it good to about a millisecond. The sample attack is
 * counted in frames, exactly. The last stage, to the speakers, is the browser's own estimate
 * (AudioContext.getOutputTimestamp), which the microphone check tests.
 */

export interface NoteTrace {
  id: number
  pitch: number
  velocity: number
  source: Source
  /** When the browser received the MIDI message (its timestamp), or the key or pointer event's time. */
  received: number
  /** When the page's input handler began. */
  handled: number
  /** When the note had been posted to the synth. */
  posted: number
  /** When the synth had rendered the quantum that starts the note (the probe runs straight after it). */
  rendered: number
  /** First audible sample after the start of that quantum, ms (null: not heard). */
  attack: number | null
  /** Notes already sounding may have hidden this one's start. */
  masked: boolean
  /** From the audio thread to the speakers, by the browser's estimate, ms. */
  output: number
  /** From `received` to the first sound at the speakers, ms (null: not heard). */
  total: number | null
  /** Played by the test keyboard; `received` is then when it sent the note. */
  synthetic: boolean
}

export interface MicCheck {
  /** Clicks played. */
  played: number
  /** Speaker to microphone and back into the page, ms, for each click heard. */
  roundTrips: number[]
  /** The browser's estimate of the output delay for the same clicks, ms. */
  outputs: number[]
  /** The microphone's delay as the browser reports it, ms, if it does. */
  micLatency: number | null
}

const KEEP = 60
const CLICKS = 8
const CLICK_GAP = 0.5
/**
 * The test keyboard's notes, a moment apart and each let go before the next. Ten pitches across the keyboard at eight
 * velocities, rising and falling in small steps so that no soft note follows a loud one's ringing: the first twenty
 * notes are all different (so samples decode on first use, as they would), the rest repeat. Each is up to
 * `TEST_SCATTER` ms off the beat, so that notes land at random points between the audio thread's blocks, as key
 * presses do, rather than all at the same point.
 */
export const TEST_NOTE_COUNT = 30
const TEST_GAP = 400
const TEST_LENGTH = 100
const TEST_SCATTER = 12
const TEST_PITCHES = [48, 55, 60, 64, 67, 72, 76, 79, 84, 52]
const TEST_VELOCITIES = [56, 72, 88, 104, 120, 104, 88, 72]

const modules = new WeakMap<BaseAudioContext, Promise<void>>()

export class LatencyTrace {
  readonly notes: NoteTrace[] = []
  /** The sound being traced, and whether its notes can be heard by the probe. */
  readonly sound: string
  readonly tapped: boolean
  private readonly ctx: AudioContext
  private readonly node: AudioWorkletNode
  private readonly pending = new Map<number, Omit<NoteTrace, 'rendered' | 'attack' | 'masked' | 'output' | 'total'>>()
  private readonly listeners = new Set<() => void>()
  private clickWaiter: ((m: Extract<ProbeOut, { type: 'click' }>) => void) | null = null
  private keyboard: Worker | null = null
  private readonly synthetic = new WeakSet<NoteInput>()
  /** Ends a test run or check in progress, when the trace stops. */
  private cancel: (() => void) | null = null
  private nextId = 1

  private constructor(synth: Synth, node: AudioWorkletNode) {
    this.ctx = synth.ctx
    this.node = node
    this.sound = synth.soundName
    node.port.onmessage = (e: MessageEvent<ProbeOut>) => this.receive(e.data)
    node.connect(this.ctx.destination)
    const tap = synth.echoTap()
    this.tapped = tap !== null
    tap?.node.connect(node, tap.output, 0)
  }

  static async start(synth: Synth): Promise<LatencyTrace> {
    const ctx = synth.ctx
    let module = modules.get(ctx)
    if (!module) {
      module = ctx.audioWorklet.addModule(probeUrl)
      modules.set(ctx, module)
      module.catch(() => modules.delete(ctx))
    }
    await module
    return new LatencyTrace(synth, new AudioWorkletNode(ctx, PROBE_NAME, { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1] }))
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** A note was just posted to the synth on the echo channel. Call in the same task, straight after. */
  note(e: NoteInput, posted: number): void {
    const id = this.nextId++
    this.pending.set(id, {
      id, pitch: e.pitch, velocity: e.velocity, source: e.source, received: e.time, handled: e.handled ?? posted, posted, synthetic: this.synthetic.has(e),
    })
    this.send({ type: 'note', id })
  }

  clear(): void {
    this.notes.length = 0
    this.changed()
  }

  /**
   * Plays the test keyboard (testKeyboard.worker.ts): notes sent from a thread of its own at steady times, which
   * `emit` plays as if they were the player's, through the input hub, so they take the path a MIDI note takes from
   * the moment the browser has it. Clears the notes first.
   */
  async testKeyboard(emit: (e: NoteInput) => void, onNote?: (played: number) => void): Promise<void> {
    this.clear()
    const start = performance.timeOrigin + performance.now() + 300
    const events = Array.from({ length: TEST_NOTE_COUNT }, (_, i) => {
      const at = start + i * TEST_GAP + Math.random() * TEST_SCATTER
      return [{ at, on: true, i }, { at: at + TEST_LENGTH, on: false, i }]
    }).flat()
    const keyboard = (this.keyboard ??= new Worker(new URL('./testKeyboard.worker.ts', import.meta.url), { type: 'module' }))
    try {
      await this.run<void>((resolve) => {
        keyboard.onmessage = (m: MessageEvent<KeyboardOut>) => {
          if (!this.cancel) return
          const handled = performance.now()
          const { on, i } = events[m.data.index]
          const e: NoteInput = {
            pitch: TEST_PITCHES[i % TEST_PITCHES.length], velocity: on ? TEST_VELOCITIES[i % TEST_VELOCITIES.length] : 0, on,
            time: m.data.sent - performance.timeOrigin, handled, source: 'midi',
          }
          if (on) this.synthetic.add(e)
          emit(e)
          if (on) onNote?.(i + 1)
          // The last note's trace arrives within the probe's wait for it to sound.
          else if (i === TEST_NOTE_COUNT - 1) window.setTimeout(resolve, 700)
        }
        keyboard.postMessage({ type: 'play', events: events.map((e, index) => ({ at: e.at, index })) } satisfies KeyboardIn)
      })
    } finally {
      keyboard.postMessage({ type: 'stop' } satisfies KeyboardIn)
      keyboard.onmessage = null
    }
  }

  /** Plays clicks through the speakers and listens with the microphone, to test the browser's output estimate. */
  async micCheck(): Promise<MicCheck> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
    const source = this.ctx.createMediaStreamSource(stream)
    try {
      source.connect(this.node, 0, 1)
      const settings = stream.getAudioTracks()[0]?.getSettings() as MediaTrackSettings & { latency?: number }
      const heard = await this.clicks(true)
      return { played: CLICKS, ...heard, micLatency: settings?.latency ? settings.latency * 1000 : null }
    } finally {
      source.disconnect()
      for (const track of stream.getTracks()) track.stop()
    }
  }

  /**
   * The microphone check with a known delay in place of the speakers and microphone, silently: a second probe plays
   * the clicks into a delay line feeding this one's microphone input. The round trips it finds should be the delay.
   */
  async selfTest(delayMs = 25): Promise<number[]> {
    const player = new AudioWorkletNode(this.ctx, PROBE_NAME, { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1] })
    const delay = this.ctx.createDelay(1)
    delay.delayTime.value = delayMs / 1000
    player.connect(delay).connect(this.node, 0, 1)
    try {
      return (await this.clicks(false, (frames) => player.port.postMessage({ type: 'clicks', frames, play: true } satisfies ProbeIn))).roundTrips
    } finally {
      player.port.postMessage({ type: 'stop' } satisfies ProbeIn)
      player.disconnect()
      delay.disconnect()
    }
  }

  stop(): void {
    this.cancel?.()
    this.keyboard?.terminate()
    this.send({ type: 'stop' })
    this.node.disconnect()
    this.node.port.onmessage = null
    this.listeners.clear()
  }

  /** Clicks a moment apart from this probe (played, or only recorded while `also` plays them), and where each was heard. */
  private clicks(play: boolean, also?: (frames: number[]) => void): Promise<Pick<MicCheck, 'roundTrips' | 'outputs'>> {
    const rate = this.ctx.sampleRate
    const first = Math.ceil((this.ctx.currentTime + 0.6) * rate)
    const frames = Array.from({ length: CLICKS }, (_, k) => first + Math.round(k * CLICK_GAP * rate))
    const heard: Pick<MicCheck, 'roundTrips' | 'outputs'> = { roundTrips: [], outputs: [] }
    return this.run((resolve) => {
      let count = 0
      const timeout = window.setTimeout(() => resolve(heard), (0.6 + CLICKS * CLICK_GAP + 2) * 1000)
      this.clickWaiter = (m) => {
        const at = firstArrival(m.samples, m.pre)
        if (at !== null) heard.roundTrips.push((at / rate) * 1000)
        if (m.wall) heard.outputs.push(this.speakerTime(m.frame) - this.perfOfWall(m.wall))
        if (++count < CLICKS) return
        window.clearTimeout(timeout)
        resolve(heard)
      }
      this.send({ type: 'clicks', frames, play })
      also?.(frames)
    })
  }

  /** Runs one test or check at a time, ended early (with an error) if the trace stops. */
  private run<T>(body: (resolve: (value: T) => void) => void): Promise<T> {
    if (this.cancel) return Promise.reject(new Error('A test is already running.'))
    return new Promise<T>((resolve, reject) => {
      const end = () => {
        this.cancel = null
        this.clickWaiter = null
      }
      this.cancel = () => {
        end()
        reject(new Error('The trace was closed.'))
      }
      body((value) => {
        end()
        resolve(value)
      })
    })
  }

  private changed(): void {
    for (const fn of this.listeners) fn()
  }

  private receive(m: ProbeOut): void {
    if (m.type === 'click') {
      this.clickWaiter?.(m)
      return
    }
    const note = this.pending.get(m.id)
    if (!note) return
    this.pending.delete(m.id)
    const rendered = this.perfOfWall(m.wall)
    const attack = m.onset === null ? null : ((m.onset - m.start) / this.ctx.sampleRate) * 1000
    const speaker = this.speakerTime(m.start)
    this.notes.unshift({
      ...note,
      rendered,
      attack,
      masked: m.masked,
      output: speaker - rendered,
      total: attack === null ? null : speaker + attack - note.received,
    })
    this.notes.length = Math.min(this.notes.length, KEEP)
    this.changed()
  }

  /** performance.now() time of a Date.now() stamp from the audio thread, from the time elapsed since. */
  private perfOfWall(wall: number): number {
    return performance.now() - (Date.now() - wall)
  }

  /** When an AudioContext frame reaches the speakers, by the browser's own estimate, in performance.now() time. */
  private speakerTime(frame: number): number {
    const at = frame / this.ctx.sampleRate
    const ts = this.ctx.getOutputTimestamp?.()
    if (ts?.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) return ts.performanceTime + (at - ts.contextTime) * 1000
    return performance.now() + (at - this.ctx.currentTime + (this.ctx.outputLatency || 0) + this.ctx.baseLatency) * 1000
  }

  private send(m: ProbeIn): void {
    this.node.port.postMessage(m)
  }
}
