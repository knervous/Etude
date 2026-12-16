import type { DawDevice, DawProject, DawTrack } from './dawproject'
import type { EffectType } from './effectsCatalog'
import { toBase64 } from './base64'
import type { SavedEffect } from './fxChain'
import { webDeviceState } from './webDevices'

/** A strip of the studio: a mixer channel for some of the parts, or a bus that sends and submixes feed. */
export interface StripPlan {
  id: string
  name: string
  color: string | null
  /** A bus takes sends and submixes rather than parts. */
  bus: boolean
  volumeDb: number
  pan: number
  mute: boolean
  solo: boolean
  /** The bus it outputs to, or null for the master. */
  output: string | null
  sends: { to: string; levelDb: number; pre: boolean }[]
  chain: SavedEffect[]
  /** The instrument it had in the DAW, and the General MIDI sound Étude plays its parts with instead. */
  instrument: { from: string; sound: string; program: number | null } | null
  /** Play its parts with the instrument's sound, rather than the score's. */
  useSound: boolean
  /** What it had that Étude left out, e.g. “Melodyne (no web match)”. */
  skipped: string[]
  /** The score part it was made for, on a strip per part. */
  part?: number
}

export interface StudioPlan {
  /** The project's title, or the file's name. */
  name: string
  /** The DAW that saved it. */
  from: string | null
  strips: StripPlan[]
  master: { volumeDb: number; chain: SavedEffect[]; skipped: string[] }
  /** Tracks left out: audio and video tracks, VCAs. */
  ignored: string[]
}

/** Stand-ins for plug-ins Étude can't run, by what their name says they do. First match wins. */
const STAND_INS: [RegExp, string | null][] = [
  [/de-?ess|pitch|tune|melodyne|vocoder|noise ?reduc|denois|restor|rx\b/, null],
  [/limit|maxim|\bl[123]\b|pro-l|elevate|loudmax/, 'web.limiter'],
  [/gate|expander/, 'signalsmith.dynamics'],
  [/comp|1176|la-?2a|opto|vari-?mu|glue|squash|pro-c|dbx|fairchild|cla-?76|dynamics|leveler/, 'web.compressor'],
  [/plate/, 'airwindows.kPlateA'],
  [/cathedral|church|hall\b/, 'airwindows.kCathedral5'],
  [/room|chamber|ambien/, 'airwindows.kWoodRoom'],
  [/reverb|verb|valhalla|altiverb|convol|space\b|pro-r|raum|heaven|supermassive|shimmer|\bir\b/, 'signalsmith.reverb'],
  [/delay|echo|timeless|replika|h-delay|ep-?3/, 'airwindows.TapeDelay2'],
  [/chorus|ensemble|dimension|flang|phas/, 'signalsmith.chorus'],
  [/tremolo/, 'airwindows.Tremolo'],
  [/vibrato/, 'airwindows.Vibrato'],
  [/auto-?pan|panner/, 'airwindows.AutoPan'],
  [/eq\b|eq\d|equali|pro-q|filter|pultec|channel ?strip|baxandall/, 'web.eq'],
  [/tape|j37|ampex|studer|kramer/, 'airwindows.ToTape9'],
  [/tube|valve|triode/, 'airwindows.Tube2'],
  [/console|summing/, 'airwindows.Console9Channel'],
  [/satur|warm|drive|dist|crunch|decapitator|saturn|fuzz|\bamp\b|guitar rig|neural/, 'signalsmith.crunch'],
  [/wide|width|imager|stereo|haas|mid.?side/, 'airwindows.Wider'],
  [/gain|trim|utility|volume/, 'airwindows.PurestGain'],
]

