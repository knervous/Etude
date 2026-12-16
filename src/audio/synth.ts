import { WorkletSynthesizer } from 'spessasynth_lib'
import processorUrl from 'spessasynth_lib/dist/spessasynth_processor.min.js?url'
import { fetchMedia } from '../media'
import { studioAudioContext, unlockStudioAudio } from './context'
import type { CmajorPiano } from './cmajorPiano'
import type { Coopiano } from './coopiano'
import { FxChain } from './fxChain'
import { Studio } from './studio'

/** Channel for the player's own notes when they are echoed through the app. */
export const ECHO_CHANNEL = 15
/** SpessaSynth's worklet renders the mix to output 0 and each MIDI channel to an output of its own from this one. */
const CHANNEL_OUTPUTS = 2

/** The concert grand: Salamander Grand Piano, reduced by tools/build-grand-sf3.mjs. Its presets are the GM pianos 0 and 1. */
const GRAND_BANK = 'soundfonts/SalamanderGrand.sf3'
/** Download size of the concert grand, for the settings. */
export const GRAND_SIZE = '~18 MB'

/** SoundFont synth (SpessaSynth in an AudioWorklet). Created lazily on the first user gesture. */
export class Synth {
  readonly ctx = studioAudioContext()
  /** Everything the synths play meets here, or the studio's strips, then goes through the master effects. */
  private readonly bus = this.ctx.createGain()
  /** The master fader, after the master effects. */
  private readonly master = this.ctx.createGain()
  private synth: WorkletSynthesizer | null = null
  private localSynth: WorkletSynthesizer | CmajorPiano | Coopiano | null = null
  private cmajorPiano: CmajorPiano | null = null
  private coopiano: Coopiano | null = null
  /** The master effects, between the bus and the speakers (local development only for now). */
  readonly fx: FxChain
  /** Strips, sends and buses before the master, usually set up from a DAWproject (local development only for now). */
  readonly studio: Studio

  constructor() {
    this.master.connect(this.ctx.destination)
    this.fx = new FxChain(this.ctx, this.bus, this.master)
    // A strip per part, like the rest of the studio, is in local development only for now.
    this.studio = new Studio(this.ctx, this.bus, this.fx, this.master, ECHO_CHANNEL, import.meta.env.DEV)
    this.studio.onRoute = () => {
      this.wire()
      this.restoreChannels()
    }
  }
  private loading: Promise<void> | null = null
  private programs = new Map<number, number>()
  /** Sustain by channel, sent again when a bank change resets the channels. */
  private pedals = new Map<number, boolean>()
  private grandLoaded = false
  private grandOn = false

  get ready(): boolean {
    return this.synth !== null && this.ctx.state === 'running'
  }

  /** The concert grand has been downloaded on this page. */
  get hasGrand(): boolean {
    return this.grandLoaded
  }

  /** Must run from a user gesture the first time, so the browser lets audio start. */
  async ensure(): Promise<void> {
    await unlockStudioAudio()
    this.loading ??= (async () => {
      let synth: WorkletSynthesizer | undefined
      try {
        const [bank] = await Promise.all([
          fetchMedia('soundfonts/GeneralUserGS.sf3').then((r) => r.arrayBuffer()),
          this.ctx.audioWorklet.addModule(processorUrl),
        ])
        synth = new WorkletSynthesizer(this.ctx)
        await synth.soundBankManager.addSoundBank(bank, 'main')
        await synth.isReady
        this.synth = synth
        this.wire()
        this.restoreChannels()
        if (import.meta.env.DEV) {
          void this.fx.restore()
          void this.studio.restore()
        }
      } catch (e) {
        synth?.destroy()
        this.loading = null
        throw e
      }
    })()
    return this.loading
  }

