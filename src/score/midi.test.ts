import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { buildScore } from './build'
import { isMidi, MidiError, parseMidi } from './midi'
import {
  arrangeMidi, arrangementToMusicXml, barsFrom, chooseGrid, estimateKey, feelOf, handStreams, midiToMusicXml, pedalMarks,
  spellPitch, splitHands, voicesFor, type Arrangement,
} from './midiImport'
import { readHeader } from './scoreFile'

// --- Building MIDI files ------------------------------------------------------------------------------------------

const vlq = (n: number): number[] => {
  const out = [n & 0x7f]
  while ((n >>>= 7)) out.unshift((n & 0x7f) | 0x80)
  return out
}
const text = (s: string) => [...new TextEncoder().encode(s)]
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const chunk = (id: string, body: number[]) => [...text(id), ...u32(body.length), ...body]

/** An SMF from raw track bodies (delta-timed events, end of track included by the caller). */
function smf(format: number, ppq: number, tracks: number[][]): Uint8Array {
  return new Uint8Array([...chunk('MThd', [0, format, 0, tracks.length, ppq >> 8, ppq & 255]), ...tracks.flatMap((t) => chunk('MTrk', t))])
}

type Event = { q: number; bytes: number[]; order?: number }
const meta = (q: number, type: number, data: number[]): Event => ({ q, bytes: [0xff, type, ...vlq(data.length), ...data] })
const tempo = (q: number, bpm: number) => {
  const us = Math.round(60e6 / bpm)
  return meta(q, 0x51, [(us >> 16) & 255, (us >> 8) & 255, us & 255])
}
const meter = (q: number, count: number, unit: number) => meta(q, 0x58, [count, Math.log2(unit), 24, 8])
const keySig = (q: number, fifths: number, minor = false) => meta(q, 0x59, [fifths & 255, minor ? 1 : 0])
const trackName = (name: string) => meta(0, 0x03, text(name))

/** A track from events at positions in quarters (releases sort before presses at the same moment). */
function track(events: Event[], ppq: number): number[] {
  const sorted = [...events].sort((a, b) => a.q - b.q || (a.order ?? 1) - (b.order ?? 1))
  const out: number[] = []
  let tick = 0
  for (const e of sorted) {
    const t = Math.round(e.q * ppq)
    out.push(...vlq(t - tick), ...e.bytes)
    tick = t
  }
  return [...out, 0, 0xff, 0x2f, 0]
}

/** Notes as [pitch, start, length] in quarters, on a channel. */
function notes(list: Array<[number, number, number]>, channel = 0, velocity = 80): Event[] {
  return list.flatMap(([pitch, q, length]) => [
    { q, bytes: [0x90 | channel, pitch, velocity], order: 1 },
    { q: q + length, bytes: [0x80 | channel, pitch, 0], order: 0 },
  ])
}
const pedal = (q: number, down: boolean, channel = 0): Event => ({ q, bytes: [0xb0 | channel, 64, down ? 127 : 0], order: down ? 2 : 0 })
/** A program change (0 to 127) before the notes at the same moment. */
const program = (q: number, value: number, channel = 0): Event => ({ q, bytes: [0xc0 | channel, value], order: -1 })

/** A format 1 file: a conductor track, then one track per entry. */
function song(conductor: Event[], tracks: Event[][], ppq = 480): Uint8Array {
  return smf(1, ppq, [track(conductor, ppq), ...tracks.map((t) => track(t, ppq))])
}

async function verovio(xml: string) {
  const tk = new VerovioToolkit(await createVerovioModule())
  tk.setOptions({ xmlIdSeed: 1 })
  expect(tk.loadData(xml)).toBeTruthy()
  return tk
}

/** The notes of a score as [pitch, onset, length] in quarters at the given tempo, with their staff. */
const played = (score: ReturnType<typeof buildScore>, bpm = 120) =>
  score.notes.map((n) => [n.pitch, Math.round((n.onMs * bpm) / 600) / 100, Math.round((n.durMs * bpm) / 600) / 100, n.staff])

// --- Parsing ------------------------------------------------------------------------------------------------------

