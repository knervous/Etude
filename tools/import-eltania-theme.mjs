// Imports the Eltania theme as a solo piano piece: every part of the REAPER project (the piano, and the leads the
// same performance was split into for atmosphere) played back as REAPER plays it, merged into one piano, and
// written out by Étude's own MIDI arranger (hands, voices, spelling and pedal marks).
//
//   node tools/import-eltania-theme.mjs [path to the eltania repo] [--dry]
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServer } from 'vite'

const args = process.argv.slice(2)
const dry = args.includes('--dry')
const root = resolve(import.meta.dirname, '..')
const eltania = resolve(args.find((a) => !a.startsWith('--')) ?? join(root, '..', 'eltania'))
// The mix the game plays (client/public/world/music/eltania-theme.mp3) is this project's render.
const source = join(eltania, 'audio/music/projects/EltaniaTheme/EltaniaTheme-clean3.rpp')
const library = join(root, 'library')
const entry = {
  id: 'eltania/eltania-theme',
  title: 'Eltania Theme',
  composer: 'Paul Johnson / knervous',
  composerUrl: 'https://github.com/knervous',
  died: null,
  difficulty: null,
  source: 'Eltania soundtrack',
  sourceUrl: 'https://eltania.com',
  credit: 'Practice transcription for solo piano from the Eltania theme, all of its parts played as piano',
  licence: 'All rights reserved',
  file: 'eltania/eltania-theme.musicxml',
}

// ---- The project as a tree of chunks ----
const rpp = readFileSync(source, 'utf8')
const [, bpm, count, unit] = rpp.match(/^\s*TEMPO ([\d.]+) (\d+) (\d+)/m) ?? []
if (!bpm) throw new Error('No project tempo.')
const tempoEnvelope = /<TEMPOENVEX\r?\n([\s\S]*?)\r?\n\s*>/.exec(rpp)?.[1] ?? ''
if (/^\s*PT /m.test(tempoEnvelope)) throw new Error('The project changes tempo: this import assumes one tempo.')
const tempo = Number(bpm)
const PPQ = 960
const secondsPerQuarter = 60 / tempo

const tracks = []
let track = null
let item = null
const stack = []
for (const raw of rpp.split(/\r?\n/)) {
  const line = raw.trim()
  if (line.startsWith('<')) {
    const tag = line.slice(1).split(' ')[0]
    stack.push(tag)
    if (tag === 'TRACK') tracks.push((track = { name: '', muted: false, items: [] }))
    else if (tag === 'ITEM') item = { position: 0, length: 0, muted: false, loop: false, offset: 0, rate: 1, midi: false, ppq: PPQ, events: [] }
    else if (tag === 'SOURCE' && item) item.midi = line === '<SOURCE MIDI'
    continue
  }
  if (line === '>') {
    if (stack.pop() === 'ITEM' && item) {
      track?.items.push(item)
      item = null
    }
    continue
  }
  const top = stack.at(-1)
  const [key, ...rest] = line.split(/\s+/)
  if (top === 'TRACK' && track) {
    if (key === 'NAME') track.name = line.slice(5).replace(/^"|"$/g, '')
    else if (key === 'MUTESOLO') track.muted = rest[0] === '1'
  } else if (top === 'ITEM' && item) {
    if (key === 'POSITION') item.position = Number(rest[0])
    else if (key === 'LENGTH') item.length = Number(rest[0])
    else if (key === 'MUTE') item.muted = rest[0] === '1'
    else if (key === 'LOOP') item.loop = rest[0] === '1'
    else if (key === 'SOFFS') item.offset = Number(rest[0])
    else if (key === 'PLAYRATE') item.rate = Number(rest[0])
    else if (key === 'TAKE') throw new Error('An item has more than one take.')
  } else if (top === 'SOURCE' && item?.midi) {
    if (key === 'HASDATA') item.ppq = Number(rest[1])
    // Events: E (or e, selected) delta status data1 data2; Em/em are muted events, which do not play.
    const m = /^([Ee])(m?) (\d+) ([0-9a-f]{2}) ([0-9a-f]{2}) ([0-9a-f]{2})/.exec(line)
    if (m) item.events.push({ delta: Number(m[3]), muted: !!m[2], status: parseInt(m[4], 16), a: parseInt(m[5], 16), b: parseInt(m[6], 16) })
  }
}

