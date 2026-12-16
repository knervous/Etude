import { child, childrenNamed, parseXml, type XmlElement } from './xml'
import { readZip } from '../zip'

/**
 * DAWproject (MIT, Bitwig and PreSonus): the open project format Bitwig Studio, Studio One and Cubase save, and
 * other DAWs reach through converters. Étude reads the mixer from it: tracks, levels, routing and devices.
 * https://github.com/bitwig/dawproject
 */

export type DeviceRole = 'instrument' | 'noteFX' | 'audioFX' | 'analyzer'
export type EqBandType = 'highPass' | 'lowPass' | 'bandPass' | 'highShelf' | 'lowShelf' | 'bell' | 'notch'

export interface DawEqBand {
  type: EqBandType
  /** Hertz. */
  freq: number
  /** Decibels. */
  gain: number
  q: number
  /** Filter order of a cut, e.g. 2 for 12 dB per octave. */
  order: number
  on: boolean
}

export interface DawDevice {
  /** The plug-in format, or null for one of the DAW's own devices. */
  format: 'CLAP' | 'VST3' | 'VST2' | 'AU' | null
  /** What DAWproject says it is: a plug-in, one of the four generic devices, or another built-in one. */
  kind: 'plugin' | 'equalizer' | 'compressor' | 'gate' | 'limiter' | 'builtin'
  role: DeviceRole
  name: string
  /** CLAP or VST3 ID, if given. */
  id: string | null
  vendor: string | null
  on: boolean
  /** Path of the plug-in's saved state inside the archive. */
  state: string | null
  /** A generic EQ's bands. */
  bands: DawEqBand[]
  /**
   * A generic device's settings: threshold, range, inputGain and outputGain in dB, attack and release in seconds,
   * ratio, and autoMakeup as 1 or 0.
   */
  settings: Record<string, number>
}

export interface DawSend {
  /** The receiving channel's ID. */
  to: string
  levelDb: number
  pre: boolean
  on: boolean
}

export type MixerRole = 'regular' | 'master' | 'effect' | 'submix' | 'vca'

export interface DawChannel {
  id: string
  role: MixerRole
  volumeDb: number
  /** −1 left to 1 right. */
  pan: number
  mute: boolean
  solo: boolean
  /** The channel this one outputs to, or null for the master. */
  destination: string | null
  sends: DawSend[]
  devices: DawDevice[]
}

export interface DawTrack {
  id: string
  name: string
  color: string | null
  /** audio, notes, automation, video, markers, tracks… */
  content: string[]
  /** The folder track this one is in. */
  parent: string | null
  channel: DawChannel | null
}

export interface DawProject {
  application: string | null
  title: string | null
  tempo: number | null
  tracks: DawTrack[]
}

/** Quietest level kept, in dB: silence, as a number JSON can hold. */
export const SILENT_DB = -120

function num(element: XmlElement | undefined, attr = 'value'): number | null {
  const text = element?.attrs[attr]
  if (text === undefined) return null
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}

function bool(element: XmlElement | undefined, fallback: boolean): boolean {
  const text = element?.attrs.value
  return text === undefined ? fallback : text === 'true'
}

/** A RealParameter in decibels, from a linear gain or decibels. */
function decibels(element: XmlElement | undefined, fallback = 0): number {
  const value = num(element)
  if (value === null) return fallback
  if (element?.attrs.unit === 'linear') return value > 0 ? Math.max(SILENT_DB, 20 * Math.log10(value)) : SILENT_DB
  if (element?.attrs.unit === 'normalized' || element?.attrs.unit === 'percent') {
    // A fader position with no curve given: treat it as a gain from silence to the maximum.
    const max = num(element, 'max') ?? (element.attrs.unit === 'percent' ? 100 : 1)
    const share = max ? value / max : 0
    return share > 0 ? Math.max(SILENT_DB, 20 * Math.log10(share)) : SILENT_DB
  }
  return value
}

/** A pan RealParameter as −1 to 1, whatever its range. */
function pan(element: XmlElement | undefined): number {
  const value = num(element)
  if (value === null) return 0
  const unit = element?.attrs.unit
  const min = num(element, 'min') ?? (unit === 'normalized' ? 0 : unit === 'percent' ? -100 : -1)
  const max = num(element, 'max') ?? (unit === 'normalized' ? 1 : unit === 'percent' ? 100 : 1)
  if (max <= min) return 0
  return Math.max(-1, Math.min(1, ((value - min) / (max - min)) * 2 - 1))
}

/** A time RealParameter in seconds. */
function seconds(element: XmlElement | undefined, tempo: number | null): number | null {
  const value = num(element)
  if (value === null) return null
  if (element?.attrs.unit === 'beats') return (value * 60) / (tempo ?? 120)
  return value
}

const FORMATS: Record<string, DawDevice['format']> = { ClapPlugin: 'CLAP', Vst3Plugin: 'VST3', Vst2Plugin: 'VST2', AuPlugin: 'AU' }
const GENERIC: Record<string, DawDevice['kind']> = { Equalizer: 'equalizer', Compressor: 'compressor', NoiseGate: 'gate', Limiter: 'limiter', BuiltinDevice: 'builtin', Device: 'builtin' }
const ROLES: DeviceRole[] = ['instrument', 'noteFX', 'audioFX', 'analyzer']
const BAND_TYPES: EqBandType[] = ['highPass', 'lowPass', 'bandPass', 'highShelf', 'lowShelf', 'bell', 'notch']

