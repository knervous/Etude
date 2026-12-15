import { fromBase64, toBase64 } from './base64'
import { ClapPlugin } from './clapPlugin'
import { EFFECTS, type EffectType } from './effectsCatalog'
import { createWebDevice, isWebEffect, WEB_EFFECTS, type Device } from './webDevices'
import { importedEffectTypes } from './webclapImport'

/** Every effect a chain can hold: the browser's own, the built-in WebCLAP ones and the player's imported ones. */
export function availableEffects(): EffectType[] {
  return [...WEB_EFFECTS, ...EFFECTS, ...importedEffectTypes()]
}

/** Where the master chain is kept between visits: each effect's key, whether it is on and its state. */
const STORE = 'etude.effects'

/** An effect as saved: its key, whether it is on, its state, and where it came from in an imported project. */
export interface SavedEffect {
  key: string
  on: boolean
  /** The device's state, base64. */
  state: string | null
  /** Starting values by parameter name, when there is no state. */
  start?: Record<string, number>
  /** What it stands for in an imported project, e.g. “FabFilter Pro-Q 3 (VST3), stand-in”. */
  note?: string
}

export interface Slot {
  readonly uid: number
  readonly type: EffectType
  plugin: Device | null
  on: boolean
  error: string | null
  note: string | null
}

/**
 * Effects in series: WebCLAP plugins and Web Audio devices between an input and a destination. An effect that is
 * off, still loading or failed is left out of the signal path, never just muted. The master chain keeps itself
 * in the browser; a studio strip's chain is kept by the studio.
 */
export class FxChain {
  slots: Slot[] = []
  /** After the last effect: for the level meter. */
  readonly meter: AnalyserNode
  private readonly ctx: AudioContext
  private readonly input: AudioNode
  private readonly output: GainNode
  private readonly store: string | null
  private readonly listeners = new Set<() => void>()
  private nextUid = 1
  private saveTimer: number | undefined
  private restoring: Promise<void> | null = null
  /** True while saved effects are being added back, which needn't be saved again. */
  private loadingSaved = false