describe('parseMidi', () => {
  it('reads a format 0 file with running status, a velocity-0 release and the meta events', () => {
    const body = [
      0x00, 0xff, 0x03, 0x05, ...text('Etude'),
      0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, // 500000 us: 120 bpm
      0x00, 0xff, 0x58, 0x04, 0x03, 0x02, 0x18, 0x08, // 3/4
      0x00, 0xff, 0x59, 0x02, 0xfe, 0x01, // two flats, minor
      0x00, 0xc0, 0x05, // program 6 on channel 1
      0x00, 0x90, 0x3c, 0x40, // C4 on
      0x00, 0x40, 0x40, // running status: E4 on
      0x83, 0x60, 0x3c, 0x00, // 480 ticks later: C4 off by velocity 0
      0x00, 0x40, 0x00, // E4 off
      0x00, 0xb0, 0x40, 0x7f, // pedal down
      0x60, 0x40, 0x00, // running status: pedal up after 96 ticks
      0x00, 0xff, 0x2f, 0x00,
    ]
    const midi = parseMidi(smf(0, 480, [body]))
    expect(midi.format).toBe(0)
    expect(midi.ppq).toBe(480)
    expect(midi.tracks[0].name).toBe('Etude')
    expect(midi.tempos).toEqual([{ tick: 0, usPerQuarter: 500000 }])
    expect(midi.meters).toEqual([{ tick: 0, count: 3, unit: 4 }])
    expect(midi.keys).toEqual([{ tick: 0, fifths: -2, minor: true }])
    expect(midi.programs).toEqual([{ tick: 0, track: 0, channel: 0, program: 5 }])
    expect(midi.notes.map((n) => [n.pitch, n.on, n.off, n.velocity])).toEqual([[60, 0, 480, 64], [64, 0, 480, 64]])
    expect(midi.pedal.map((p) => [p.tick, p.down])).toEqual([[480, true], [576, false]])
    expect(midi.end).toBe(576)
  })

  it('reads a format 1 file: tracks, channels, tempo and meter changes, and drums kept apart by channel', () => {
    const file = song(
      [trackName('Prelude'), tempo(0, 90), meter(0, 4, 4), tempo(4, 60), meter(4, 6, 8)],
      [
        [trackName('Right'), ...notes([[72, 0, 1], [74, 1, 1]])],
        [trackName('Drums'), ...notes([[36, 0, 0.5]], 9)],
      ],
      96,
    )
    const midi = parseMidi(file.buffer as ArrayBuffer)
    expect(midi.format).toBe(1)
    expect(midi.tracks.map((t) => [t.name, t.notes])).toEqual([['Prelude', 0], ['Right', 2], ['Drums', 1]])
    expect(midi.tempos.map((t) => [t.tick, Math.round(60e6 / t.usPerQuarter)])).toEqual([[0, 90], [384, 60]])
    expect(midi.meters).toEqual([{ tick: 0, count: 4, unit: 4 }, { tick: 384, count: 6, unit: 8 }])
    expect(midi.notes.map((n) => [n.track, n.channel, n.pitch, n.on, n.off])).toEqual([
      [2, 9, 36, 0, 48],
      [1, 0, 72, 0, 96],
      [1, 0, 74, 96, 192],
    ])
  })

  it('ends a note struck again before its release, and releases what is held at the end of a track', () => {
    const body = [0, 0x90, 60, 90, 0x60, 60, 70, 0x60, 0x80, 60, 0, 0x60, 0x90, 62, 80, 0x60, 0xff, 0x2f, 0]
    const midi = parseMidi(smf(0, 96, [body]))
    expect(midi.notes.map((n) => [n.pitch, n.on, n.off, n.velocity])).toEqual([[60, 0, 96, 90], [60, 96, 192, 70], [62, 288, 384, 80]])
  })

  it('survives a track cut short and skips chunks it does not know', () => {
    const cut = [0, 0x90, 60, 90, 0x60, 0x80, 60] // the release's last byte is missing
    const odd = smf(0, 96, [cut])
    const withJunk = new Uint8Array([...odd, ...chunk('XFIH', [1, 2, 3])])
    const midi = parseMidi(withJunk)
    expect(midi.notes).toHaveLength(1)
    expect(midi.notes[0].off).toBe(96)
  })

  it('reads RIFF-wrapped files and SMPTE timing, and refuses what is not MIDI', () => {
    const inner = smf(0, 96, [[0, 0x90, 60, 90, 0x60, 0x80, 60, 0, 0, 0xff, 0x2f, 0]])
    const le = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]
    const riff = new Uint8Array([...text('RIFF'), ...le(inner.length + 12), ...text('RMID'), ...text('data'), ...le(inner.length), ...inner])
    expect(isMidi(riff)).toBe(true)
    expect(parseMidi(riff).notes).toHaveLength(1)

    // 25 frames a second, 40 ticks a frame: 1000 ticks a second, so 500 a quarter at 120 bpm.
    const smpte = new Uint8Array([...chunk('MThd', [0, 0, 0, 1, 0xe7, 40]), ...chunk('MTrk', [0, 0xff, 0x2f, 0])])
    expect(parseMidi(smpte).ppq).toBe(500)

    const xml = new TextEncoder().encode('<?xml version="1.0"?><score-partwise/>')
    expect(isMidi(xml)).toBe(false)
    expect(() => parseMidi(xml)).toThrow(MidiError)
    expect(() => parseMidi(xml)).toThrow('it is not a standard MIDI file')
  })
})

// --- Grid ---------------------------------------------------------------------------------------------------------

describe('grid', () => {
  it('chooses the coarsest grid that fits the onsets of a quarter', () => {
    expect(chooseGrid([0, 0.5], [3, 6], 'straight')).toBe(2)
    expect(chooseGrid([0, 0.25, 0.5, 0.75], [3, 6], 'straight')).toBe(4)
    expect(chooseGrid([0, 0.75], [3, 6], 'straight')).toBe(4)
    expect(chooseGrid([0, 0.125, 0.25, 0.375], [3, 6], 'straight')).toBe(8)
    expect(chooseGrid([0, 1 / 3, 2 / 3], [3, 6], 'straight')).toBe(3)
    expect(chooseGrid([0, 2 / 3], [3, 6], 'straight')).toBe(3)
    expect(chooseGrid([0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6], [3, 6], 'straight')).toBe(6)
    // Triplets only where the meter allows them.
    expect(chooseGrid([0, 1 / 3, 2 / 3], [], 'straight')).not.toBe(3)
  })

  it('reads played timing onto the grid', () => {
    expect(chooseGrid([0.03, 0.47], [3, 6], 'straight')).toBe(2)
    expect(chooseGrid([0.02, 0.27, 0.49, 0.77], [3, 6], 'straight')).toBe(4)
    expect(chooseGrid([0.01, 0.35, 0.69], [3, 6], 'straight')).toBe(3)
    // In a swing feel an even pair stays even, and a loose triplet reads as one.
    expect(chooseGrid([0, 0.5], [3, 6], 'triplet')).toBe(2)
    expect(chooseGrid([0, 0.3, 0.62], [3, 6], 'triplet')).toBe(3)
  })

  it('hears a triplet feel only when most offbeat onsets are on triplets', () => {
    const swing = Array.from({ length: 20 }, (_, i) => (i % 2 ? 2 / 3 : 0))
    expect(feelOf(swing)).toBe('triplet')
    expect(feelOf([...swing.slice(0, 10), ...Array.from({ length: 12 }, () => 0.5)])).toBe('straight')
    expect(feelOf([1 / 3, 2 / 3])).toBe('straight') // too few to tell
  })

  it('lays bars out from the meter changes', () => {
    expect(barsFrom([], 9)).toEqual([0, 4, 8].map((start) => ({ start, length: 4, count: 4, unit: 4 })))
    const bars = barsFrom([{ q: 0, count: 3, unit: 4 }, { q: 6, count: 6, unit: 8 }, { q: 10, count: 2, unit: 4 }], 12)
    expect(bars.map((b) => [b.start, b.length, `${b.count}/${b.unit}`])).toEqual([
      [0, 3, '3/4'], [3, 3, '3/4'], [6, 3, '6/8'], [9, 1, '6/8'], [10, 2, '2/4'],
    ])
    // A change a little off the barline lands on it.
    expect(barsFrom([{ q: 3.95, count: 3, unit: 4 }], 7).map((b) => b.length)).toEqual([4, 3])
  })
})

