import type { ClapParam } from './clapProtocol'
import type { DawEqBand, EqBandType } from './dawproject'
import type { EffectType } from './effectsCatalog'

/** What an effect slot holds: a WebCLAP plugin, or one of the effects built from the browser's own audio nodes. */
export interface Device {
  readonly input: AudioNode
  readonly output: AudioNode
  params: ClapParam[]
  /** Samples of delay it adds. */
  latency: number
  readonly hasGui: boolean
  onChange: (() => void) | null
  param(name: string, value: number): void
  setParam(id: number, value: number): void
  saveState(): Promise<ArrayBuffer | null>
  loadState(bytes: ArrayBuffer): Promise<void>
  openWindow(): Promise<void>
  destroy(): void
}

const WEB = 'web'

/** The effects made from Web Audio nodes: no download, and they take a DAWproject's generic devices with their settings. */
export const WEB_EFFECTS: EffectType[] = [
  { key: 'web.eq', name: 'EQ', group: 'EQ and tone', maker: 'Web Audio', bundle: WEB, pluginId: 'eq',
    description: 'A parametric EQ made from the browser’s own filters. A DAWproject’s EQ comes in with its bands.' },
  { key: 'web.compressor', name: 'Compressor', group: 'Dynamics', maker: 'Web Audio', bundle: WEB, pluginId: 'compressor',
    description: 'The browser’s own compressor. It looks 6 ms ahead, so it delays the sound by that much.' },
  { key: 'web.limiter', name: 'Limiter', group: 'Dynamics', maker: 'Web Audio', bundle: WEB, pluginId: 'limiter',
    description: 'The browser’s compressor set hard, as a limiter. It looks 6 ms ahead, so it delays the sound by that much.' },
  { key: 'web.reverb', name: 'Room', group: 'Reverb', maker: 'Web Audio', bundle: WEB, pluginId: 'reverb',
    description: 'A room made by the browser’s convolver from a decaying noise burst. On a bus, turn Dry all the way down.' },
]

export function isWebEffect(type: EffectType): boolean {
  return type.bundle === WEB
}

export function createWebDevice(ctx: AudioContext, type: EffectType): Device {
  if (type.pluginId === 'eq') return new WebEq(ctx)
  if (type.pluginId === 'reverb') return new WebReverb(ctx)
  return new WebDynamics(ctx, type.pluginId === 'limiter')
}

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).buffer
const decode = <T,>(bytes: ArrayBuffer): T => JSON.parse(new TextDecoder().decode(bytes)) as T

/** The settings a web device keeps, as bytes for a saved chain or a DAWproject import. */
export function webDeviceState(settings: EqSettings | DynamicsSettings | ReverbSettings): ArrayBuffer {
  return encode(settings)
}

const dbText = (db: number) => `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`
const toGain = (db: number) => 10 ** (db / 20)

abstract class WebDevice implements Device {
  readonly input: GainNode
  readonly output: GainNode
  params: ClapParam[] = []
  latency = 0
  readonly hasGui = false
  onChange: (() => void) | null = null
  protected readonly ctx: AudioContext

  constructor(ctx: AudioContext) {
    this.ctx = ctx
    this.input = ctx.createGain()
    this.output = ctx.createGain()
  }

  param(name: string, value: number): void {
    const param = this.params.find((p) => p.name === name)
    if (param) this.setParam(param.id, value)
  }

  setParam(id: number, value: number): void {
    const param = this.params.find((p) => p.id === id)
    if (!param) return
    param.value = Math.max(param.min, Math.min(param.max, value))
    this.apply(param)
    this.describe()
    this.onChange?.()
  }

  async openWindow(): Promise<void> {
    throw new Error('This effect has no panel of its own. Use its controls.')
  }

  destroy(): void {
    this.input.disconnect()
    this.output.disconnect()
  }

  /** Sets the nodes from a parameter's new value. */
  protected abstract apply(param: ClapParam): void
  /** Writes each parameter's text from its value. */
  protected abstract describe(): void
  abstract saveState(): Promise<ArrayBuffer | null>
  abstract loadState(bytes: ArrayBuffer): Promise<void>
}

export interface EqSettings {
  bands: DawEqBand[]
  inputGain?: number
  outputGain?: number
}

