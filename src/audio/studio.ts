import { FxChain } from './fxChain'
import type { StripPlan, StudioPlan } from './studioPlan'

/** Where the studio's strips and buses are kept between visits. The master chain keeps itself. */
const STORE = 'etude.studio'
/** The fader's floor, which counts as silent. */
export const FADER_FLOOR_DB = -60

/** A part of the open score, as the studio routes it. */
export interface PartInfo {
  index: number
  name: string
  program: number
  channel: number
}

interface Saved {
  name: string
  from: string | null
  masterDb: number
  ignored: string[]
  masterSkipped: string[]
  strips: StripPlan[]
}

/** A mixer strip: input, effects, fader, pan and mute, then to its bus or the master; sends tap it on the way. */
export class Strip {
  readonly plan: StripPlan
  readonly input: GainNode
  readonly chain: FxChain
  /** After the effects, before the fader: where pre-fader sends start. */
  readonly post: GainNode
  readonly fader: GainNode
  readonly panner: StereoPannerNode
  /** Mute and solo. */
  readonly out: GainNode
  readonly meter: AnalyserNode
  readonly sends = new Map<string, GainNode>()

  constructor(ctx: AudioContext, plan: StripPlan) {
    this.plan = plan
    this.input = ctx.createGain()
    this.post = ctx.createGain()
    this.fader = ctx.createGain()
    this.panner = ctx.createStereoPanner()
    this.out = ctx.createGain()
    this.meter = ctx.createAnalyser()
    this.meter.fftSize = 1024
    this.chain = new FxChain(ctx, this.input, this.post, null)
    this.post.connect(this.fader).connect(this.panner).connect(this.out).connect(this.meter)
  }

  /** The peak level leaving the strip, in dBFS. */
  peakDb(): number {
    const data = new Float32Array(this.meter.fftSize)
    this.meter.getFloatTimeDomainData(data)
    let peak = 0
    for (const x of data) peak = Math.max(peak, Math.abs(x))
    return peak > 0 ? 20 * Math.log10(peak) : -Infinity
  }

  destroy(): void {
    this.chain.destroy()
    for (const node of [this.input, this.post, this.fader, this.panner, this.out, ...this.sends.values()]) node.disconnect()
    this.sends.clear()
  }
}

const gainOf = (db: number) => (db <= FADER_FLOOR_DB ? 0 : 10 ** (db / 20))
const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).map((w) => w.replace(/s$/, ''))
const family = (program: number) => Math.floor(program / 8)

/**
 * The studio: a strip for each group of parts, buses for sends and submixes, and the master chain, laid out like
 * a DAW's mixer, usually from an imported DAWproject. With no strips, everything goes straight to the master.
 */
export class Studio {
  name: string | null = null
  from: string | null = null
  strips: Strip[] = []
  ignored: string[] = []
  masterSkipped: string[] = []
  parts: PartInfo[] = []
  practised = 0
  /** Rewires the synths and sends the programs again, when the routing or sounds change. */
  onRoute: (() => void) | null = null
  private assigned = new Map<number, string>()
  private readonly listeners = new Set<() => void>()
  private readonly ctx: AudioContext
  private readonly masterInput: AudioNode
  private readonly masterFx: FxChain
  private readonly masterGain: GainNode
  private readonly echoChannel: number
  private saveTimer: number | undefined
  private restoring: Promise<void> | null = null

  constructor(ctx: AudioContext, masterInput: AudioNode, masterFx: FxChain, masterGain: GainNode, echoChannel: number) {
    this.ctx = ctx
    this.masterInput = masterInput
    this.masterFx = masterFx
    this.masterGain = masterGain
    this.echoChannel = echoChannel
  }

  get active(): boolean {
    return this.strips.length > 0
  }

