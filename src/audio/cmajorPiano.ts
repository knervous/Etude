interface PatchConnection {
  audioNode: AudioWorkletNode
  sendMIDIInputEvent(endpoint: string, message: number): void
}

interface PianoModule {
  createAudioWorkletNodePatchConnection(context: AudioContext, name: string): Promise<PatchConnection>
}

interface ActiveNote {
  releaseTimer?: number
  released?: boolean
}

let workletNumber = 0

/** Adapts the Cmajor demo patch to the note interface used by Étude. */
export class CmajorPiano {
  private readonly patch: PatchConnection
  private readonly context: AudioContext
  private readonly output: GainNode
  private readonly notes = new Map<number, ActiveNote>()
  private readonly sustained = new Set<number>()

  private constructor(patch: PatchConnection, context: AudioContext) {
    this.patch = patch
    this.context = context
    // The sample voices are summed in the patch. Leave headroom for chords.
    this.output = context.createGain()
    this.output.gain.value = 0.5
    this.patch.audioNode.connect(this.output)
  }

  static async create(context: AudioContext): Promise<CmajorPiano> {
    const url = '/media/soundfonts/cmajor-piano/cmaj_Piano.js'
    const { createAudioWorkletNodePatchConnection } = await import(/* @vite-ignore */ url) as PianoModule
    const pending = createAudioWorkletNodePatchConnection(context, 'etude-cmajor-piano-' + ++workletNumber)
    let timer: number | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('The Cmajor piano took too long to start. Try again.')), 12000)
      })
      return new CmajorPiano(await Promise.race([pending, timeout]), context)
    } finally {
      window.clearTimeout(timer)
    }
  }

  connect(destination: AudioNode = this.context.destination): void {
    this.output.connect(destination)
  }

  disconnect(): void {
    this.output.disconnect()
    this.sustained.clear()
  }

  noteOn(channel: number, pitch: number, velocity: number): void {
    const key = (channel << 7) | pitch
    this.release(key)
    this.notes.set(key, {})
    this.send(0x90 | channel, pitch, velocity)
  }

  noteOff(channel: number, pitch: number, options?: { time?: number }): void {
    const key = (channel << 7) | pitch
    const note = this.notes.get(key)
    if (!note) return
    window.clearTimeout(note.releaseTimer)
    const delay = ((options?.time ?? this.context.currentTime) - this.context.currentTime) * 1000
    if (delay > 0) {
      note.releaseTimer = window.setTimeout(() => this.noteOff(channel, pitch), delay)
    } else if (this.sustained.has(channel)) {
      note.released = true
    } else {
      this.release(key)
    }
  }

  controllerChange(channel: number, controller: number, value: number): void {
    if (controller !== 64) return
    if (value >= 64) {
      this.sustained.add(channel)
    } else {
      this.sustained.delete(channel)
      for (const [key, note] of this.notes) {
        if ((key >> 7) === channel && note.released) this.release(key)
      }
    }
  }

  stopAll(): void {
    for (const key of this.notes.keys()) this.release(key)
  }

  private release(key: number): void {
    const note = this.notes.get(key)
    if (!note) return
    window.clearTimeout(note.releaseTimer)
    this.notes.delete(key)
    this.send(0x80 | (key >> 7), key & 127, 0)
  }

  private send(status: number, data1: number, data2: number): void {
    this.patch.sendMIDIInputEvent('midiIn', (status << 16) | (data1 << 8) | data2)
  }
}