function readDevice(element: XmlElement, tempo: number | null): DawDevice | null {
  const format = FORMATS[element.name] ?? null
  const kind = format ? 'plugin' : GENERIC[element.name]
  if (!kind) return null
  const role = ROLES.find((r) => r === element.attrs.deviceRole) ?? 'audioFX'
  const settings: Record<string, number> = {}
  const set = (key: string, value: number | null) => {
    if (value !== null) settings[key] = value
  }
  if (kind === 'compressor' || kind === 'gate' || kind === 'limiter') {
    set('threshold', child(element, 'Threshold') ? decibels(child(element, 'Threshold')) : null)
    set('ratio', num(child(element, 'Ratio')))
    set('attack', seconds(child(element, 'Attack'), tempo))
    set('release', seconds(child(element, 'Release'), tempo))
    set('range', child(element, 'Range') ? decibels(child(element, 'Range')) : null)
  }
  if (child(element, 'InputGain')) set('inputGain', decibels(child(element, 'InputGain')))
  if (child(element, 'OutputGain')) set('outputGain', decibels(child(element, 'OutputGain')))
  if (child(element, 'AutoMakeup')) set('autoMakeup', bool(child(element, 'AutoMakeup'), false) ? 1 : 0)
  const bands = childrenNamed(element, 'Band').flatMap((band): DawEqBand[] => {
    const type = BAND_TYPES.find((t) => t === band.attrs.type)
    const freq = num(child(band, 'Freq'))
    if (!type || freq === null) return []
    return [{
      type,
      freq,
      gain: child(band, 'Gain') ? decibels(child(band, 'Gain')) : 0,
      q: num(child(band, 'Q')) ?? Math.SQRT1_2,
      order: Number(band.attrs.order) || 2,
      on: bool(child(band, 'Enabled'), true),
    }]
  })
  return {
    format,
    kind,
    role,
    name: element.attrs.deviceName || element.attrs.name || element.name,
    id: element.attrs.deviceID || null,
    vendor: element.attrs.deviceVendor || null,
    on: bool(child(element, 'Enabled'), true),
    state: child(element, 'State')?.attrs.path ?? null,
    bands,
    settings,
  }
}

const MIXER_ROLES: MixerRole[] = ['regular', 'master', 'effect', 'submix', 'vca']

function readChannel(element: XmlElement, tempo: number | null): DawChannel {
  return {
    id: element.attrs.id ?? '',
    role: MIXER_ROLES.find((r) => r === element.attrs.role) ?? 'regular',
    volumeDb: decibels(child(element, 'Volume')),
    pan: pan(child(element, 'Pan')),
    mute: bool(child(element, 'Mute'), false),
    solo: element.attrs.solo === 'true',
    destination: element.attrs.destination || null,
    sends: childrenNamed(child(element, 'Sends'), 'Send').flatMap((send): DawSend[] => {
      const to = send.attrs.destination
      if (!to) return []
      return [{ to, levelDb: decibels(child(send, 'Volume'), SILENT_DB), pre: send.attrs.type === 'pre', on: bool(child(send, 'Enable'), true) }]
    }),
    devices: (child(element, 'Devices')?.children ?? []).flatMap((d) => readDevice(d, tempo) ?? []),
  }
}

/** The mixer of a DAWproject from its project.xml, and the title from its metadata.xml if there is one. */
export function parseProject(projectXml: string, metadataXml?: string): DawProject {
  const project = parseXml(projectXml)
  if (project.name !== 'Project') throw new Error('This is not a DAWproject file.')
  const application = child(project, 'Application')
  const tempo = num(child(child(project, 'Transport'), 'Tempo'))
  const tracks: DawTrack[] = []
  const visit = (element: XmlElement, parent: string | null) => {
    for (const node of element.children) {
      if (node.name === 'Track') {
        const id = node.attrs.id ?? `track${tracks.length}`
        const channel = child(node, 'Channel')
        tracks.push({
          id,
          name: node.attrs.name || 'Track',
          color: node.attrs.color ?? null,
          content: (node.attrs.contentType ?? '').split(/\s+/).filter(Boolean),
          parent,
          channel: channel ? readChannel(channel, tempo) : null,
        })
        visit(node, id)
      } else if (node.name === 'Channel' && parent === null) {
        // A channel directly in the structure: a bus without a track.
        tracks.push({ id: node.attrs.id ?? `channel${tracks.length}`, name: node.attrs.name || 'Bus', color: node.attrs.color ?? null, content: [], parent: null, channel: readChannel(node, tempo) })
      }
    }
  }
  visit(child(project, 'Structure') ?? project, null)
  let title: string | null = null
  if (metadataXml) {
    try {
      title = child(parseXml(metadataXml), 'Title')?.text || null
    } catch {
      // A broken metadata file costs only the title.
    }
  }
  return {
    application: application ? [application.attrs.name, application.attrs.version].filter(Boolean).join(' ') || null : null,
    title,
    tempo,
    tracks,
  }
}

/** An opened .dawproject file: its mixer, and the plug-in states and other files inside it, read on demand. */
export interface OpenedProject {
  project: DawProject
  readFile(path: string): Promise<Uint8Array<ArrayBuffer> | null>
}

export async function readDawProject(file: Blob): Promise<OpenedProject> {
  const entries = await readZip(file).catch(() => {
    throw new Error('Choose a .dawproject file. This one isn’t a DAWproject archive.')
  })
  const projectEntry = entries.get('project.xml')
  if (!projectEntry) throw new Error('This archive has no project.xml, so it isn’t a DAWproject file.')
  const text = new TextDecoder()
  const metadata = entries.get('metadata.xml')
  const project = parseProject(text.decode(await projectEntry.read()), metadata ? text.decode(await metadata.read()) : undefined)
  return {
    project,
    readFile: async (path) => {
      const entry = entries.get(path.replace(/^\.?\//, ''))
      return entry ? entry.read() : null
    },
  }
}