const BAND_NAMES: Record<EqBandType, string> = {
  highPass: 'Low cut', lowPass: 'High cut', bandPass: 'Band pass', highShelf: 'High shelf', lowShelf: 'Low shelf', bell: 'Bell', notch: 'Notch',
}
const FILTER_TYPES: Record<EqBandType, BiquadFilterType> = {
  highPass: 'highpass', lowPass: 'lowpass', bandPass: 'bandpass', highShelf: 'highshelf', lowShelf: 'lowshelf', bell: 'peaking', notch: 'notch',
}
const MIN_HZ = 20
const MAX_HZ = 20000
const MIN_Q = 0.1
const MAX_Q = 18
/** Frequency and Q move along a log scale: the sliders hold 0 to 1. */
const hzOf = (share: number) => MIN_HZ * (MAX_HZ / MIN_HZ) ** share
const shareOfHz = (hz: number) => Math.log(Math.max(MIN_HZ, Math.min(MAX_HZ, hz)) / MIN_HZ) / Math.log(MAX_HZ / MIN_HZ)
const qOf = (share: number) => MIN_Q * (MAX_Q / MIN_Q) ** share
const shareOfQ = (q: number) => Math.log(Math.max(MIN_Q, Math.min(MAX_Q, q)) / MIN_Q) / Math.log(MAX_Q / MIN_Q)
const hzText = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${Math.round(hz)} Hz`)

/** A flat starting EQ for a plug-in EQ whose settings can't be read: a shelf each end and a bell between. */
const FLAT: DawEqBand[] = [
  { type: 'lowShelf', freq: 120, gain: 0, q: Math.SQRT1_2, order: 2, on: true },
  { type: 'bell', freq: 1000, gain: 0, q: 1, order: 2, on: true },
  { type: 'highShelf', freq: 8000, gain: 0, q: Math.SQRT1_2, order: 2, on: true },
]

/**
 * A parametric EQ of BiquadFilterNodes. A steeper cut is the 12 dB-per-octave filter in series, one per two orders,
 * which bends a little softer at the corner than a true Butterworth.
 */
class WebEq extends WebDevice {
  private settings: EqSettings = { bands: FLAT }
  private filters: BiquadFilterNode[][] = []

  constructor(ctx: AudioContext) {
    super(ctx)
    this.build()
  }

  private build(): void {
    this.input.disconnect()
    for (const stages of this.filters) for (const f of stages) f.disconnect()
    this.filters = this.settings.bands.map((band) => {
      const stages = band.type === 'highPass' || band.type === 'lowPass' ? Math.max(1, Math.round(band.order / 2)) : 1
      return Array.from({ length: Math.min(stages, 4) }, () => {
        const f = this.ctx.createBiquadFilter()
        f.type = FILTER_TYPES[band.type]
        return f
      })
    })
    let previous: AudioNode = this.input
    this.settings.bands.forEach((band, i) => {
      if (!band.on) return
      for (const f of this.filters[i]) {
        previous.connect(f)
        previous = f
      }
    })
    previous.connect(this.output)
    this.input.gain.value = toGain(this.settings.inputGain ?? 0)
    this.params = []
    this.settings.bands.forEach((band, i) => {
      const label = `${BAND_NAMES[band.type]} ${i + 1}`
      const base = (i + 1) * 10
      this.params.push({ id: base, name: `${label} frequency`, min: 0, max: 1, defaultValue: shareOfHz(band.freq), value: shareOfHz(band.freq), text: '' })
      if (band.type === 'bell' || band.type === 'lowShelf' || band.type === 'highShelf') {
        this.params.push({ id: base + 1, name: `${label} gain`, min: -24, max: 24, defaultValue: 0, value: band.gain, text: '' })
      }
      if (band.type !== 'lowShelf' && band.type !== 'highShelf') {
        this.params.push({ id: base + 2, name: `${label} Q`, min: 0, max: 1, defaultValue: shareOfQ(band.q), value: shareOfQ(band.q), text: '' })
      }
    })
    this.params.push({ id: 1, name: 'Output', min: -24, max: 24, defaultValue: 0, value: this.settings.outputGain ?? 0, text: '' })
    for (const p of this.params) this.apply(p)
    this.describe()
  }

  protected apply(param: ClapParam): void {
    if (param.id === 1) {
      this.settings.outputGain = param.value
      this.output.gain.value = toGain(param.value)
      return
    }
    const index = Math.floor(param.id / 10) - 1
    const band = this.settings.bands[index]
    const field = param.id % 10
    if (!band) return
    if (field === 0) band.freq = hzOf(param.value)
    else if (field === 1) band.gain = param.value
    else band.q = qOf(param.value)
    for (const f of this.filters[index] ?? []) {
      f.frequency.value = Math.min(band.freq, this.ctx.sampleRate / 2 - 1)
      f.gain.value = band.gain
      f.Q.value = band.type === 'highPass' || band.type === 'lowPass' ? Math.max(band.q, 0.0001) : band.q
    }
  }

  protected describe(): void {
    for (const p of this.params) {
      const field = p.id % 10
      p.text = p.id === 1 || field === 1 ? dbText(p.value) : field === 0 ? hzText(hzOf(p.value)) : `Q ${qOf(p.value).toFixed(2)}`
    }
  }

  async saveState(): Promise<ArrayBuffer> {
    return encode(this.settings)
  }

  async loadState(bytes: ArrayBuffer): Promise<void> {
    const settings = decode<EqSettings>(bytes)
    this.settings = { ...settings, bands: (settings.bands?.length ? settings.bands : FLAT).map((b) => ({ ...b })) }
    this.build()
  }
}

export interface DynamicsSettings {
  threshold?: number
  ratio?: number
  /** Seconds. */
  attack?: number
  release?: number
  inputGain?: number
  outputGain?: number
  /** 1 to keep the browser's automatic makeup gain, 0 to take it back out. */
  autoMakeup?: number
}

/**
 * A compressor or limiter from a DynamicsCompressorNode. The node raises its output by its own makeup gain; with
 * autoMakeup off that is taken back out, so the output gain reads as set. Chrome's node looks 6 ms ahead.
 */
class WebDynamics extends WebDevice {
  private readonly compressor: DynamicsCompressorNode
  private readonly makeup: GainNode
  private readonly limiter: boolean
  private settings: Required<DynamicsSettings>

  constructor(ctx: AudioContext, limiter: boolean) {
    super(ctx)
    this.limiter = limiter
    this.compressor = ctx.createDynamicsCompressor()
    this.makeup = ctx.createGain()
    this.input.connect(this.compressor).connect(this.makeup).connect(this.output)
    this.latency = Math.round(0.006 * ctx.sampleRate)
    this.settings = limiter
      ? { threshold: -1, ratio: 20, attack: 0.001, release: 0.1, inputGain: 0, outputGain: 0, autoMakeup: 0 }
      : { threshold: -18, ratio: 3, attack: 0.01, release: 0.15, inputGain: 0, outputGain: 0, autoMakeup: 1 }
    this.build()
  }

  private build(): void {
    const s = this.settings
    this.params = [
      { id: 1, name: 'Threshold', min: -60, max: 0, defaultValue: s.threshold, value: s.threshold, text: '' },
      ...(this.limiter ? [] : [
        { id: 2, name: 'Ratio', min: 1, max: 20, defaultValue: s.ratio, value: s.ratio, text: '' },
        { id: 3, name: 'Attack', min: 0, max: 1, defaultValue: s.attack, value: s.attack, text: '' },
      ]),
      { id: 4, name: 'Release', min: 0.01, max: 1, defaultValue: s.release, value: s.release, text: '' },
      { id: 5, name: 'Input', min: -24, max: 24, defaultValue: s.inputGain, value: s.inputGain, text: '' },
      { id: 6, name: 'Output', min: -24, max: 24, defaultValue: s.outputGain, value: s.outputGain, text: '' },
    ]
    this.compressor.knee.value = this.limiter ? 0 : 6
    if (this.limiter) {
      this.compressor.ratio.value = 20
      this.compressor.attack.value = 0.001
    }
    for (const p of this.params) this.apply(p)
    this.describe()
  }

  protected apply(param: ClapParam): void {
    const s = this.settings
    const v = param.value
    if (param.id === 1) s.threshold = v
    else if (param.id === 2) s.ratio = v
    else if (param.id === 3) s.attack = v
    else if (param.id === 4) s.release = v
    else if (param.id === 5) s.inputGain = v
    else if (param.id === 6) s.outputGain = v
    this.compressor.threshold.value = Math.max(-100, Math.min(0, s.threshold))
    if (!this.limiter) {
      this.compressor.ratio.value = Math.max(1, Math.min(20, s.ratio))
      this.compressor.attack.value = Math.max(0, Math.min(1, s.attack))
    }
    this.compressor.release.value = Math.max(0, Math.min(1, s.release))
    this.input.gain.value = toGain(s.inputGain)
    // The Web Audio spec's makeup: the curve's gain at full scale, inverted, to the power 0.6.
    const ratio = this.limiter ? 20 : Math.max(1, s.ratio)
    const builtInMakeupDb = -0.6 * Math.min(0, s.threshold) * (1 - 1 / ratio)
    this.makeup.gain.value = toGain(s.outputGain - (s.autoMakeup ? 0 : builtInMakeupDb))
  }

  protected describe(): void {
    for (const p of this.params) {
      p.text = p.id === 2 ? `${p.value.toFixed(1)}:1` : p.id === 3 || p.id === 4 ? `${Math.round(p.value * 1000)} ms` : dbText(p.value)
    }
  }

  async saveState(): Promise<ArrayBuffer> {
    return encode(this.settings)
  }

  async loadState(bytes: ArrayBuffer): Promise<void> {
    const saved = decode<DynamicsSettings>(bytes)
    for (const [key, value] of Object.entries(saved)) {
      if (typeof value === 'number' && Number.isFinite(value)) (this.settings as Record<string, number>)[key] = value
    }
    this.build()
  }
}

export interface ReverbSettings {
  /** Seconds for the tail to fall 60 dB. */
  decay?: number
  /** Seconds before the tail starts. */
  preDelay?: number
  /** Where the tail's top end rolls off, in hertz. */
  tone?: number
  /** Levels in dB; at the fader floor, off. */
  dry?: number
  wet?: number
}

const FLOOR_DB = -60
const levelOf = (db: number) => (db <= FLOOR_DB ? 0 : toGain(db))

/**
 * A room from a ConvolverNode: its impulse is stereo noise falling 60 dB over the decay time, different on each
 * side so the room sounds wide. The convolver adds no delay of its own.
 */
class WebReverb extends WebDevice {
  private readonly dryGain: GainNode
  private readonly wetGain: GainNode
  private readonly delay: DelayNode
  private readonly convolver: ConvolverNode
  private readonly toneFilter: BiquadFilterNode
  private settings: Required<ReverbSettings> = { decay: 1.6, preDelay: 0.01, tone: 7000, dry: 0, wet: -12 }
  private impulseFor = 0
  private impulseTimer: ReturnType<typeof setTimeout> | undefined

  constructor(ctx: AudioContext) {
    super(ctx)
    this.dryGain = ctx.createGain()
    this.wetGain = ctx.createGain()
    this.delay = ctx.createDelay(0.25)
    this.convolver = ctx.createConvolver()
    this.toneFilter = ctx.createBiquadFilter()
    this.toneFilter.type = 'lowpass'
    this.input.connect(this.dryGain).connect(this.output)
    this.input.connect(this.delay).connect(this.convolver).connect(this.toneFilter).connect(this.wetGain).connect(this.output)
    this.build()
  }

  private build(): void {
    const s = this.settings
    this.params = [
      { id: 1, name: 'Decay', min: 0.2, max: 8, defaultValue: 1.6, value: s.decay, text: '' },
      { id: 2, name: 'Pre-delay', min: 0, max: 0.2, defaultValue: 0.01, value: s.preDelay, text: '' },
      { id: 3, name: 'Tone', min: 0, max: 1, defaultValue: shareOfHz(7000), value: shareOfHz(s.tone), text: '' },
      { id: 4, name: 'Dry', min: FLOOR_DB, max: 6, defaultValue: 0, value: s.dry, text: '' },
      { id: 5, name: 'Wet', min: FLOOR_DB, max: 6, defaultValue: -12, value: s.wet, text: '' },
    ]
    for (const p of this.params) this.apply(p)
    this.describe()
    this.makeImpulse()
  }

  /** A new impulse when the decay changes, once a slider rests for a moment. */
  private makeImpulse(): void {
    clearTimeout(this.impulseTimer)
    if (this.impulseFor === this.settings.decay) return
    this.impulseTimer = setTimeout(() => {
      const decay = this.settings.decay
      const rate = this.ctx.sampleRate
      const length = Math.max(1, Math.round(decay * rate))
      const impulse = this.ctx.createBuffer(2, length, rate)
      for (let c = 0; c < 2; c++) {
        const data = impulse.getChannelData(c)
        for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp((-6.9 * i) / length)
      }
      this.convolver.buffer = impulse
      this.impulseFor = decay
    }, this.impulseFor ? 120 : 0)
  }

  protected apply(param: ClapParam): void {
    const s = this.settings
    const v = param.value
    if (param.id === 1) {
      s.decay = v
      this.makeImpulse()
    } else if (param.id === 2) s.preDelay = v
    else if (param.id === 3) s.tone = hzOf(v)
    else if (param.id === 4) s.dry = v
    else if (param.id === 5) s.wet = v
    this.delay.delayTime.value = s.preDelay
    this.toneFilter.frequency.value = Math.min(s.tone, this.ctx.sampleRate / 2 - 1)
    this.dryGain.gain.value = levelOf(s.dry)
    this.wetGain.gain.value = levelOf(s.wet)
  }

  protected describe(): void {
    for (const p of this.params) {
      p.text = p.id === 1 ? `${p.value.toFixed(1)} s`
        : p.id === 2 ? `${Math.round(p.value * 1000)} ms`
        : p.id === 3 ? hzText(hzOf(p.value))
        : p.value <= FLOOR_DB ? 'Off' : dbText(p.value)
    }
  }

  async saveState(): Promise<ArrayBuffer> {
    return encode(this.settings)
  }

  async loadState(bytes: ArrayBuffer): Promise<void> {
    const saved = decode<ReverbSettings>(bytes)
    for (const [key, value] of Object.entries(saved)) {
      if (typeof value === 'number' && Number.isFinite(value)) (this.settings as Record<string, number>)[key] = value
    }
    this.build()
  }

  destroy(): void {
    clearTimeout(this.impulseTimer)
    super.destroy()
  }
}