/** General MIDI sounds for instruments, by what the track or plug-in is called. First match wins. */
const SOUNDS: [RegExp, string, number | null][] = [
  [/drum|\bkit\b|percuss|ezdrummer|superior|addictive|\bbfd\b|\bssd\b|battery|kick|snare/, 'Drums', null],
  [/e-?piano|electric piano|rhodes|wurli|\bep\b|lounge lizard/, 'Electric piano', 4],
  [/organ|hammond|\bb-?3\b|leslie/, 'Organ', 16],
  [/harpsi|cembalo/, 'Harpsichord', 6],
  [/celest/, 'Celesta', 8],
  [/glock|bells|chime/, 'Glockenspiel', 9],
  [/vibraph/, 'Vibraphone', 11],
  [/marimba|xylo/, 'Marimba', 12],
  [/contrabass|double bass|upright bass/, 'Contrabass', 43],
  [/piano|pianoteq|keyscape|grand\b|upright|ivory|noire|una corda|steinway|bösendorfer|bosendorfer|\bkeys\b/, 'Piano', 0],
  [/violin|fiddle/, 'Violin', 40],
  [/viola/, 'Viola', 41],
  [/cello/, 'Cello', 42],
  [/bass|trilian|scarbee/, 'Bass', 33],
  [/acoustic guitar|nylon|classical guitar/, 'Acoustic guitar', 24],
  [/guitar/, 'Electric guitar', 27],
  [/harp\b/, 'Harp', 46],
  [/choir|\bvox\b|voice|vocal|aah|ooh/, 'Choir', 52],
  [/trumpet/, 'Trumpet', 56],
  [/trombone/, 'Trombone', 57],
  [/tuba/, 'Tuba', 58],
  [/horn/, 'French horn', 60],
  [/brass/, 'Brass', 61],
  [/sax/, 'Saxophone', 65],
  [/oboe/, 'Oboe', 68],
  [/bassoon/, 'Bassoon', 70],
  [/clarinet/, 'Clarinet', 71],
  [/flute|piccolo/, 'Flute', 73],
  [/string|orchestr|spitfire|\bbbc\b|albion|section/, 'Strings', 48],
  [/\bpad\b|atmos/, 'Synth pad', 89],
  [/lead|serum|vital|surge|diva|massive|pigments|sylenth|omnisphere|synth|zebra|hive|repro|moog|prophet|jupiter|juno|analog/, 'Synth lead', 81],
]

/** The General MIDI sound for an instrument: the track's name first, as a generic synth's name says little. */
export function soundFor(trackName: string, device: DawDevice): { sound: string; program: number | null } | null {
  const match = (text: string) => SOUNDS.find(([pattern]) => pattern.test(text.toLowerCase()))
  const found = match(trackName) ?? match(`${device.name} ${device.vendor ?? ''}`)
  return found ? { sound: found[1], program: found[2] } : null
}

const label = (d: DawDevice) => (d.format ? `${d.name} (${d.format})` : d.name)
const state = (settings: Parameters<typeof webDeviceState>[0]) => toBase64(webDeviceState(settings))

/**
 * The effect Étude puts in place of a DAW device. The four generic devices come in with their settings; a plug-in
 * Étude also has (same CLAP ID, or an Airwindows effect of the same name) comes in as itself, with its saved
 * state when the IDs match; any other is replaced by the closest effect its name suggests.
 */