// --- Staves and voices --------------------------------------------------------------------------------------------

describe('hands', () => {
  const n = (pitch: number, q: number, length = 1) => ({ pitch, start: q * 4, end: (q + length) * 4 })

  it('keeps a run in the right hand when it dips below middle C', () => {
    const run = [72, 71, 69, 67, 65, 64, 62, 60, 59, 57, 55, 57, 59, 60, 62, 64].map((p, i) => n(p, i * 0.5, 0.5))
    const bass = [0, 2, 4, 6].map((q) => n(43, q, 2))
    const all = [...run, ...bass].sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    const staves = splitHands(all, 4)
    expect(all.filter((_, i) => staves[i] === 1).map((x) => x.pitch)).toEqual(run.map((x) => x.pitch))
  })

  it('keeps a left-hand arpeggio in the left hand as it climbs', () => {
    const arpeggio = [36, 43, 48, 52, 55, 60, 64].map((p, i) => n(p, i * 0.5, 0.5))
    const melody = [n(79, 0, 2), n(77, 2, 2)]
    const all = [...arpeggio, ...melody].sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    const staves = splitHands(all, 4)
    expect(all.filter((_, i) => staves[i] === 2).map((x) => x.pitch)).toEqual(arpeggio.map((x) => x.pitch))
  })

  it('splits chords between the hands where they are far apart, and starts at middle C', () => {
    const chord = [36, 43, 48, 64, 67, 72].map((p) => n(p, 0))
    expect(splitHands(chord, 4)).toEqual([2, 2, 2, 1, 1, 1])
    expect(splitHands([n(60, 0)], 4)).toEqual([1])
    expect(splitHands([n(55, 0)], 4)).toEqual([2])
  })

  it('uses two tracks as the hands when they look like hands', () => {
    const right = [72, 74, 76, 77].map((p, i) => ({ pitch: p, start: i, stream: 1 }))
    const left = [48, 43, 48, 43].map((p, i) => ({ pitch: p, start: i, stream: 2 }))
    expect(handStreams([...right, ...left])).toEqual(new Map([[1, 1], [2, 2]]))
    // Named hands win over pitch, even when the left hand is the higher.
    const names = new Map([[1, 'Piano LH'], [2, 'Piano RH']])
    expect(handStreams([...right, ...left], names)).toEqual(new Map([[2, 1], [1, 2]]))
    // A track with both hands' chords in it is not a hand.
    const wide = [0, 1, 2, 3].flatMap((i) => [{ pitch: 40, start: i, stream: 1 }, { pitch: 72, start: i, stream: 1 }])
    expect(handStreams([...wide, ...[84, 86].map((p, i) => ({ pitch: p, start: i, stream: 2 }))])).toBeNull()
    expect(handStreams(right)).toBeNull()
  })
})

describe('voices', () => {
  const n = (pitch: number, q: number, length: number) => ({ pitch, start: q * 4, end: (q + length) * 4 })
  const sorted = <T extends { start: number; pitch: number }>(xs: T[]) => xs.sort((a, b) => a.start - b.start || a.pitch - b.pitch)

  it('gives a held bass its own voice under moving notes', () => {
    const ns = sorted([n(48, 0, 2), n(64, 0, 0.5), n(67, 0.5, 0.5), n(64, 1, 0.5), n(67, 1.5, 0.5), n(48, 2, 1), n(64, 3, 1)])
    const v = voicesFor(ns, 4)
    expect(ns.map((x, i) => [x.pitch, x.start, v.end[i], v.voice[i]])).toEqual([
      [48, 0, 8, 2], [64, 0, 2, 1], [67, 2, 4, 1], [64, 4, 6, 1], [67, 6, 8, 1], [48, 8, 12, 1], [64, 12, 16, 1],
    ])
    expect(v.spans).toEqual([[0, 8]])
  })

  it('keeps a held top note above as the upper voice', () => {
    const ns = sorted([n(76, 0, 2), n(60, 0, 0.5), n(64, 0.5, 0.5), n(67, 1, 0.5), n(64, 1.5, 0.5)])
    const v = voicesFor(ns, 4)
    expect(ns.map((x, i) => [x.pitch, v.voice[i], v.end[i]])).toEqual([[60, 2, 2], [76, 1, 8], [64, 2, 4], [67, 2, 6], [64, 2, 8]])
  })

  it('shortens a held note that the moving notes cross, and closes small gaps', () => {
    const ns = sorted([n(64, 0, 2), n(60, 0.5, 0.5), n(67, 1, 0.5), n(62, 2, 0.75), n(64, 3, 0.5)])
    const v = voicesFor(ns, 4)
    expect(v.voice.every((x) => x === 1)).toBe(true)
    // 64 runs to the next note; 67 keeps its rest (an eighth then an eighth's silence); 62, three sixteenths,
    // closes its gap; 64 at the end keeps its length.
    expect(ns.map((_, i) => v.end[i])).toEqual([2, 4, 6, 12, 14])
  })
})

