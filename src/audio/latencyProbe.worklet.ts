/**
 * The audio-thread half of the latency trace (latencyTrace.ts). Runs beside the synth in the same AudioContext and
 * is told of each traced note in the same task that posts the note to the synth, so its message reaches the audio
 * thread with the synth's. Its first input carries the echo channel alone (SpessaSynth renders each MIDI channel to
 * an output of its own as well as to the mix), and the graph runs the synth before it in every render quantum, so
 * input frames are the synth's own frames. For each note it reports the quantum that started it, with a wall-clock
 * stamp taken once the synth has rendered that quantum (the audio thread has no performance.now()), and the frame of
 * its first audible sample.
 *
 * For the microphone check it plays short clicks at given frames on its output and records its second input (the
 * microphone) around each, sending the recordings back for the page to find where each click was heard.
 */

import { PROBE_NAME, type ProbeIn, type ProbeOut } from './latencyProtocol'

declare const currentFrame: number
declare const sampleRate: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void

/** Where a note counts as audible: −60 dBFS, as in the offline onset measurements. */
const AUDIBLE = 0.001
/** Over notes still sounding, a new one counts once the signal rises this far above their level. */
const RISE = 2.5
/** A note not heard within this long (s) is reported as silent. */
const NOTE_WAIT = 0.5
const CLICK_SECONDS = 0.003
const CLICK_LEVEL = 0.5
/** Microphone kept before each click (for its noise floor) and after it (s). */
const PRE_SECONDS = 0.05
const LISTEN_SECONDS = 0.6

interface Note {
  id: number
  start: number
  wall: number
  floor: number
  until: number
}

interface Click {
  index: number
  frame: number
  wall: number
  play: boolean
  samples: Float32Array
}

class LatencyProbe extends AudioWorkletProcessor {
  private notes: Note[] = []
  private clicks: Click[] = []
  /** Peak level of the echo channel, falling with a 100 ms time constant. */
  private level = 0
  private readonly release = Math.exp(-1 / (0.1 * sampleRate))
  private readonly burst: Float32Array
  private readonly pre = Math.round(PRE_SECONDS * sampleRate)
  private stopped = false

  constructor() {
    super()
    // A burst of noise that starts at full level and dies away: broadband, so any speaker plays it, with a sharp front
    // edge for the microphone check to find. Random signs keep it white; sizes of a half and up keep its first
    // samples from falling near zero.
    const length = Math.round(CLICK_SECONDS * sampleRate)
    const decay = 0.0008 * sampleRate
    this.burst = new Float32Array(length)
    let seed = 12345
    for (let i = 0; i < length; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0
      // The high bits: a power-of-two LCG's low bits repeat with short periods.
      const size = 0.5 + 0.5 * (((seed >>> 15) & 0xffff) / 0xffff)
      this.burst[i] = CLICK_LEVEL * (seed >>> 31 ? size : -size) * Math.exp(-i / decay)
    }
    this.port.onmessage = (e: MessageEvent<ProbeIn>) => this.receive(e.data)
  }

  private receive(m: ProbeIn): void {
    if (m.type === 'note') this.notes.push({ id: m.id, start: -1, wall: 0, floor: 0, until: 0 })
    else if (m.type === 'clicks') {
      const length = this.pre + Math.round(LISTEN_SECONDS * sampleRate)
      m.frames.forEach((frame, index) => this.clicks.push({ index, frame, wall: 0, play: m.play, samples: new Float32Array(length) }))
    } else this.stopped = true
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.stopped) return false
    const frame = currentFrame
    const synth = inputs[0] ?? []
    const mic = inputs[1]?.[0]
    const out = outputs[0]?.[0]
    out?.fill(0)
    const n = out?.length ?? synth[0]?.length ?? 128

    // Notes told of since the last quantum start in this one, as the synth's do. Any earlier note still not heard
    // can no longer be told apart from them, and is reported as hidden.
    if (this.notes.some((note) => note.start < 0)) {
      for (let k = this.notes.length - 1; k >= 0; k--) {
        const note = this.notes[k]
        if (note.start < 0) continue
        this.post({ type: 'note', id: note.id, start: note.start, wall: note.wall, onset: null, masked: true })
        this.notes.splice(k, 1)
      }
    }
    for (const note of this.notes) {
      if (note.start >= 0) continue
      note.start = frame
      note.wall = Date.now()
      note.floor = this.level
      note.until = frame + Math.round(NOTE_WAIT * sampleRate)
    }

    for (let i = 0; i < n; i++) {
      let v = 0
      for (const channel of synth) v = Math.max(v, Math.abs(channel[i]))
      for (let k = this.notes.length - 1; k >= 0; k--) {
        const note = this.notes[k]
        if (v < Math.max(AUDIBLE, note.floor * RISE)) continue
        this.post({ type: 'note', id: note.id, start: note.start, wall: note.wall, onset: frame + i, masked: false })
        this.notes.splice(k, 1)
      }
      this.level = Math.max(v, this.level * this.release)
    }
    for (let k = this.notes.length - 1; k >= 0; k--) {
      const note = this.notes[k]
      if (frame + n < note.until) continue
      this.post({ type: 'note', id: note.id, start: note.start, wall: note.wall, onset: null, masked: note.floor * RISE > AUDIBLE })
      this.notes.splice(k, 1)
    }

    for (let k = this.clicks.length - 1; k >= 0; k--) {
      const click = this.clicks[k]
      if (click.frame >= frame && click.frame < frame + n) click.wall = Date.now()
      const begin = click.frame - this.pre
      for (let i = 0; i < n; i++) {
        const at = frame + i - click.frame
        if (out && click.play && at >= 0 && at < this.burst.length) out[i] += this.burst[at]
        const j = frame + i - begin
        if (j >= 0 && j < click.samples.length) click.samples[j] = mic?.[i] ?? 0
      }
      if (frame + n - begin >= click.samples.length) {
        this.post({ type: 'click', index: click.index, frame: click.frame, wall: click.wall, pre: this.pre, samples: click.samples }, [click.samples.buffer])
        this.clicks.splice(k, 1)
      }
    }
    return true
  }

  private post(m: ProbeOut, transfer: Transferable[] = []): void {
    this.port.postMessage(m, transfer)
  }
}

registerProcessor(PROBE_NAME, LatencyProbe)