  get masterDb(): number {
    const gain = this.masterGain.gain.value
    return gain > 0 ? 20 * Math.log10(gain) : FADER_FLOOR_DB
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(save = true): void {
    for (const listener of this.listeners) listener()
    if (save) this.scheduleSave()
  }

  strip(id: string): Strip | undefined {
    return this.strips.find((s) => s.plan.id === id)
  }

  /** Sets up the studio from a plan, replacing the strips, the buses and the master chain. */
  async load(plan: StudioPlan): Promise<void> {
    await this.restoring
    this.build({ name: plan.name, from: plan.from, masterDb: plan.master.volumeDb, ignored: plan.ignored, masterSkipped: plan.master.skipped, strips: plan.strips })
    await Promise.all([this.masterFx.load(plan.master.chain), ...this.strips.map((s) => s.chain.load(s.plan.chain))])
    this.changed()
  }

  private build(saved: Saved): void {
    for (const strip of this.strips) strip.destroy()
    this.name = saved.name
    this.from = saved.from
    this.ignored = saved.ignored
    this.masterSkipped = saved.masterSkipped
    this.masterGain.gain.value = gainOf(saved.masterDb)
    this.strips = saved.strips.map((plan) => {
      const strip = new Strip(this.ctx, structuredClone(plan))
      strip.chain.subscribe(() => this.changed())
      return strip
    })
    this.connect()
    this.levels()
    this.autoAssign()
    this.onRoute?.()
    this.changed(false)
  }

  /** Takes out every strip and bus: everything goes straight to the master again. */
  clear(): void {
    for (const strip of this.strips) strip.destroy()
    this.strips = []
    this.name = null
    this.from = null
    this.ignored = []
    this.masterSkipped = []
    this.assigned.clear()
    this.masterGain.gain.value = 1
    this.onRoute?.()
    this.changed()
  }

  /** Connects each strip to its bus or the master, and its sends to their buses. */
  private connect(): void {
    for (const strip of this.strips) {
      strip.out.disconnect()
      strip.out.connect(strip.meter)
      strip.out.connect(this.strip(strip.plan.output ?? '')?.input ?? this.masterInput)
      for (const node of strip.sends.values()) node.disconnect()
      strip.sends.clear()
      for (const send of strip.plan.sends) {
        const target = this.strip(send.to)
        if (!target) continue
        const node = this.ctx.createGain()
        ;(send.pre ? strip.post : strip.out).connect(node).connect(target.input)
        strip.sends.set(send.to, node)
      }
    }
  }

  /** Sets every fader, pan, send level, mute and solo. */
  private levels(): void {
    const soloing = this.strips.some((s) => s.plan.solo && !s.plan.bus)
    for (const strip of this.strips) {
      const p = strip.plan
      strip.fader.gain.value = gainOf(p.volumeDb)
      strip.panner.pan.value = p.pan
      strip.out.gain.value = p.mute || (soloing && !p.bus && !p.solo) ? 0 : 1
      for (const send of p.sends) {
        const node = strip.sends.get(send.to)
        if (node) node.gain.value = gainOf(send.levelDb)
      }
    }
  }

  setMasterDb(db: number): void {
    this.masterGain.gain.value = gainOf(db)
    this.changed()
  }

  set(id: string, patch: Partial<Pick<StripPlan, 'volumeDb' | 'pan' | 'mute' | 'solo'>>): void {
    const strip = this.strip(id)
    if (!strip) return
    Object.assign(strip.plan, patch)
    this.levels()
    this.changed()
  }

  setSend(id: string, to: string, levelDb: number): void {
    const strip = this.strip(id)
    if (!strip) return
    const send = strip.plan.sends.find((s) => s.to === to)
    if (send) send.levelDb = levelDb
    else {
      strip.plan.sends.push({ to, levelDb, pre: false })
      this.connect()
    }
    this.levels()
    this.changed()
  }

  setUseSound(id: string, useSound: boolean): void {
    const strip = this.strip(id)
    if (!strip) return
    strip.plan.useSound = useSound
    this.onRoute?.()
    this.changed()
  }

  /** The strips that play parts, as opposed to buses. */
  get players(): Strip[] {
    return this.strips.filter((s) => !s.plan.bus)
  }

  /** The strip that plays a part, or none when it goes straight to the master. */
  stripOfPart(index: number): Strip | undefined {
    return this.strip(this.assigned.get(index) ?? '')
  }

  assign(part: number, stripId: string | null): void {
    if (stripId) this.assigned.set(part, stripId)
    else this.assigned.delete(part)
    this.onRoute?.()
    this.changed(false)
  }

  /** The parts of the open score, and the one the player practices, whose strip also plays their own notes. */
  setParts(parts: PartInfo[], practised: number): void {
    const same = parts.length === this.parts.length && parts.every((p, i) => p.name === this.parts[i].name && p.channel === this.parts[i].channel)
    this.parts = parts
    this.practised = practised
    if (!same) this.autoAssign()
    this.onRoute?.()
    this.changed(false)
  }

  setPractised(index: number): void {
    if (index === this.practised) return
    this.practised = index
    this.onRoute?.()
    this.changed(false)
  }

  /**
   * Gives each part a strip: one whose name shares a word with the part's, else one whose instrument is of the
   * same General MIDI family, else the next strip no part has yet, else the first.
   */
  private autoAssign(): void {
    this.assigned.clear()
    const players = this.players
    if (!players.length) return
    const taken = new Set<string>()
    for (const part of this.parts) {
      const partWords = words(part.name)
      const strip = players.find((s) => words(s.plan.name).some((w) => partWords.includes(w)))
        ?? players.find((s) => s.plan.instrument?.program != null && family(s.plan.instrument.program) === family(part.program))
        ?? players.find((s) => !taken.has(s.plan.id))
        ?? players[0]
      taken.add(strip.plan.id)
      this.assigned.set(part.index, strip.plan.id)
    }
  }

  /** Where a MIDI channel's sound goes: its part's strip, the practised part's strip for the player's notes, or the master. */
  route(channel: number): AudioNode {
    if (!this.active) return this.masterInput
    const part = channel === this.echoChannel ? this.practised : this.parts.find((p) => p.channel === channel)?.index
    return (part === undefined ? undefined : this.stripOfPart(part))?.input ?? this.masterInput
  }

  /** The General MIDI program a channel plays in place of the score's, from its strip's instrument. */
  programFor(channel: number): number | null {
    if (!this.active || channel === this.echoChannel) return null
    const part = this.parts.find((p) => p.channel === channel)
    const plan = part ? this.stripOfPart(part.index)?.plan : undefined
    return plan?.useSound ? plan.instrument?.program ?? null : null
  }

  /** Removes every effect from `bundle` on every chain, as when its import is removed. */
  removeBundle(bundle: string): void {
    this.masterFx.removeBundle(bundle)
    for (const strip of this.strips) strip.chain.removeBundle(bundle)
  }

  private scheduleSave(): void {
    window.clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.save(), 400)
  }

  private async save(): Promise<void> {
    if (!this.active) {
      localStorage.removeItem(STORE)
      return
    }
    const strips = await Promise.all(this.strips.map(async (s) => ({ ...s.plan, chain: await s.chain.snapshot() })))
    const saved: Saved = { name: this.name ?? 'Studio', from: this.from, masterDb: this.masterDb, ignored: this.ignored, masterSkipped: this.masterSkipped, strips }
    try {
      localStorage.setItem(STORE, JSON.stringify(saved))
    } catch {
      // Storage full or blocked: the studio still plays, it just isn't kept.
    }
  }

  /** Brings back the studio from the last visit, once. */
  restore(): Promise<void> {
    this.restoring ??= (async () => {
      let saved: Saved | null = null
      try {
        saved = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Saved | null
      } catch {
        return
      }
      if (!saved?.strips?.length) return
      this.build(saved)
      await Promise.all(this.strips.map((s) => s.chain.load(s.plan.chain)))
      this.changed(false)
    })()
    return this.restoring
  }
}