  /** Use the chosen SoundFont for notes and retain the built-in bank for clicks. */
  async importSoundFont(file: File): Promise<string> {
    const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
    const ascii = (start: number) => String.fromCharCode(...header.subarray(start, start + 4))
    if (!/\.sf[23]$/i.test(file.name) || ascii(0) !== 'RIFF' || ascii(8) !== 'sfbk') {
      throw new Error('Choose a SoundFont file ending in .sf2 or .sf3.')
    }

    const buffer = await file.arrayBuffer()
    const next = new WorkletSynthesizer(this.ctx)
    try {
      await next.soundBankManager.addSoundBank(buffer, 'local')
      await next.isReady
      const melodic = next.presetList.filter((patch) => !patch.isDrum)
      const preset = melodic.find((patch) => patch.program === 0 && patch.bankMSB === 0 && patch.bankLSB === 0) ?? melodic[0]
      if (!preset) throw new Error('This SoundFont has no melodic presets.')
      for (let channel = 0; channel < 16; channel++) {
        if (channel === 9) continue
        next.controllerChange(channel, 0, preset.bankMSB)
        next.controllerChange(channel, 32, preset.bankLSB)
        next.programChange(channel, preset.program)
      }
      this.useBuiltInSound()
      this.localSynth = next
      this.wire()
      return preset.name || file.name
    } catch (error) {
      next.destroy()
      throw error
    }
  }

  useBuiltInSound(): void {
    this.silence()
    if (this.localSynth instanceof WorkletSynthesizer) this.localSynth.destroy()
    else this.localSynth?.disconnect()
    this.localSynth = null
    if (this.grandOn) this.playGrand(false)
  }

  /**
   * Plays the pianos (programs 0 and 1) with the concert grand on the built-in synth, so the other parts and the
   * clicks keep GeneralUser and the pedal and programs work as before. Downloaded once per page.
   */
  async useGrandPiano(onProgress?: (share: number) => void): Promise<void> {
    await this.ensure()
    const synth = this.synth
    if (!synth) throw new Error('The studio audio is not ready.')
    const first = !this.grandLoaded
    if (first) {
      const bank = await readAll(await fetchMedia(GRAND_BANK), onProgress)
      await synth.soundBankManager.addSoundBank(bank, 'grand')
      this.grandLoaded = true
    }
    this.useBuiltInSound()
    this.playGrand(true)
    if (first) await this.warmGrand(synth)
  }

  /**
   * Decoding a compressed sample the first time it plays stalls the audio for tens of milliseconds, so the grand's
   * middle layers (velocities 40 to 116, which include the 62 and 80 of playback) are decoded now on a silenced
   * channel, while nothing plays. The softest and loudest layers still decode on first use. Channel 14 only
   * carries the fourteenth part of a score.
   */
  private async warmGrand(synth: WorkletSynthesizer): Promise<void> {
    const channel = 14
    synth.controllerChange(channel, 7, 0)
    synth.programChange(channel, 0)
    for (const velocity of [50, 68, 86, 106]) {
      for (let key = 21; key <= 108; key++) synth.noteOn(channel, key, velocity)
      synth.controllerChange(channel, 120, 0)
    }
    synth.controllerChange(channel, 7, 100)
    synth.programChange(channel, this.programs.get(channel) ?? 0)
    // The core answers once it has worked through the notes above.
    await synth.getSnapshot()
  }

  /** Puts the concert grand's presets over GeneralUser's, or back under them. Both reset the channels. */
  private playGrand(on: boolean): void {
    const synth = this.synth
    if (!synth || !this.grandLoaded) return
    synth.soundBankManager.priorityOrder = on ? ['grand', 'main'] : ['main', 'grand']
    this.grandOn = on
    this.restoreChannels()
  }

  /**
   * Connects what plays to the bus; with a studio set up, each MIDI channel's own output to its strip instead.
   * Those outputs are dry: the studio's buses stand in for the SoundFont's reverb and chorus.
   */
  private wire(): void {
    const studio = this.studio.active
    for (const s of [this.synth, this.localSynth]) {
      if (!s) continue
      if (s instanceof WorkletSynthesizer) {
        const node = workletOf(s)
        node.disconnect()
        if (!studio) node.connect(this.bus, 0)
        else for (let channel = 0; channel < 16; channel++) node.connect(this.studio.route(channel), CHANNEL_OUTPUTS + channel)
      } else {
        // The Cmajor piano and coopiano play only the player's part.
        s.disconnect()
        s.connect(this.studio.route(ECHO_CHANNEL))
      }
    }
  }