async function planDevice(
  device: DawDevice,
  effects: EffectType[],
  readFile: (path: string) => Promise<Uint8Array | null>,
): Promise<SavedEffect | string> {
  if (device.role === 'analyzer') return `${label(device)} (meter)`
  if (device.role === 'noteFX') return `${label(device)} (MIDI effect)`
  const on = device.on
  const s = device.settings
  if (device.kind === 'equalizer') {
    return { key: 'web.eq', on, state: state({ bands: device.bands, inputGain: s.inputGain, outputGain: s.outputGain }), note: `${label(device)}, with its settings` }
  }
  if (device.kind === 'compressor' || device.kind === 'limiter') {
    return {
      key: device.kind === 'limiter' ? 'web.limiter' : 'web.compressor',
      on,
      state: state({ threshold: s.threshold, ratio: s.ratio, attack: s.attack, release: s.release, inputGain: s.inputGain, outputGain: s.outputGain, autoMakeup: s.autoMakeup }),
      note: `${label(device)}, with its settings`,
    }
  }
  if (device.kind === 'gate') return { key: 'signalsmith.dynamics', on, state: null, note: `${label(device)}, stand-in` }
  const same = device.id ? effects.find((e) => e.pluginId === device.id) : undefined
  if (same) {
    const bytes = device.format === 'CLAP' && device.state ? await readFile(device.state).catch(() => null) : null
    return { key: same.key, on, state: bytes?.length ? toBase64(bytes) : null, note: `${label(device)}, same plug-in${bytes?.length ? '' : ', default settings'}` }
  }
  const namesake = effects.find((e) => e.maker === 'Airwindows' && e.name.toLowerCase() === device.name.toLowerCase())
  if (namesake) return { key: namesake.key, on, state: null, note: `${label(device)}, same effect, default settings` }
  const text = `${device.name} ${device.vendor ?? ''}`.toLowerCase()
  const standIn = STAND_INS.find(([pattern]) => pattern.test(text))
  if (!standIn || !standIn[1] || !effects.some((e) => e.key === standIn[1])) return `${label(device)} (no web match)`
  return { key: standIn[1], on, state: null, note: `${label(device)}, stand-in` }
}

async function planDevices(devices: DawDevice[], effects: EffectType[], readFile: (path: string) => Promise<Uint8Array | null>) {
  const chain: SavedEffect[] = []
  const skipped: string[] = []
  for (const device of devices) {
    if (device.role === 'instrument') continue
    const planned = await planDevice(device, effects, readFile)
    if (typeof planned === 'string') skipped.push(planned)
    else chain.push(planned)
  }
  return { chain, skipped }
}

/**
 * A studio from a DAWproject's mixer: a strip for each instrument track, a bus for each effect, group and folder
 * channel, the same levels, pans and routing, and web effects in place of the plug-ins.
 */
export async function planStudio(
  project: DawProject,
  fileName: string,
  effects: EffectType[],
  readFile: (path: string) => Promise<Uint8Array | null> = async () => null,
): Promise<StudioPlan> {
  const channelOwner = new Map<string, DawTrack>()
  for (const track of project.tracks) if (track.channel) channelOwner.set(track.channel.id, track)
  const masterTrack = project.tracks.find((t) => t.channel?.role === 'master')
  const strips: StripPlan[] = []
  const ignored: string[] = []
  // A track's outputs and sends name channels; the studio names strips by their track.
  const stripOf = (channelId: string | null) => {
    if (!channelId) return null
    const owner = channelOwner.get(channelId)
    return !owner || owner === masterTrack ? null : owner.id
  }

  for (const track of project.tracks) {
    const channel = track.channel
    if (!channel || track === masterTrack) continue
    if (channel.role === 'vca') {
      ignored.push(`${track.name} (VCA)`)
      continue
    }
    const instrumentDevice = channel.devices.find((d) => d.role === 'instrument')
    const feedsOthers = project.tracks.some((t) => t.channel && t !== track && (t.channel.destination === channel.id || t.channel.sends.some((s) => s.to === channel.id)))
    const bus = channel.role === 'effect' || channel.role === 'submix' || (feedsOthers && !instrumentDevice)
    if (!bus && !instrumentDevice && !track.content.includes('notes')) {
      ignored.push(`${track.name} (${track.content.includes('audio') ? 'audio' : track.content[0] ?? 'empty'} track)`)
      continue
    }
    const { chain, skipped } = await planDevices(channel.devices, effects, readFile)
    const sound = instrumentDevice ? soundFor(track.name, instrumentDevice) : null
    strips.push({
      id: track.id,
      name: track.name,
      color: track.color,
      bus,
      volumeDb: channel.volumeDb,
      pan: channel.pan,
      mute: channel.mute,
      solo: channel.solo,
      output: stripOf(channel.destination),
      sends: channel.sends.filter((s) => s.on).flatMap((s) => {
        const to = stripOf(s.to)
        return to ? [{ to, levelDb: s.levelDb, pre: s.pre }] : []
      }),
      chain,
      instrument: instrumentDevice ? { from: label(instrumentDevice), sound: sound?.sound ?? 'the score’s sound', program: sound?.program ?? null } : null,
      useSound: sound?.program !== null && sound?.program !== undefined,
      skipped,
    })
  }

  // Outputs and sends to a track that didn't become a bus go to the master; any that would loop are dropped.
  const buses = new Set(strips.filter((s) => s.bus).map((s) => s.id))
  for (const strip of strips) {
    if (strip.output && !buses.has(strip.output)) strip.output = null
    strip.sends = strip.sends.filter((s) => buses.has(s.to) && s.to !== strip.id)
  }
  // Web Audio silences a loop, so an output or send that would close one is dropped.
  const targets = new Map(strips.map((s) => [s.id, new Set<string>()]))
  const reaches = (from: string, to: string): boolean =>
    from === to || [...(targets.get(from) ?? [])].some((next) => reaches(next, to))
  const link = (from: string, to: string) => {
    if (reaches(to, from)) return false
    targets.get(from)?.add(to)
    return true
  }
  for (const strip of strips) if (strip.output && !link(strip.id, strip.output)) strip.output = null
  for (const strip of strips) {
    strip.sends = strip.sends.filter((send) => {
      const kept = link(strip.id, send.to)
      if (!kept) strip.skipped.push(`send to ${strips.find((s) => s.id === send.to)?.name ?? 'a bus'} (it would loop)`)
      return kept
    })
  }

  const master = masterTrack?.channel
  const masterDevices = master ? await planDevices(master.devices, effects, readFile) : { chain: [], skipped: [] }
  return {
    name: project.title || fileName.replace(/\.dawproject$/i, ''),
    from: project.application,
    strips,
    master: { volumeDb: master?.volumeDb ?? 0, ...masterDevices },
    ignored,
  }
}