// ---- Played back as REAPER plays it ----
/** Notes and pedal moves in seconds from the start, per track. */
const played = []
for (const t of tracks) {
  if (t.muted) continue
  for (const it of t.items) {
    if (it.muted || !it.midi) continue
    if (it.rate !== 1) throw new Error(`An item on ${t.name} plays at rate ${it.rate}.`)
    // The source's notes and pedal in seconds from its start, and its length (the last event, the end marker).
    const sourceNotes = []
    const sourcePedal = []
    const held = new Map()
    let tick = 0
    for (const e of it.events) {
      tick += e.delta
      if (e.muted) continue
      const at = (tick / it.ppq) * secondsPerQuarter
      const kind = e.status >> 4
      const channel = e.status & 15
      if (kind === 11 && e.a === 64) sourcePedal.push({ at, down: e.b >= 64 })
      else if (kind === 9 && e.b > 0) held.set(channel * 128 + e.a, { at, velocity: e.b })
      else if (kind === 8 || kind === 9) {
        const on = held.get(channel * 128 + e.a)
        if (!on) continue
        held.delete(channel * 128 + e.a)
        sourceNotes.push({ pitch: e.a, velocity: on.velocity, on: on.at, off: at })
      }
    }
    const sourceLength = (tick / it.ppq) * secondsPerQuarter
    // The item shows the source from `offset` for `length` seconds, from the start again where it loops.
    const passes = it.loop && sourceLength > 0 ? Math.ceil((it.offset + it.length) / sourceLength) : 1
    for (let pass = 0; pass < passes; pass++) {
      const shift = it.position - it.offset + pass * sourceLength
      const from = it.position
      const to = it.position + it.length
      for (const n of sourceNotes) {
        const on = n.on + shift
        // Notes starting before the item's start do not play; notes running past its end stop there.
        if (on < from - 1e-6 || on >= to - 1e-6) continue
        played.push({ track: t.name, pitch: n.pitch, velocity: n.velocity, on, off: Math.min(n.off + shift, to) })
      }
      for (const p of sourcePedal) {
        const at = p.at + shift
        if (at >= from - 1e-6 && at < to - 1e-6) played.push({ track: t.name, pedal: p.down, at })
      }
    }
  }
}

// ---- One piano ----
const ticks = (seconds) => Math.round((seconds / secondsPerQuarter) * PPQ)
const close = PPQ / 8 // a 32nd: the same note doubled on two tracks, a hair apart, is one note
const byPitch = new Map()
for (const n of played) {
  if (n.pitch === undefined) continue
  const list = byPitch.get(n.pitch) ?? []
  list.push({ pitch: n.pitch, velocity: n.velocity, on: ticks(n.on), off: Math.max(ticks(n.on) + 1, ticks(n.off)), tracks: [n.track] })
  byPitch.set(n.pitch, list)
}
const notes = []
let doubled = 0
for (const list of byPitch.values()) {
  list.sort((a, b) => a.on - b.on)
  const kept = []
  for (const n of list) {
    const last = kept.at(-1)
    if (last && n.on - last.on <= close) {
      // The same note on another track (the leads double the melody): one key, held for the longer of them.
      last.off = Math.max(last.off, n.off)
      last.velocity = Math.max(last.velocity, n.velocity)
      last.tracks.push(...n.tracks)
      doubled++
      continue
    }
    // One key cannot sound twice at once: a note ends where the same key is struck again.
    if (last && last.off > n.on) last.off = n.on
    kept.push(n)
  }
  notes.push(...kept)
}
notes.sort((a, b) => a.on - b.on || a.pitch - b.pitch)