describe('pedal marks', () => {
  it('marks presses, changes and releases, and releases at the end', () => {
    expect(pedalMarks([{ at: 0, down: true }, { at: 8, down: false }, { at: 8, down: true }, { at: 12, down: false }, { at: 14, down: true }], 16)).toEqual([
      { at: 0, type: 'start' }, { at: 8, type: 'change' }, { at: 12, type: 'stop' }, { at: 14, type: 'start' }, { at: 16, type: 'stop' },
    ])
    // A press and release at one point is nothing; moves after the end are dropped.
    expect(pedalMarks([{ at: 4, down: true }, { at: 4, down: false }, { at: 20, down: true }], 16)).toEqual([])
  })
})

describe('key and spelling', () => {
  const spelt = (pitch: number, fifths: number, minor = false) => {
    const s = spellPitch(pitch, { fifths, minor })
    return `${s.step}${s.alter > 0 ? '#'.repeat(s.alter) : 'b'.repeat(-s.alter)}${s.octave}`
  }

  it('spells pitches for the key', () => {
    expect([60, 61, 63, 66, 68, 70, 71].map((p) => spelt(p, 0))).toEqual(['C4', 'C#4', 'Eb4', 'F#4', 'Ab4', 'Bb4', 'B4'])
    expect(spelt(68, 0, true)).toBe('G#4') // A minor's leading note
    expect(spelt(61, -1, true)).toBe('C#4') // D minor's leading note
    expect(spelt(70, -1)).toBe('Bb4')
    expect(spelt(65, 6)).toBe('E#4')
    expect(spelt(71, -6)).toBe('Cb5')
    expect(spelt(60, 7)).toBe('B#3')
  })

  it('estimates the key from how long each pitch class sounds', () => {
    const weigh = (pitches: number[]) => {
      const w = new Array(12).fill(0)
      for (const p of pitches) w[p % 12]++
      return w
    }
    expect(estimateKey(weigh([67, 69, 71, 72, 74, 76, 78, 79, 67, 71, 74, 67]))).toEqual({ fifths: 1, minor: false })
    expect(estimateKey(weigh([62, 64, 65, 67, 69, 70, 61, 62, 62, 65, 69, 57, 69, 62]))).toEqual({ fifths: -1, minor: true })
    expect(estimateKey(weigh([63, 65, 67, 68, 70, 72, 74, 75, 63, 67, 70, 63]))).toEqual({ fifths: -3, minor: false })
  })
})

// --- Converting ---------------------------------------------------------------------------------------------------

/** Every voice of every bar fills the bar exactly. */
/** Every voice of every staff of every part fills each bar exactly. */
function checkBars(xml: string, arr: Arrangement) {
  const parts = [...xml.matchAll(/<part id="P(\d+)">([\s\S]*?)<\/part>/g)]
  expect(parts).toHaveLength(arr.parts.length)
  parts.forEach(([, number, body]) => {
    const part = arr.parts[Number(number) - 1]
    const measures = [...body.matchAll(/<measure number="(\d+)"[^>]*>([\s\S]*?)<\/measure>/g)]
    expect(measures).toHaveLength(arr.bars.length)
    measures.forEach(([, , bar], i) => {
      const sums = new Map<string, number>()
      for (const m of bar.replace(/<backup>[\s\S]*?<\/backup>/g, '').matchAll(/<(note|forward)>([\s\S]*?)<\/\1>/g)) {
        if (m[2].includes('<chord/>') || !m[2].includes('<voice>')) continue // a pedal mark's step forward
        const key = /<staff>(\d)<\/staff>/.exec(m[2])![1] + '/' + /<voice>(\d)<\/voice>/.exec(m[2])![1]
        sums.set(key, (sums.get(key) ?? 0) + Number(/<duration>(\d+)<\/duration>/.exec(m[2])![1]))
      }
      for (const total of sums.values()) expect(total, `${part.name}, bar ${i + 1}`).toBe(arr.bars[i].length)
      expect(sums.has('1/1') && (part.staves === 1 || sums.has('2/5')), `${part.name}, bar ${i + 1}`).toBe(true)
    })
  })
}

