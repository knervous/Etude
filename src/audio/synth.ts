import { WorkletSynthesizer } from 'spessasynth_lib'
import processorUrl from 'spessasynth_lib/dist/spessasynth_processor.min.js?url'

const SOUNDFONT_URL = '/soundfonts/GeneralUserGS.sf3'
/** Channel for the player's own notes when they are echoed through the app. */
export const ECHO_CHANNEL = 15

/** SoundFont synth (SpessaSynth in an AudioWorklet). Created lazily on the first user gesture. */
export class Synth {
  readonly ctx: AudioContext
  private synth: WorkletSynthesizer | null = null
  private loading: Promise<void> | null = null
  private programs = new Map<number, number>()
  error: string | null = null

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' })
  }

  get ready(): boolean {
    return this.synth !== null
  }

  /** Must run from a user gesture the first time, so the browser lets audio start. */
  async ensure(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume()
    this.loading ??= (async () => {
      try {
        await this.ctx.audioWorklet.addModule(processorUrl)
        const synth = new WorkletSynthesizer(this.ctx)
        synth.connect(this.ctx.destination)
        const bank = await fetch(SOUNDFONT_URL).then((r) => {
          if (!r.ok) throw new Error(`soundfont ${r.status}: run npm run library:fetch`)
          return r.arrayBuffer()
        })
        await synth.soundBankManager.addSoundBank(bank, 'main')
        await synth.isReady
        this.synth = synth
        for (const [ch, program] of this.programs) synth.programChange(ch, program)
      } catch (e) {
        this.error = (e as Error).message
        this.loading = null
        throw e
      }
    })()
    return this.loading
  }

  program(channel: number, program: number): void {
    this.programs.set(channel, program)
    this.synth?.programChange(channel, program)
  }

  noteOn(channel: number, pitch: number, velocity: number, durMs?: number): void {
    const s = this.synth
    if (!s) return
    s.noteOn(channel, pitch, velocity)
    if (durMs !== undefined) s.noteOff(channel, pitch, { time: this.ctx.currentTime + Math.max(durMs, 30) / 1000 })
  }

  /** A metronome click at an AudioContext time (GM drum channel: high / low wood block). */
  click(accent: boolean, at: number): void {
    const s = this.synth
    if (!s) return
    const note = accent ? 76 : 77
    s.noteOn(9, note, accent ? 120 : 90, { time: Math.max(at, this.ctx.currentTime) })
    s.noteOff(9, note, { time: Math.max(at, this.ctx.currentTime) + 0.08 })
  }

  noteOff(channel: number, pitch: number): void {
    this.synth?.noteOff(channel, pitch)
  }

  /** Sustain pedal (CC64). */
  pedal(channel: number, down: boolean): void {
    this.synth?.controllerChange(channel, 64 as never, down ? 127 : 0)
  }

  /** performance.now() time at which a sound scheduled for AudioContext time `at` reaches the speakers. */
  perfTimeOf(at: number): number {
    const ts = this.ctx.getOutputTimestamp?.()
    if (ts?.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
      return ts.performanceTime + (at - ts.contextTime) * 1000
    }
    return performance.now() + (at - this.ctx.currentTime) * 1000 + (this.ctx.outputLatency || this.ctx.baseLatency || 0) * 1000
  }

  silence(): void {
    this.synth?.stopAll(true)
  }
}

/** One MIDI channel per part, skipping the GM drum channel and the echo channel. */
export function channelForPart(part: number): number {
  const channels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14]
  return channels[part % channels.length]
}