// The sustain pedal: the piano track's own (the leads carry copies of the same performance's pedal).
const moves = played.filter((p) => p.pedal !== undefined && p.track === 'piano').sort((a, b) => a.at - b.at)
const pedal = []
for (const p of moves) if (pedal.at(-1)?.down !== p.pedal) pedal.push({ tick: ticks(p.at), track: 0, channel: 0, down: p.pedal })

const end = Math.max(...notes.map((n) => n.off))
const barTicks = (Number(count) * 4 / Number(unit)) * PPQ
const perTrack = {}
for (const n of notes) for (const t of new Set(n.tracks)) perTrack[t] = (perTrack[t] ?? 0) + 1
console.log(`${played.filter((p) => p.pitch !== undefined).length} notes played across ${Object.keys(perTrack).join(', ')}; ` +
  `${doubled} doublings merged; ${notes.length} piano notes over ${(end / barTicks).toFixed(2)} bars of ${count}/${unit} at ${tempo}; ` +
  `${pedal.length} pedal moves; range ${Math.min(...notes.map((n) => n.pitch))}-${Math.max(...notes.map((n) => n.pitch))}`)
console.log('notes from each track (after merging):', perTrack)
if (dry) {
  const bars = new Map()
  for (const n of notes) {
    const b = Math.floor(n.on / barTicks) + 1
    const row = bars.get(b) ?? { notes: 0, lo: 127, hi: 0, tracks: new Set() }
    row.notes++
    row.lo = Math.min(row.lo, n.pitch)
    row.hi = Math.max(row.hi, n.pitch)
    for (const t of n.tracks) row.tracks.add(t)
    bars.set(b, row)
  }
  for (const [b, r] of [...bars].sort((x, y) => x[0] - y[0])) console.log(`bar ${String(b).padStart(2)}: ${String(r.notes).padStart(3)} notes ${r.lo}-${r.hi} ${[...r.tracks].join('+')}`)
  process.exit(0)
}

// ---- Written by Étude's own arranger ----
const midi = {
  format: 1,
  ppq: PPQ,
  tracks: [{ name: 'Piano', instrument: 'Piano', notes: notes.length }],
  notes: notes.map((n) => ({ track: 0, channel: 0, pitch: n.pitch, velocity: n.velocity, on: n.on, off: n.off })),
  pedal,
  programs: [],
  tempos: [{ tick: 0, usPerQuarter: Math.round(60e6 / tempo) }],
  meters: [{ tick: 0, count: Number(count), unit: Number(unit) }],
  keys: [],
  copyright: '',
  end,
}
const vite = await createServer({ root, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
let xml
try {
  const { arrangeMidi, arrangementToMusicXml } = await vite.ssrLoadModule('/src/score/midiImport.ts')
  const arrangement = arrangeMidi(midi, entry.title)
  arrangement.title = entry.title
  xml = arrangementToMusicXml(arrangement)
} finally {
  await vite.close()
}
const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
xml = xml.replace('<identification>', `<identification><creator type="composer">${escape(entry.composer)}</creator>`)
  .replace('<software>Étude, converted from MIDI</software>', '<software>Étude, from the Eltania theme project</software>')

const index = join(library, 'index.json')
const catalogue = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')).pieces : []
const others = catalogue.filter((piece) => piece.id !== entry.id)
// Next to Grunewald, the other Eltania piece.
const at = others.findIndex((piece) => piece.id === 'eltania/grunewald')
others.splice(at < 0 ? 0 : at + 1, 0, entry)
mkdirSync(join(library, 'eltania'), { recursive: true })
writeFileSync(join(library, entry.file), xml)
writeFileSync(index, JSON.stringify({ pieces: others }, null, 2) + '\n')
// The game's mix, for Play recording when the home page features the theme.
mkdirSync(join(root, 'recordings'), { recursive: true })
copyFileSync(join(eltania, 'client/public/world/music/eltania-theme.mp3'), join(root, 'recordings', 'eltania-theme.mp3'))
console.log(`Wrote ${entry.file} (${(xml.match(/<measure /g) ?? []).length} bars) and added it to the library after Grunewald.`)