describe('midiToMusicXml', () => {
  it('quantises played timing, closes small gaps and trims overlaps', () => {
    const jitter = [0.02, -0.03, 0.04, -0.01, 0.03, -0.02, 0.01, -0.04]
    const melody = [60, 62, 64, 65, 67, 65, 64, 62].map((p, i): [number, number, number] => [p + 12, i * 0.5 + jitter[i], 0.42 + jitter[(i + 3) % 8]])
    const arr = arrangeMidi(parseMidi(song([tempo(0, 100)], [notes(melody)])), 'scale.mid')
    expect(arr.divisions % 2).toBe(0)
    const d = arr.divisions
    expect(arr.parts[0].notes.map((n) => [n.pitch, n.start / d, n.end / d])).toEqual(melody.map(([p], i) => [p, i * 0.5, i * 0.5 + 0.5]))
    expect(arr.bars).toHaveLength(1)
    expect(arr.bars[0].tempo).toBe(100)
  })

  it('drops empty bars before the first note and drums, and names the piece', () => {
    const file = song([trackName('Lullaby'), meter(0, 3, 4)], [[trackName('Piano'), ...notes([[72, 6, 3]])], notes([[36, 0, 1]], 9)])
    const arr = arrangeMidi(parseMidi(file), 'x.mid')
    expect(arr.title).toBe('Lullaby')
    expect(arr.parts.map((p) => p.notes.map((n) => [n.pitch, n.start]))).toEqual([[[72, 0]]])
    expect(arr.bars.map((b) => [b.count, b.unit])).toEqual([[3, 4]])
    // A generic name gives way to the file's.
    expect(arrangeMidi(parseMidi(song([trackName('Track 1')], [notes([[72, 0, 1]])])), 'C:\\music\\Air on G.mid').title).toBe('Air on G')
    expect(() => midiToMusicXml(song([], [notes([[36, 0, 1]], 9)]))).toThrow('it has only drums, no notes to read')
    expect(() => midiToMusicXml(song([], [[trackName('Empty')]]))).toThrow('it has no notes')
  })

  it('finds a pickup the file starts straight into, and leaves a tune that ends mid-bar alone', async () => {
    // Happy Birthday in 3/4, written with no bar for the pickup: the file's bars are a beat out.
    const tune: Array<[number, number, number]> = [
      [67, 0, 0.75], [67, 0.75, 0.25], [69, 1, 1], [67, 2, 1], [72, 3, 1], [71, 4, 2],
      [67, 6, 0.75], [67, 6.75, 0.25], [69, 7, 1], [67, 8, 1], [74, 9, 1], [72, 10, 2],
      [67, 12, 0.75], [67, 12.75, 0.25], [79, 13, 1], [76, 14, 1], [72, 15, 1], [71, 16, 1], [69, 17, 1],
      [77, 18, 0.75], [77, 18.75, 0.25], [76, 19, 1], [72, 20, 1], [74, 21, 1], [72, 22, 3],
    ]
    const bass: Array<[number, number, number]> = [[48, 1, 3], [43, 4, 3], [43, 7, 3], [48, 10, 3], [48, 13, 3], [53, 16, 3], [48, 19, 1], [43, 20, 2], [48, 22, 3]]
    const arr = arrangeMidi(parseMidi(song([meter(0, 3, 4)], [notes(tune), notes(bass)])))
    expect(arr.bars[0]).toMatchObject({ pickup: true, length: arr.divisions })
    expect(arr.bars.slice(1).every((b) => !b.pickup && b.length === 3 * arr.divisions)).toBe(true)
    const xml = arrangementToMusicXml(arr)
    checkBars(xml, arr)
    expect(xml).toContain('<measure number="0" implicit="yes">')
    const score = buildScore(await verovio(xml))
    expect(score.measures.map((m) => m.label).slice(0, 3)).toEqual(['0', '1', '2'])
    expect(score.beats.slice(0, 2).map((b) => [b.number, b.downbeat])).toEqual([[3, false], [1, true]])

    // Twinkle ends on beat 3 of its bar but starts on a downbeat: no pickup.
    const twinkle = [60, 60, 67, 67, 69, 69, 67, 0, 65, 65, 64, 64, 62, 62, 60].map((p, i): [number, number, number] => [p, i, p === 67 && i === 6 ? 2 : 1]).filter(([p]) => p)
    const plain = arrangeMidi(parseMidi(song([], [notes([...twinkle, ...twinkle.map(([p, q, l]): [number, number, number] => [p, q + 16, l])])])))
    expect(plain.bars.some((b) => b.pickup)).toBe(false)
  })

  it('writes triplets where the file has them and straight notes elsewhere', () => {
    const file = song([], [notes([[72, 0, 1 / 3], [74, 1 / 3, 1 / 3], [76, 2 / 3, 1 / 3], [77, 1, 0.5], [79, 1.5, 0.5], [77, 2, 2]])])
    const arr = arrangeMidi(parseMidi(file))
    expect(arr.parts[0].slots[1].slice(0, 2).map((s) => s.grid)).toEqual([3, 2])
    const xml = arrangementToMusicXml(arr)
    checkBars(xml, arr)
    expect(xml.match(/<tuplet type="start"\/>/g)).toHaveLength(1)
    expect(xml.match(/<time-modification>/g)).toHaveLength(3)
  })

  it('takes the key from the file, or estimates it when the file only says C major', () => {
    const gMajor = notes([[67, 0, 1], [71, 1, 1], [74, 2, 1], [78, 3, 1], [79, 4, 2], [66, 6, 1], [67, 7, 1]])
    expect(arrangeMidi(parseMidi(song([keySig(0, 1)], [gMajor]))).bars[0].key).toEqual({ fifths: 1, minor: false })
    expect(arrangeMidi(parseMidi(song([keySig(0, 0)], [gMajor]))).bars[0].key).toEqual({ fifths: 1, minor: false })
    expect(arrangeMidi(parseMidi(song([], [gMajor]))).bars[0].key).toEqual({ fifths: 1, minor: false })
    // A signature of flats is trusted even if the notes say otherwise.
    expect(arrangeMidi(parseMidi(song([keySig(0, -2, true)], [gMajor]))).bars[0].key).toEqual({ fifths: -2, minor: true })
    // One sharp marked major, but the notes are E minor: its leading note is spelled D sharp, not E flat.
    const eMinor = notes([[64, 0, 1], [67, 1, 1], [71, 2, 1], [64, 3, 1], [63, 4, 1], [66, 5, 1], [71, 6, 1], [63, 7, 1], [64, 8, 2], [59, 10, 1], [64, 11, 1]])
    const arr = arrangeMidi(parseMidi(song([keySig(0, 1)], [eMinor])))
    expect(arr.bars[0].key).toEqual({ fifths: 1, minor: true })
    expect(arrangementToMusicXml(arr)).toContain('<step>D</step><alter>1</alter>')
  })

  it('shows accidentals once a bar, and again after the barline', () => {
    // F major: B natural, B again, F sharp tied over the barline, F sharp again, B flat (the key's), B natural.
    const xml = midiToMusicXml(song([keySig(0, -1)], [notes([[72, 0, 1], [71, 1, 1], [71, 2, 1], [66, 3, 2], [66, 5, 1], [70, 6, 1], [71, 7, 1]])]))
    expect([...xml.matchAll(/<accidental>(\w+)<\/accidental>/g)].map((m) => m[1])).toEqual(['natural', 'sharp', 'sharp', 'natural'])
  })

  it('ties notes over beats and barlines and rests to show the beat', () => {
    // 4/4: rest, a note on the off-beat held over beat 2 and the barline into the next bar.
    const arr = arrangeMidi(parseMidi(song([], [notes([[72, 0, 0.5], [74, 1.5, 3.5], [72, 6, 2]])])))
    const xml = arrangementToMusicXml(arr)
    checkBars(xml, arr)
    const upper = [...xml.matchAll(/<note>(?:(?!<\/note>)[\s\S])*?<staff>1<\/staff>(?:(?!<\/note>)[\s\S])*?<\/note>/g)].map((m) => {
      const s = m[0]
      const what = /<step>(\w)<\/step>/.exec(s)?.[1] ?? 'r'
      return what + (/<type>(\w+)<\/type>/.exec(s)?.[1] ?? 'bar') + (s.includes('<dot/>') ? '.' : '') + (s.includes('<tie type="start"/>') ? '~' : '')
    })
    expect(upper).toEqual(['Ceighth', 'reighth', 'reighth', 'Deighth~', 'Dhalf~', 'Dquarter', 'rquarter', 'Chalf'])
  })

  it('splits the hands of a single-track file and keeps a two-track file as written', async () => {
    const both = notes([[72, 0, 1], [48, 0, 2], [74, 1, 1], [76, 2, 1], [43, 2, 2], [77, 3, 1]])
    const one = arrangeMidi(parseMidi(smf(0, 480, [track(both, 480)])))
    expect(one.parts[0].notes.map((n) => [n.pitch, n.staff])).toEqual([[48, 2], [72, 1], [74, 1], [43, 2], [76, 1], [77, 1]])
    // Two tracks that are the hands, even where the right hand goes low.
    const two = arrangeMidi(parseMidi(song([], [[trackName('RH'), ...notes([[72, 0, 1], [55, 1, 1]])], [trackName('LH'), ...notes([[48, 0, 2]])]])))
    expect(two.parts[0].notes.map((n) => [n.pitch, n.staff])).toEqual([[48, 2], [72, 1], [55, 1]])
  })

  it('handles meters, odd lengths and a random piece without losing time', () => {
    let seed = 7
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (const [count, unit] of [[4, 4], [3, 4], [6, 8], [5, 8], [2, 2], [12, 8], [7, 4]]) {
      const list: Array<[number, number, number]> = []
      for (let i = 0; i < 80; i++) {
        const q = Math.round(random() * 48 * 6) / 6 + (random() - 0.5) * 0.06
        list.push([36 + Math.floor(random() * 50), Math.max(0, q), 0.1 + random() * 3])
      }
      const file = song([meter(0, count, unit), tempo(0, 72)], [notes(list), [pedal(1, true), pedal(5.02, false), pedal(5.06, true), pedal(30, false)]])
      const arr = arrangeMidi(parseMidi(file))
      const xml = arrangementToMusicXml(arr)
      checkBars(xml, arr)
      expect(arr.bars.every((b) => b.count === count && b.unit === unit)).toBe(true)
      expect(arr.parts[0].pedal.map((p) => p.type)).toEqual(['start', 'change', 'stop'])
    }
  })
})

