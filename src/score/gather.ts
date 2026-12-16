import { readZip } from '../zip'
import { addFiles, type NewFile } from './fileStore'
import { extensionOf, MAX_SCORE_BYTES, SCORE_EXTENSIONS } from './scoreFile'

// The scores in what the player adds to their library: score files, zips of them (and zips inside those), and
// folders, picked or dropped. Everything else is passed over.

/** A file the player chose or dropped, with the folder it came in and its path there, if any. */
export interface Picked {
  file: File
  from?: string | null
  path?: string
}

const isScore = (name: string) => SCORE_EXTENSIONS.includes(extensionOf(name))
/** macOS's resource forks and hidden files, which zips made on a Mac carry alongside the real ones. */
const isJunk = (path: string) => /(^|\/)(__MACOSX\/|\.)/.test(path)
/** Zips inside zips, opened this many deep. */
const ZIP_DEPTH = 2

export interface Gathered {
  scores: NewFile[]
  /** Files that aren't scores, or are too big. */
  skipped: number
}

export async function gatherScores(picked: readonly Picked[], onFound?: (count: number) => void): Promise<Gathered> {
  const scores: NewFile[] = []
  let skipped = 0
  const fromZip = async (blob: Blob, from: string, prefix: string, depth: number) => {
    let entries
    try {
      entries = await readZip(blob)
    } catch {
      skipped++
      return
    }
    for (const entry of entries.values()) {
      const path = prefix + entry.name
      if (isJunk(entry.name)) continue
      const name = entry.name.split('/').pop() ?? entry.name
      if (extensionOf(name) === '.zip' && depth < ZIP_DEPTH) {
        await fromZip(new Blob([await entry.read()]), from, `${path}/`, depth + 1)
      } else if (isScore(name) && entry.size > 0 && entry.size <= MAX_SCORE_BYTES) {
        scores.push({ name, data: (await entry.read()).buffer, from, path })
        onFound?.(scores.length)
      } else skipped++
    }
  }
  for (const { file, from = null, path = file.name } of picked) {
    if (isJunk(path)) continue
    if (extensionOf(file.name) === '.zip') await fromZip(file, from ?? file.name, from ? `${path}/` : '', 1)
    else if (isScore(file.name) && file.size > 0 && file.size <= MAX_SCORE_BYTES) {
      scores.push({ name: file.name, data: await file.arrayBuffer(), from, path })
      onFound?.(scores.length)
    } else skipped++
  }
  return { scores, skipped }
}

/** Files picked with a folder picker: each with its folder's name and its path inside it. */
export function pickedFolder(files: Iterable<File>): Picked[] {
  return [...files].map((file) => {
    const relative = file.webkitRelativePath || file.name
    const [top, ...rest] = relative.split('/')
    return { file, from: rest.length ? top : null, path: rest.length ? rest.join('/') : file.name }
  })
}

/**
 * The files of a drop, folders opened all the way down: a dropped file stands alone, and one in a dropped folder
 * carries the folder's name and its path inside it.
 */
export async function droppedFiles(data: DataTransfer): Promise<Picked[]> {
  const entries = [...data.items].map((item) => item.webkitGetAsEntry?.() ?? null)
  if (entries.some((e) => !e)) return [...data.files].map((file) => ({ file }))
  const out: Picked[] = []
  const fileOf = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject))
  const childrenOf = async (dir: FileSystemDirectoryEntry) => {
    const reader = dir.createReader()
    const all: FileSystemEntry[] = []
    // A directory reader hands entries over in batches until an empty one.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
      if (!batch.length) return all
      all.push(...batch)
    }
  }
  const walk = async (entry: FileSystemEntry, from: string | null, path: string) => {
    if (entry.isFile) out.push({ file: await fileOf(entry as FileSystemFileEntry), from, path: path || entry.name })
    else if (entry.isDirectory) {
      for (const child of await childrenOf(entry as FileSystemDirectoryEntry)) {
        await walk(child, from ?? entry.name, from ? `${path}/${child.name}` : child.name)
      }
    }
  }
  for (const entry of entries) await walk(entry!, null, '')
  return out
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

/** Adds what the player picked or dropped to their files, reporting progress. Says what happened. */
export async function addToLibrary(picked: readonly Picked[], progress?: (text: string) => void): Promise<string> {
  const { scores, skipped } = await gatherScores(picked, (n) => progress?.(`Found ${plural(n, 'score')}…`))
  if (!scores.length) return 'No scores found. Étude reads MusicXML, MXL, MEI, ABC, and MIDI files, on their own or in a zip or folder.'
  const { added, known, copies } = await addFiles(scores, (n) => progress?.(`Adding ${n.toLocaleString()} of ${scores.length.toLocaleString()}…`))
  const said = [added ? `Added ${plural(added, 'score')}.` : 'Nothing new to add.']
  if (known) said.push(`${known.toLocaleString()} ${known === 1 ? 'was' : 'were'} already here.`)
  if (copies) said.push(`${plural(copies, 'file')} ${copies === 1 ? 'was a copy' : 'were copies'} of another, so ${copies === 1 ? 'it’s' : 'they’re'} listed with ${copies === 1 ? 'it' : 'them'}.`)
  if (skipped) said.push(`Skipped ${plural(skipped, 'other file')}.`)
  return said.join(' ')
}
