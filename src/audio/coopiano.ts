import { ClapPlugin } from './clapPlugin'

/** Where the dev server serves the bundle: module.wasm and the panel page, ui/index.html. */
const BUNDLE = 'soundfonts/webclap/coopiano'

/**
 * coopiano, Peter Cooper's physically modeled piano (MIT, https://github.com/peterc/coopiano), built as a WebCLAP
 * module with the open-webclap port (MIT, André Michelle) and run in Étude's CLAP host. No samples: every note is
 * a hammer striking modeled strings, through a soundboard and a room.
 */
export class Coopiano {
  private readonly plugin: ClapPlugin
  private readonly held = new Set<number>()
  private readonly pedals = new Set<number>()

  private constructor(plugin: ClapPlugin) {
    this.plugin = plugin
  }

  static async create(context: AudioContext): Promise<Coopiano> {
    return new Coopiano(await ClapPlugin.load(context, BUNDLE, { pluginId: 'com.peterc.coopiano' }))
  }

  get node(): AudioWorkletNode {
    return this.plugin.node
  }

  /** coopiano's own panel (volume, room and sustain) in a picture-in-picture window. Call from a click. */
  openPanel(): Promise<void> {
    return this.plugin.openWindow()
  }

  connect(destination: AudioNode): void {
    this.plugin.node.connect(destination)
  }

  disconnect(): void {
    this.stopAll()
    this.plugin.node.disconnect()
  }

  noteOn(channel: number, pitch: number, velocity: number): void {
    this.held.add((channel << 7) | pitch)
    this.plugin.midi([0x90 | channel, pitch, Math.max(1, velocity)])
  }

  noteOff(channel: number, pitch: number, options?: { time?: number }): void {
    this.held.delete((channel << 7) | pitch)
    this.plugin.midi([0x80 | channel, pitch, 0], options?.time)
  }

  controllerChange(channel: number, controller: number, value: number): void {
    if (controller !== 64) return
    if (value >= 64) this.pedals.add(channel)
    else this.pedals.delete(channel)
    this.plugin.midi([0xb0 | channel, 64, value])
  }

  /** Releases every note and lifts the pedal, so the strings are damped. */
  stopAll(_force?: boolean): void {
    for (const key of this.held) this.plugin.midi([0x80 | (key >> 7), key & 127, 0])
    for (const channel of this.pedals) this.plugin.midi([0xb0 | channel, 64, 0])
    this.held.clear()
    this.pedals.clear()
  }
}