describe('MIDI parts', () => {
  // A quartet: piano hands on two tracks, a violin, a cello on a track with a generic name, and drums.
  const quartet = () => song([trackName('Evening'), meter(0, 4, 4), tempo(0, 96)], [
    [trackName('Piano RH'), program(0, 0), ...notes([[72, 0, 1], [74, 1, 1], [76, 2, 2], [77, 4, 4]])],
    [trackName('Piano LH'), program(0, 0, 1), ...notes([[48, 0, 4], [43, 4, 4]], 1), pedal(0, true, 1), pedal(7.9, false, 1)],
    [trackName('Violin'), program(0, 40, 2), ...notes([[79, 0, 2], [81, 2, 2], [83, 4, 4]], 2)],
    [trackName('Track 4'), program(0, 42, 3), ...notes([[48, 0, 2], [50, 2, 2], [43, 4, 4]], 3)],
    notes([[36, 0, 1], [38, 1, 1]], 9),
  ])

  it('makes the pianos one part on a grand staff and every other instrument a part of its own', () => {
    const arr = arrangeMidi(parseMidi(quartet()), 'evening.mid')
    expect(arr.parts.map((p) => [p.name, p.program, p.staves, p.clefs[1]])).toEqual([
      ['Piano', 0, 2, 'G'],
      ['Violin', 40, 1, 'G'],
      // A generic track name gives way to the instrument's.
      ['Cello', 42, 1, 'F'],
    ])
    const [piano, violin, cello] = arr.parts
    const d = arr.divisions
    expect(piano.notes.map((n) => [n.pitch, n.staff])).toEqual([[48, 2], [72, 1], [74, 1], [76, 1], [43, 2], [77, 1]])
    expect(piano.pedal.map((p) => [p.type, p.at / d])).toEqual([['start', 0], ['stop', 8]])
    expect(violin.notes.map((n) => [n.pitch, n.start / d, n.end / d, n.staff])).toEqual([[79, 0, 2, 1], [81, 2, 4, 1], [83, 4, 8, 1]])
    expect(violin.pedal).toEqual([])
    expect(cello.notes.map((n) => n.pitch)).toEqual([48, 50, 43])
    expect(arr.bars).toHaveLength(2)

    const xml = arrangementToMusicXml(arr)
    checkBars(xml, arr)
    expect([...xml.matchAll(/<part-name>([^<]*)<\/part-name>/g)].map((m) => m[1])).toEqual(['Piano', 'Violin', 'Cello'])
    expect([...xml.matchAll(/<midi-channel>(\d+)<\/midi-channel><midi-program>(\d+)<\/midi-program>/g)].map((m) => [m[1], m[2]]))
      .toEqual([['1', '1'], ['2', '41'], ['3', '43']])
    // The tempo is marked once, in the first part.
    expect(xml.match(/<metronome>/g)).toHaveLength(1)
  })

  it('names the parts of a one-track file by their sounds, and gives a keyboard or a wide part a grand staff', () => {
    const file = smf(0, 480, [track([
      trackName('My Song'),
      program(0, 73), program(0, 19, 1), program(0, 48, 2),
      ...notes([[84, 0, 1], [86, 1, 1], [88, 2, 2]]),
      ...notes([[60, 0, 4], [36, 0, 4]], 1),
      ...notes([[40, 0, 1], [76, 1, 1], [43, 2, 1], [79, 3, 1]], 2),
    ], 480)])
    const arr = arrangeMidi(parseMidi(file))
    expect(arr.parts.map((p) => [p.name, p.program, p.staves])).toEqual([['Flute', 73, 1], ['Church Organ', 19, 2], ['Strings', 48, 2]])
    checkBars(arrangementToMusicXml(arr), arr)
  })

  it('keeps a file without programs, or with only pianos, as one piano part', () => {
    const plain = arrangeMidi(parseMidi(song([], [notes([[72, 0, 1]]), notes([[48, 0, 1]], 1)])))
    expect(plain.parts.map((p) => [p.name, p.program, p.staves])).toEqual([['Piano', 0, 2]])
    const pianos = arrangeMidi(parseMidi(song([], [[program(0, 1), ...notes([[72, 0, 1]])], [program(0, 0, 1), ...notes([[48, 0, 1]], 1)]])))
    expect(pianos.parts).toHaveLength(1)
  })

  it('leaves out a channel that doubles another, even a little late, and numbers parts with the same name', () => {
    const line: Array<[number, number, number]> = [[60, 0, 1], [62, 1, 1], [64, 2, 1], [65, 3, 1], [67, 4, 4]]
    const file = smf(0, 480, [track([
      program(0, 48), program(0, 48, 1), program(0, 73, 2), program(0, 73, 3),
      ...notes(line), ...notes(line.map(([p, q, l]): [number, number, number] => [p, q + 0.06, l]), 1),
      ...notes([[84, 0, 2], [86, 2, 2], [88, 4, 4]], 2), ...notes([[76, 0, 4], [77, 4, 4]], 3),
    ], 480)])
    const arr = arrangeMidi(parseMidi(file))
    expect(arr.parts.map((p) => [p.name, p.notes.length])).toEqual([['Strings', 5], ['Flute 1', 3], ['Flute 2', 2]])
    checkBars(arrangementToMusicXml(arr), arr)
  })

  it('folds the smallest parts into their nearest past fourteen', () => {
    const tracks: Event[][] = []
    for (let i = 0; i < 16; i++) {
      const channel = i < 9 ? i : i + 1
      if (channel > 15) break
      tracks.push([program(0, 40 + i * 4, channel), ...notes(Array.from({ length: i + 1 }, (_, k): [number, number, number] => [60 + i, k, 1]), channel)])
    }
    const arr = arrangeMidi(parseMidi(song([], tracks)))
    expect(arr.parts).toHaveLength(14)
    expect(arr.parts.reduce((n, p) => n + p.notes.length, 0)).toBe(tracks.reduce((n, t) => n + t.length / 2 - 0.5, 0))
    checkBars(arrangementToMusicXml(arr), arr)
  })

  it('reads back as a score with a part for each instrument', async () => {
    const score = buildScore(await verovio(midiToMusicXml(quartet(), 'evening.mid')))
    expect(score.parts.map((p) => [p.name, p.program, p.staves.length])).toEqual([['Piano', 0, 2], ['Violin', 40, 1], ['Cello', 42, 1]])
    expect(score.bpm).toBe(96)
    const byPart = (index: number) => score.notes.filter((n) => score.parts[index].staves.includes(n.staff)).map((n) => n.pitch)
    expect(byPart(1)).toEqual([79, 81, 83])
    expect(byPart(2)).toEqual([48, 50, 43])
  })
})

