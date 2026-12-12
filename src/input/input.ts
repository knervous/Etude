export type Source = 'midi' | 'keys' | 'mouse'
export interface NoteInput {
  pitch: number
  velocity: number
  on: boolean
  /** performance.now() clock, as Web MIDI timestamps are. */
  time: number
  /** When the page's handler began (performance.now()), for the latency trace. */
  handled?: number
  source: Source
}
export type MidiStatus = 'unsupported' | 'asking' | 'denied' | 'no-device' | 'ready'

// Computer keyboard as a one-and-a-half-octave piano, by physical key position (works on any layout).
const KEY_CODES = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ', 'KeyK', 'KeyO', 'KeyL', 'KeyP', 'Semicolon']

export class InputHub {
  status: MidiStatus = 'asking'
  devices: string[] = []
  octave = 4
  private listeners = new Set<(e: NoteInput) => void>()
  private pedalListeners = new Set<(down: boolean) => void>()
  /** MIDI keys held down, so they can be released if the device goes away. */
  private midiDown = new Set<number>()
  private changeListeners = new Set<() => void>()
  private keysDown = new Map<string, number>()
  private access: MIDIAccess | null = null

  onNote(fn: (e: NoteInput) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  onPedal(fn: (down: boolean) => void): () => void {
    this.pedalListeners.add(fn)
    return () => this.pedalListeners.delete(fn)
  }

  onChange(fn: () => void): () => void {
    this.changeListeners.add(fn)
    return () => this.changeListeners.delete(fn)
  }

  emit(e: NoteInput): void {
    for (const fn of this.listeners) fn(e)
  }

  /** Lets go of every held key: on unplugging, or when the page loses focus mid-press. */
  releaseAll(): void {
    const now = performance.now()
    for (const pitch of this.midiDown) this.emit({ pitch, velocity: 0, on: false, time: now, source: 'midi' })
    this.midiDown.clear()
    for (const pitch of this.keysDown.values()) this.emit({ pitch, velocity: 0, on: false, time: now, source: 'keys' })
    this.keysDown.clear()
    for (const fn of this.pedalListeners) fn(false)
  }

  constructor() {
    window.addEventListener('blur', () => this.keysDown.size && this.releaseAllKeys())
    document.addEventListener('visibilitychange', () => document.hidden && this.releaseAll())
  }

  private releaseAllKeys(): void {
    const now = performance.now()
    for (const pitch of this.keysDown.values()) this.emit({ pitch, velocity: 0, on: false, time: now, source: 'keys' })
    this.keysDown.clear()
  }

  private changed(): void {
    for (const fn of this.changeListeners) fn()
  }

  async enableMidi(): Promise<void> {
    if (!('requestMIDIAccess' in navigator)) {
      this.status = 'unsupported'
      this.changed()
      return
    }
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false })
    } catch {
      this.status = 'denied'
      this.changed()
      return
    }
    const attach = () => {
      const before = this.devices.length
      this.devices = []
      for (const input of this.access!.inputs.values()) {
        if (input.state !== 'connected') continue
        this.devices.push(input.name ?? 'MIDI input')
        input.onmidimessage = (m) => this.onMidi(m)
      }
      this.status = this.devices.length ? 'ready' : 'no-device'
      if (this.devices.length < before) this.releaseAll()
      this.changed()
    }
    this.access.onstatechange = attach
    attach()
  }

  private onMidi(m: MIDIMessageEvent): void {
    const d = m.data
    if (!d || d.length < 3) return
    const kind = d[0] & 0xf0
    // Some drivers send stale or zero timestamps: anything over a second away from now means "now".
    const now = performance.now()
    const time = Math.abs(m.timeStamp - now) > 1000 ? now : m.timeStamp
    if (kind === 0x90 && d[2] > 0) {
      this.midiDown.add(d[1])
      this.emit({ pitch: d[1], velocity: d[2], on: true, time, handled: now, source: 'midi' })
    } else if (kind === 0x80 || kind === 0x90) {
      this.midiDown.delete(d[1])
      this.emit({ pitch: d[1], velocity: 0, on: false, time, source: 'midi' })
    } else if (kind === 0xb0 && d[1] === 64) {
      for (const fn of this.pedalListeners) fn(d[2] >= 64)
    }
  }

  /** Returns true if the key event was used as a note. */
  handleKey(e: KeyboardEvent, down: boolean): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey) return false
    if (down && (e.code === 'KeyZ' || e.code === 'KeyX')) {
      if (!e.repeat) this.octave = Math.min(7, Math.max(1, this.octave + (e.code === 'KeyZ' ? -1 : 1)))
      this.changed()
      return true
    }
    const i = KEY_CODES.indexOf(e.code)
    if (i < 0) return false
    if (down) {
      if (e.repeat || this.keysDown.has(e.code)) return true
      const pitch = 12 * (this.octave + 1) + i
      this.keysDown.set(e.code, pitch)
      this.emit({ pitch, velocity: 90, on: true, time: e.timeStamp, handled: performance.now(), source: 'keys' })
    } else {
      const pitch = this.keysDown.get(e.code)
      if (pitch === undefined) return true
      this.keysDown.delete(e.code)
      this.emit({ pitch, velocity: 0, on: false, time: e.timeStamp, source: 'keys' })
    }
    return true
  }
}