/** The bus every part's strip sends to, on strips made from a score's parts. */
export const ROOM_BUS = 'room'
const PART_COLORS = ['#e0b050', '#6fa8dc', '#93c47d', '#e06666', '#8e7cc3', '#f6b26b', '#76a5af', '#c27ba0']
/** How much of each part goes to the room, and how long it rings: measured to match the SoundFont's own reverb. */
const ROOM_SEND_DB = -11
const ROOM_DECAY = 2

/**
 * A strip for each of a score's parts, in order, all sending to a shared room, which stands in for the
 * SoundFont's reverb that the parts' own outputs leave out. Parts with the same name are numbered.
 */
export function planPartStrips(parts: { index: number; name: string }[]): StripPlan[] {
  const seen = new Map<string, number>()
  const total = new Map<string, number>()
  for (const part of parts) total.set(part.name, (total.get(part.name) ?? 0) + 1)
  const strips = parts.map((part, i): StripPlan => {
    const n = (seen.get(part.name) ?? 0) + 1
    seen.set(part.name, n)
    return {
      id: `part-${part.index}`,
      name: (total.get(part.name) ?? 0) > 1 ? `${part.name} ${n}` : part.name || `Part ${i + 1}`,
      color: PART_COLORS[i % PART_COLORS.length],
      bus: false,
      volumeDb: 0,
      pan: 0,
      mute: false,
      solo: false,
      output: null,
      sends: [{ to: ROOM_BUS, levelDb: ROOM_SEND_DB, pre: false }],
      chain: [],
      instrument: null,
      useSound: false,
      skipped: [],
      part: part.index,
    }
  })
  const room: StripPlan = {
    id: ROOM_BUS,
    name: 'Room',
    color: '#8a8a8a',
    bus: true,
    volumeDb: 0,
    pan: 0,
    mute: false,
    solo: false,
    output: null,
    sends: [],
    chain: [{ key: 'web.reverb', on: true, state: state({ decay: ROOM_DECAY, dry: -60, wet: 0 }) }],
    instrument: null,
    useSound: false,
    skipped: [],
  }
  return [...strips, room]
}