  private restoreChannels(): void {
    const synth = this.synth
    if (!synth) return
    for (const [ch, program] of this.programs) synth.programChange(ch, this.studio.programFor(ch) ?? program)
    for (const [ch, down] of this.pedals) if (down) synth.controllerChange(ch, 64, 127)
  }

  async useCmajorPiano(): Promise<void> {
    if (!import.meta.env.DEV) throw new Error('The Cmajor piano is only available in local development.')
    if (!this.cmajorPiano) {
      const { CmajorPiano } = await import('./cmajorPiano')
      this.cmajorPiano = await CmajorPiano.create(this.ctx)
    }
    this.useBuiltInSound()
    this.localSynth = this.cmajorPiano
    this.wire()
  }

  /** coopiano, a physically modeled piano, as a WebCLAP plugin. Local development only for now. */
  async useCoopiano(): Promise<void> {
    if (!import.meta.env.DEV) throw new Error('coopiano is only available in local development.')
    if (!this.coopiano) {
      const { Coopiano } = await import('./coopiano')
      this.coopiano = await Coopiano.create(this.ctx)
    }
    this.useBuiltInSound()
    this.localSynth = this.coopiano
    this.wire()
  }

  /** coopiano's own panel in a picture-in-picture window. Call from a click. */
  async openPianoPanel(): Promise<void> {
    if (!this.coopiano || this.localSynth !== this.coopiano) throw new Error('Choose coopiano first.')
    return this.coopiano.openPanel()
  }

  program(channel: number, program: number): void {
    this.programs.set(channel, program)
    this.synth?.programChange(channel, this.studio.programFor(channel) ?? program)
  }

  noteOn(channel: number, pitch: number, velocity: number, durMs?: number): void {
    const s = this.localSynth ?? this.synth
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
    const synth = this.localSynth ?? this.synth
    synth?.noteOff(channel, pitch)
  }

  /** Sustain pedal (CC64). */
  pedal(channel: number, down: boolean): void {
    this.pedals.set(channel, down)
    const synth = this.localSynth ?? this.synth
    synth?.controllerChange(channel, 64, down ? 127 : 0)
  }

  /** What plays the player's notes, for the latency trace. */
  get soundName(): string {
    if (this.localSynth instanceof WorkletSynthesizer) return 'your SoundFont'
    if (this.localSynth && this.localSynth === this.coopiano) return 'coopiano'
    if (this.localSynth) return 'the Cmajor piano'
    return this.grandOn ? 'the concert grand' : 'the GeneralUser piano'
  }

  /**
   * The node and output that carry the echo channel alone, for the latency trace (none for the Cmajor piano).
   * coopiano's output is all it plays, which during a trace is the echo channel alone.
   */
  echoTap(): { node: AudioNode; output: number } | null {
    if (this.coopiano && this.localSynth === this.coopiano) return { node: this.coopiano.node, output: 0 }
    const s = this.localSynth ?? this.synth
    if (!(s instanceof WorkletSynthesizer)) return null
    return { node: workletOf(s), output: CHANNEL_OUTPUTS + ECHO_CHANNEL }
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
    this.localSynth?.stopAll(true)
  }
}

/** SpessaSynth's AudioWorkletNode, for its outputs one by one. */
function workletOf(synth: WorkletSynthesizer): AudioWorkletNode {
  return (synth as unknown as { worklet: AudioWorkletNode }).worklet
}

/** The whole body of a download, reporting the share received when the size is known. */
async function readAll(response: Response, onProgress?: (share: number) => void): Promise<ArrayBuffer> {
  const total = Number(response.headers.get('Content-Length'))
  if (!onProgress || !response.body || !total) return response.arrayBuffer()
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    received += value.length
    onProgress(Math.min(received / total, 1))
  }
  return new Blob(chunks).arrayBuffer()
}

/** One MIDI channel per part, skipping the GM drum channel and the echo channel. */
export function channelForPart(part: number): number {
  const channels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14]
  return channels[part % channels.length]
}