  constructor(ctx: AudioContext, input: AudioNode, destination: AudioNode, store: string | null = STORE) {
    this.ctx = ctx
    this.input = input
    this.store = store
    this.output = ctx.createGain()
    this.meter = ctx.createAnalyser()
    this.meter.fftSize = 2048
    this.output.connect(destination)
    this.output.connect(this.meter)
    this.rewire()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(save = true): void {
    for (const listener of this.listeners) listener()
    if (save) this.scheduleSave()
  }

  /** Delay the chain adds, in milliseconds: the sum of what its effects that are on report. */
  get latencyMs(): number {
    const samples = this.slots.reduce((sum, s) => sum + (s.on && s.plugin ? s.plugin.latency : 0), 0)
    return (samples / this.ctx.sampleRate) * 1000
  }

  /** Adds an effect at the end of the chain, or brings one back with its state. */
  async add(key: string, saved?: Omit<SavedEffect, 'key'>): Promise<void> {
    const type = availableEffects().find((e) => e.key === key)
    if (!type) return
    const slot: Slot = { uid: this.nextUid++, type, plugin: null, on: saved?.on ?? true, error: null, note: saved?.note ?? null }
    this.slots = [...this.slots, slot]
    this.changed(false)
    try {
      const plugin: Device = isWebEffect(type)
        ? createWebDevice(this.ctx, type)
        : await ClapPlugin.load(this.ctx, type.bundle, { pluginId: type.pluginId, inputs: 1 })
      if (!this.slots.includes(slot)) {
        plugin.destroy()
        return
      }
      if (saved?.state) await plugin.loadState(fromBase64(saved.state))
      else for (const [name, value] of Object.entries(saved?.start ?? type.start ?? {})) plugin.param(name, value)
      plugin.onChange = () => this.changed()
      slot.plugin = plugin
      this.rewire()
    } catch (error) {
      slot.error = (error as Error).message
    }
    this.changed(!this.loadingSaved)
  }

  remove(uid: number): void {
    const slot = this.slots.find((s) => s.uid === uid)
    if (!slot) return
    this.slots = this.slots.filter((s) => s !== slot)
    slot.plugin?.destroy()
    this.rewire()
    this.changed()
  }

  /** Removes every effect from `bundle`, as when its import is removed. */
  removeBundle(bundle: string): void {
    const gone = this.slots.filter((s) => s.type.bundle === bundle)
    if (!gone.length) return
    this.slots = this.slots.filter((s) => !gone.includes(s))
    for (const slot of gone) slot.plugin?.destroy()
    this.rewire()
    this.changed()
  }

  /** Moves an effect `delta` places along the chain. */
  move(uid: number, delta: number): void {
    const from = this.slots.findIndex((s) => s.uid === uid)
    const to = from + delta
    if (from < 0 || to < 0 || to >= this.slots.length) return
    const slots = [...this.slots]
    const [slot] = slots.splice(from, 1)
    slots.splice(to, 0, slot)
    this.slots = slots
    this.rewire()
    this.changed()
  }

  setOn(uid: number, on: boolean): void {
    const slot = this.slots.find((s) => s.uid === uid)
    if (!slot || slot.on === on) return
    slot.on = on
    this.rewire()
    this.changed()
  }

  /** Replaces every effect with `saved`, in order. */
  async load(saved: SavedEffect[]): Promise<void> {
    // Let the last visit's chain finish coming back first, so it can't land on top.
    await this.restoring
    for (const slot of this.slots) slot.plugin?.destroy()
    this.slots = []
    this.rewire()
    this.loadingSaved = true
    try {
      for (const s of saved) await this.add(s.key, s)
    } finally {
      this.loadingSaved = false
    }
    this.changed()
  }

  /** Takes every effect out and disconnects the chain, for good. */
  destroy(): void {
    for (const slot of this.slots) slot.plugin?.destroy()
    this.slots = []
    this.listeners.clear()
    window.clearTimeout(this.saveTimer)
    this.output.disconnect()
  }

  /** Connects the input through every effect that is on and loaded, in order, to the output. */
  private rewire(): void {
    this.input.disconnect()
    for (const slot of this.slots) slot.plugin?.output.disconnect()
    let previous: AudioNode = this.input
    for (const slot of this.slots) {
      if (!slot.on || !slot.plugin) continue
      previous.connect(slot.plugin.input)
      previous = slot.plugin.output
    }
    previous.connect(this.output)
  }

  private scheduleSave(): void {
    if (!this.store) return
    window.clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.save(), 400)
  }

  /** Every effect with its state, as kept between visits. */
  async snapshot(): Promise<SavedEffect[]> {
    return Promise.all(this.slots.map(async (slot) => {
      const state = slot.plugin ? await slot.plugin.saveState() : null
      return { key: slot.type.key, on: slot.on, state: state ? toBase64(state) : null, ...(slot.note ? { note: slot.note } : {}) }
    }))
  }

  private async save(): Promise<void> {
    if (!this.store) return
    const saved = await this.snapshot()
    try {
      if (saved.length) localStorage.setItem(this.store, JSON.stringify(saved))
      else localStorage.removeItem(this.store)
    } catch {
      // Storage full or blocked: the chain still plays, it just isn't kept.
    }
  }

  /** Brings back the chain from the last visit, once. */
  restore(): Promise<void> {
    this.restoring ??= (async () => {
      if (!this.store) return
      let saved: SavedEffect[] = []
      try {
        saved = JSON.parse(localStorage.getItem(this.store) ?? '[]') as SavedEffect[]
      } catch {
        return
      }
      this.loadingSaved = true
      try {
        for (const s of saved) await this.add(s.key, s)
      } finally {
        this.loadingSaved = false
      }
    })()
    return this.restoring
  }

  /** The peak level after the chain over the last 2048 samples, in dBFS. */
  peakDb(): number {
    const data = new Float32Array(this.meter.fftSize)
    this.meter.getFloatTimeDomainData(data)
    let peak = 0
    for (const x of data) peak = Math.max(peak, Math.abs(x))
    return peak > 0 ? 20 * Math.log10(peak) : -Infinity
  }
}
