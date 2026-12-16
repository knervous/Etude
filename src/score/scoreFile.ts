import type { PieceEntry } from '../session'

// Scores the player opens from their own computer. The file is read in the page and never sent anywhere. It is
// kept in this browser (fileStore.ts) to open again, and its progress and settings under an id made from its bytes.

/** The kinds of file Étude can open, all read by Verovio (MIDI once it is turned into MusicXML). */
export const SCORE_EXTENSIONS = ['.musicxml', '.xml', '.mxl', '.mei', '.abc', '.mid', '.midi']
/** Far above any real score; stops a wrong file from tying up the page. */
export const MAX_SCORE_BYTES = 50 * 1024 * 1024
export const LOCAL_PREFIX = 'local/'
const READS = 'Choose a MusicXML, MXL, MEI, ABC, or MIDI file.'
/** Shown with a piece made from a MIDI file, which holds only the notes played, so the notation is a best guess. */
export const MIDI_CREDIT = 'Étude estimates note lengths, staff assignments, and pitch spelling when it converts MIDI to notation.'

export function extensionOf(name: string): string {
  return /\.[^./\\]+$/.exec(name)?.[0].toLowerCase() ?? ''
}

export const isMidiFile = (name: string): boolean => /^\.midi?$/.test(extensionOf(name))

/** Why a file cannot be opened, or null when it looks like a score. Size is checked when known. */
export function scoreFileProblem(name: string, size?: number): string | null {
  if (!SCORE_EXTENSIONS.includes(extensionOf(name))) return `Étude can’t open ${name}. ${READS}`
  if (size === 0) return `${name} is empty.`
  if (size !== undefined && size > MAX_SCORE_BYTES) return `${name} exceeds the ${MAX_SCORE_BYTES / 1024 / 1024} MB file limit.`
  return null
}

/** A piece's id from the file's bytes (the start of their SHA-256): the same file always gets the same id. */
export async function localPieceId(data: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return LOCAL_PREFIX + [...digest.subarray(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const isLocalId = (id: string): boolean => id.startsWith(LOCAL_PREFIX)

/** The file's name without its folder or extension. */
export function fileTitle(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name
  return base.replace(/\.[^.]+$/, '').trim() || base
}

/** Compressed MusicXML is a zip, whatever the file is called. */
export function isZip(data: ArrayBuffer): boolean {
  const b = new Uint8Array(data, 0, Math.min(4, data.byteLength))
  return b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4
}

/** A score's text: UTF-16 when it starts with that byte-order mark (some MusicXML exporters write it), else UTF-8. */
export function decodeText(data: ArrayBuffer): string {
  const b = new Uint8Array(data, 0, Math.min(2, data.byteLength))
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(data)
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(data)
  return new TextDecoder().decode(data)
}

/** Verovio knows ABC by how it starts (X: or %abc): begin at the first tune when blank lines or comments come first. */
export function fromFirstTune(abc: string): string {
  if (/^(X:|%abc)/.test(abc)) return abc
  const tune = /^X:/m.exec(abc)
  return tune ? abc.slice(tune.index) : abc
}

export interface ScoreHeader {
  title: string
  composer: string
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function entity(whole: string, name: string): string {
  if (name[0] !== '#') return entities[name] ?? whole
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
}

/** An element's words: tags dropped, entities decoded, spaces collapsed. */
function text(xml: string): string {
  return xml
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, entity)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

// What notation programs put in a new score's title and composer before anyone fills them in.
const placeholder = /^(untitled( score)?|title|subtitle|composer( \/ arranger)?)$/i
const filled = (s: string) => (placeholder.test(s) ? '' : s)

function titleIn(xml: string): string {
  const titles = [...xml.replace(/<title\b[^>]*\/>/g, '').matchAll(/<title\b([^>]*)>([\s\S]*?)<\/title>/g)]
    .map((m) => ({ type: /\btype="([^"]*)"/.exec(m[1])?.[1], text: filled(text(m[2])) }))
    .filter((t) => t.text)
  // The main title rather than a subtitle, an alternative or a translation.
  return (titles.find((t) => !t.type || t.type === 'main' || t.type === 'uniform') ?? titles[0])?.text ?? ''
}

function composerIn(xml: string): string {
  const composer = /<composer\b[^>]*>([\s\S]*?)<\/composer>/.exec(xml)
  if (composer && filled(text(composer[1]))) return filled(text(composer[1]))
  const person = /<persName\b[^>]*\brole="(?:composer|cmp)"[^>]*>([\s\S]*?)<\/persName>/i.exec(xml)
  return person ? filled(text(person[1])) : ''
}

/**
 * The title and composer a score carries, from the MEI head Verovio writes: a MusicXML file's movement or work
 * title and composer, an ABC tune's T: and C: lines, or an MEI file's own head. The work's title comes before the
 * file description's, which in MEI often names the encoding rather than the music.
 */
export function readHeader(mei: string): ScoreHeader {
  const head = /<meiHead\b[\s\S]*?<\/meiHead>/.exec(mei)?.[0] ?? ''
  const work = /<work\b[\s\S]*?<\/work>/.exec(head)?.[0] ?? ''
  const file = /<fileDesc\b[\s\S]*?<titleStmt\b[\s\S]*?<\/titleStmt>/.exec(head)?.[0] ?? ''
  return { title: titleIn(work) || titleIn(file), composer: composerIn(work) || composerIn(file) }
}

/** The library entry for a file the player opened: its title and composer from the score when it has them. */
export function localPiece(id: string, name: string, mei = ''): PieceEntry {
  const { title, composer } = readHeader(mei)
  return {
    id,
    title: title || fileTitle(name),
    composer,
    collection: null,
    died: null,
    difficulty: null,
    source: 'Your file',
    sourceUrl: '',
    credit: isMidiFile(name) ? MIDI_CREDIT : null,
    licence: '',
    file: name,
  }
}
