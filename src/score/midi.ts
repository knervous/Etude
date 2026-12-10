// Reads Standard MIDI Files (format 0, 1 and 2) into notes, sustain pedal, program changes and the tempo, meter and
// key maps. Times are in ticks from the start; `ppq` ticks make a quarter note.

export interface MidiNote {
  track: number
  channel: number
  pitch: number
  velocity: number
  on: number
  off: number
}

/** Sustain pedal (CC64): down at 64 and above. */
export interface MidiPedal {
  tick: number
  track: number
  channel: number
  down: boolean
}

export interface MidiProgram {
  tick: number
  track: number
  channel: number
  program: number
}

export interface MidiTempo {
  tick: number
  usPerQuarter: number
}

export interface MidiMeter {
  tick: number
  count: number
  unit: number
}

export interface MidiKey {
  tick: number
  /** Sharps (positive) or flats (negative) in the key signature. */
  fifths: number
  minor: boolean
}

export interface MidiTrack {
  name: string
  instrument: string
  notes: number
}

export interface MidiFile {
  format: number
  /** Ticks per quarter note. A file timed in SMPTE frames is read as if at 120 quarters a minute. */
  ppq: number
  tracks: MidiTrack[]
  /** Sorted by start, then pitch. */
  notes: MidiNote[]
  pedal: MidiPedal[]
  programs: MidiProgram[]
  tempos: MidiTempo[]
  meters: MidiMeter[]
  keys: MidiKey[]
  copyright: string
  /** The last tick of any track. */
  end: number
}

export class MidiError extends Error {}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n))
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
const u16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1]

/** The SMF bytes of a file: plain, or inside a RIFF RMID wrapper (as some Windows tools save them). */
function smfBytes(b: Uint8Array): Uint8Array | null {
  if (b.length >= 14 && ascii(b, 0, 4) === 'MThd') return b
  if (b.length < 20 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'RMID') return null
  let p = 12
  while (p + 8 <= b.length) {
    const size = (b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16) | (b[p + 7] << 24)) >>> 0
    if (ascii(b, p, 4) === 'data') {
      const inner = b.subarray(p + 8, Math.min(b.length, p + 8 + size))
      return inner.length >= 14 && ascii(inner, 0, 4) === 'MThd' ? inner : null
    }
    p += 8 + size + (size & 1)
  }
  return null
}

const toBytes = (data: ArrayBuffer | Uint8Array) => (data instanceof Uint8Array ? data : new Uint8Array(data))

/** Whether the bytes are a MIDI file, whatever it is called. */
export function isMidi(data: ArrayBuffer | Uint8Array): boolean {
  return smfBytes(toBytes(data)) !== null
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

/** Text from a meta event: UTF-8 when it is valid, else Latin-1, with control characters dropped. */
function metaText(d: Uint8Array): string {
  let s: string
  try {
    s = utf8.decode(d)
  } catch {
    s = String.fromCharCode(...d)
  }
  let out = ''
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    out += c < 32 || (c >= 127 && c < 160) ? ' ' : ch
  }
  return out.replace(/\s+/g, ' ').trim()
}