describe('midiToMusicXml in Verovio', () => {
  it('reads back the notes, bars, tempo, pedal and title', async () => {
    const file = song(
      [trackName('Little Waltz'), tempo(0, 90), meter(0, 3, 4), keySig(0, 1)],
      [
        [trackName('Piano right'), ...notes([[71, 0, 1], [74, 1, 1], [78, 2, 1], [79, 3, 1.5], [78, 4.5, 0.5], [76, 5, 1], [74, 6, 3]])],
        [trackName('Piano left'), ...notes([[43, 0, 3], [50, 3, 3], [55, 6, 3]]), pedal(0, true), pedal(2.98, false), pedal(3.02, true), pedal(8.5, false)],
      ],
    )
    const xml = midiToMusicXml(file, 'waltz.mid')
    const tk = await verovio(xml)
    const score = buildScore(tk)
    expect(score.parts).toEqual([{ index: 0, name: 'Piano', staves: [1, 2], program: 0 }])
    expect(score.bpm).toBe(90)
    expect(score.measures.map((m) => `${m.meter.count}/${m.meter.unit}`)).toEqual(['3/4', '3/4', '3/4'])
    expect(played(score, 90)).toEqual([
      [43, 0, 3, 2], [71, 0, 1, 1], [74, 1, 1, 1], [78, 2, 1, 1], [50, 3, 3, 2], [79, 3, 1.5, 1], [78, 4.5, 0.5, 1],
      [76, 5, 1, 1], [55, 6, 3, 2], [74, 6, 3, 1],
    ])
    // Press at the start, change at bar 2, release where it was let go, on the half beat (Verovio draws a release a
    // tenth of a beat early).
    expect(score.pedal.map((s) => [Math.round((s.onMs * 90) / 600) / 100, Math.round((s.offMs * 90) / 600) / 100])).toEqual([[0, 3], [3, 8.4]])
    expect(xml.match(/<pedal type="(\w+)"/g)).toEqual(['<pedal type="start"', '<pedal type="change"', '<pedal type="stop"'])
    expect(readHeader(tk.getMEI()).title).toBe('Little Waltz')
    // G major: the F sharps come from the key signature, so no accidentals are drawn.
    expect(xml).not.toContain('<accidental>')
    expect(tk.getMEI()).toMatch(/<keySig [^>]*sig="1s"/)
  })

  it('plays tempo changes bar by bar and follows a change of meter', async () => {
    const file = song(
      [tempo(0, 120), meter(0, 2, 4), tempo(4, 60), meter(4, 6, 8)],
      [notes([[72, 0, 1], [74, 1, 1], [76, 2, 2], [77, 4, 1.5], [79, 5.5, 1.5]])],
    )
    const score = buildScore(await verovio(midiToMusicXml(file)))
    // 6/8 is three quarters a bar: both notes fit in it.
    expect(score.measures.map((m) => [`${m.meter.count}/${m.meter.unit}`, m.startMs])).toEqual([['2/4', 0], ['2/4', 1000], ['6/8', 2000]])
    expect(score.notes.map((n) => [n.pitch, n.onMs, n.durMs])).toEqual([[72, 0, 500], [74, 500, 500], [76, 1000, 1000], [77, 2000, 1500], [79, 3500, 1500]])
  })

  it('writes triplets and a second voice that Verovio times correctly', async () => {
    const file = song([tempo(0, 60)], [
      [trackName('RH'), ...notes([[72, 0, 1 / 3], [74, 1 / 3, 1 / 3], [76, 2 / 3, 1 / 3], [77, 1, 1], [79, 2, 2]])],
      [trackName('LH'), ...notes([[36, 0, 4], [55, 0, 0.5], [52, 0.5, 0.5], [55, 1, 0.5], [52, 1.5, 0.5], [55, 2, 2]])],
    ])
    const tk = await verovio(midiToMusicXml(file))
    const score = buildScore(tk)
    expect(score.notes.map((n) => [n.pitch, n.onMs, n.durMs, n.staff, n.layer])).toEqual([
      [36, 0, 4000, 2, 6], [55, 0, 500, 2, 5], [72, 0, 333, 1, 1], [74, 333, 333, 1, 1], [52, 500, 500, 2, 5],
      [76, 667, 333, 1, 1], [55, 1000, 500, 2, 5], [77, 1000, 1000, 1, 1], [52, 1500, 500, 2, 5],
      [55, 2000, 2000, 2, 5], [79, 2000, 2000, 1, 1],
    ])
    const mei = tk.getMEI()
    expect(mei).toContain('<tuplet')
    expect(mei).toContain('<beam')
  })
})

// Library scores played out as MIDI by Verovio, converted back and compared with the score they came from.
const lib = (f: string) => new URL(`../../library/${f}`, import.meta.url)
describe.skipIf(!existsSync(lib('index.json')))('midiToMusicXml on library pieces', () => {
  async function roundTrip(file: string, jitter = 0) {
    const module = await createVerovioModule()
    const tk = new VerovioToolkit(module)
    tk.setOptions({ xmlIdSeed: 1 })
    tk.loadData(readFileSync(lib(file), 'utf8'))
    const original = buildScore(tk)
    const midi = parseMidi(Uint8Array.from(atob(tk.renderToMIDI()), (c) => c.charCodeAt(0)))
    // Played rather than sequenced: onsets up to a twenty-fifth of a quarter off, releases a tenth.
    let seed = 11
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
    for (const n of midi.notes) {
      n.on = Math.max(0, n.on + Math.round(random() * jitter * midi.ppq))
      n.off = Math.max(n.on + 1, n.off + Math.round(random() * 2.5 * jitter * midi.ppq))
    }
    midi.notes.sort((a, b) => a.on - b.on || a.pitch - b.pitch)
    const arr = arrangeMidi(midi, file)
    const xml = arrangementToMusicXml(arr)
    checkBars(xml, arr)
    const converted = buildScore(await verovio(xml))
    const pool = [...converted.notes]
    let matched = 0
    let sameStaff = 0
    for (const n of original.notes) {
      const i = pool.findIndex((c) => c.pitch === n.pitch && Math.abs(c.onMs - n.onMs) < 20)
      if (i < 0) continue
      matched++
      if ((pool.splice(i, 1)[0].staff === 1) === (n.staff === 1)) sameStaff++
    }
    return { arr, original, converted, matched: matched / original.notes.length, sameStaff: sameStaff / matched }
  }

  it('gives back every note of a prelude with a pickup, on its staff, in the same bars', async () => {
    const r = await roundTrip('opentiles/chopin-prelude-4.musicxml')
    expect(r.matched).toBe(1)
    expect(r.sameStaff).toBe(1)
    expect(r.arr.bars[0].pickup).toBe(true)
    expect(r.converted.measures).toHaveLength(r.original.measures.length)
    expect(r.arr.bars[0].key).toEqual({ fifths: 1, minor: true })
  })

  it('reads the sextuplet run in Für Elise as triplet sixteenths in 3/8', async () => {
    const r = await roundTrip('opentiles/fur-elise-complete.musicxml')
    expect(r.matched).toBe(1)
    expect(r.arr.parts[0].slots[1].some((s) => s.grid === 6)).toBe(true)
  })

  it('recovers the written rhythm of an invention played with loose timing', async () => {
    const r = await roundTrip('opentiles/bach-invention-13.musicxml', 0.04)
    expect(r.matched).toBeGreaterThan(0.99)
    expect(r.converted.measures).toHaveLength(r.original.measures.length)
  })
})