export function parseMidi(data: ArrayBuffer | Uint8Array): MidiFile {
  const b = smfBytes(toBytes(data))
  if (!b) throw new MidiError('it is not a standard MIDI file')
  const headerLength = u32(b, 4)
  const format = u16(b, 8)
  const division = u16(b, 12)
  // SMPTE timing counts frames and ticks per frame, with no tempo: read it as quarters at 120 a minute.
  const smpte = (division & 0x8000) !== 0
  const fps = 256 - (division >> 8)
  const ppq = smpte ? ((fps === 29 ? 29.97 : fps) * (division & 0xff)) / 2 : division
  if (!(ppq > 0)) throw new MidiError('it is not a standard MIDI file')

  const file: MidiFile = { format, ppq, tracks: [], notes: [], pedal: [], programs: [], tempos: [], meters: [], keys: [], copyright: '', end: 0 }

  const readTrack = (start: number, end: number, track: number) => {
    const info: MidiTrack = { name: '', instrument: '', notes: 0 }
    file.tracks.push(info)
    let p = start
    let tick = 0
    let status = 0
    // Sounding notes by channel and key. A key struck again before its release ends the first note there.
    const held = new Map<number, { on: number; velocity: number }>()
    const close = (key: number, at: number) => {
      const open = held.get(key)
      if (!open) return
      held.delete(key)
      file.notes.push({ track, channel: key >> 7, pitch: key & 127, velocity: open.velocity, on: open.on, off: Math.max(at, open.on) })
      info.notes++
    }
    const vlq = () => {
      let v = 0
      for (let i = 0; i < 4 && p < end; i++) {
        const c = b[p++]
        v = (v << 7) | (c & 0x7f)
        if (!(c & 0x80)) break
      }
      return v
    }

    while (p < end) {
      tick += vlq()
      if (p >= end) break
      let s = b[p]
      if (s >= 0x80) p++
      else if (status) s = status // running status: this byte is the first data byte
      else {
        p++ // a stray data byte with no status to run on
        continue
      }
      if (s === 0xff) {
        const type = b[p++]
        const length = vlq()
        const d = b.subarray(p, Math.min(p + length, end))
        p += length
        if (type === 0x2f) break
        if (type === 0x03 && !info.name) info.name = metaText(d)
        else if (type === 0x04 && !info.instrument) info.instrument = metaText(d)
        else if (type === 0x02 && !file.copyright) file.copyright = metaText(d)
        else if (type === 0x51 && d.length >= 3 && !smpte) {
          const us = (d[0] << 16) | (d[1] << 8) | d[2]
          if (us > 0) file.tempos.push({ tick, usPerQuarter: us })
        } else if (type === 0x58 && d.length >= 2 && d[0] > 0 && d[1] <= 6) file.meters.push({ tick, count: d[0], unit: 2 ** d[1] })
        else if (type === 0x59 && d.length >= 2) {
          const fifths = d[0] > 127 ? d[0] - 256 : d[0]
          if (Math.abs(fifths) <= 7) file.keys.push({ tick, fifths, minor: d[1] === 1 })
        }
        continue
      }
      if (s === 0xf0 || s === 0xf7) {
        p += vlq()
        continue
      }
      if (s > 0xf0) {
        // System messages have no place in a file; step over their data.
        p += s === 0xf2 ? 2 : s === 0xf1 || s === 0xf3 ? 1 : 0
        continue
      }
      status = s
      const kind = s >> 4
      const channel = s & 15
      const oneByte = kind === 0xc || kind === 0xd
      if (p + (oneByte ? 1 : 2) > end) break
      const d1 = b[p++] & 0x7f
      const d2 = oneByte ? 0 : b[p++] & 0x7f
      const key = (channel << 7) | d1
      if (kind === 0x9 && d2 > 0) {
        close(key, tick)
        held.set(key, { on: tick, velocity: d2 })
      } else if (kind === 0x8 || kind === 0x9) close(key, tick)
      else if (kind === 0xb) {
        if (d1 === 64) file.pedal.push({ tick, track, channel, down: d2 >= 64 })
        else if (d1 === 121) file.pedal.push({ tick, track, channel, down: false })
        else if (d1 === 120 || d1 === 123) for (const k of [...held.keys()]) if (k >> 7 === channel) close(k, tick)
      } else if (kind === 0xc) file.programs.push({ tick, track, channel, program: d1 })
    }
    // Notes still down when the track ends are released there.
    for (const k of [...held.keys()]) close(k, tick)
    file.end = Math.max(file.end, tick)
  }

  let p = 8 + headerLength
  while (p + 8 <= b.length) {
    const id = ascii(b, p, 4)
    const length = u32(b, p + 4)
    const start = p + 8
    if (id === 'MTrk') readTrack(start, Math.min(b.length, start + length), file.tracks.length)
    p = start + length
  }
  if (!file.tracks.length) throw new MidiError('the MIDI file has no tracks')

  file.notes.sort((a, b) => a.on - b.on || a.pitch - b.pitch || a.track - b.track)
  const byTick = (a: { tick: number }, b: { tick: number }) => a.tick - b.tick
  file.pedal.sort(byTick)
  file.programs.sort(byTick)
  file.tempos.sort(byTick)
  file.meters.sort(byTick)
  file.keys.sort(byTick)
  return file
}
