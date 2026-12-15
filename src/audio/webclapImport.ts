import { describeModule, IMPORTED } from './clapPlugin'
import type { EffectType } from './effectsCatalog'
import { untar } from './tar'

/**
 * WebCLAP bundles the player brings: a .wclap.tar.gz (as openDAW imports them), its module.wasm kept in the
 * origin private file system and its audio effects offered in the FX chain. Only the module is kept, so an
 * imported plugin's own window page is not shown; Étude's controls work with its parameters instead.
 */

const STORE = 'etude.webclapImports'
const FOLDER = 'webclap'

export interface ImportedBundle {
  /** The first 16 hex digits of the module's SHA-256. */
  id: string
  name: string
  file: string
  effects: { pluginId: string; name: string; vendor: string; description: string }[]
}

export function importedBundles(): ImportedBundle[] {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? '[]') as ImportedBundle[]
  } catch {
    return []
  }
}

function saveList(list: ImportedBundle[]): void {
  if (list.length) localStorage.setItem(STORE, JSON.stringify(list))
  else localStorage.removeItem(STORE)
}

/** The imported effects, for the FX chain's picker. */
export function importedEffectTypes(): EffectType[] {
  return importedBundles().flatMap((b) => b.effects.map((e) => ({
    key: `imported.${b.id}.${e.pluginId}`,
    name: e.name,
    group: 'Imported',
    description: e.description || `From ${b.file}.`,
    maker: e.vendor || b.name,
    bundle: IMPORTED + b.id,
    pluginId: e.pluginId,
  })))
}

async function folder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(FOLDER, { create: true })
}

export async function importedModule(id: string): Promise<ArrayBuffer> {
  try {
    const handle = await (await folder()).getFileHandle(`${id}.wasm`)
    return await (await handle.getFile()).arrayBuffer()
  } catch {
    throw new Error('This imported effect is no longer in the browser. Import its bundle again.')
  }
}

/** Unpacks a WebCLAP bundle, checks it offers audio effects, and keeps its module. */
export async function importBundle(context: AudioContext, file: File): Promise<ImportedBundle> {
  let bytes: Uint8Array<ArrayBuffer> = new Uint8Array(await file.arrayBuffer())
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  }
  const files = untar(bytes)
  const path = [...files.keys()].find((p) => p === 'module.wasm' || /^[^/]+\/module\.wasm$/.test(p))
  if (!path) throw new Error(`${file.name} is not a WebCLAP bundle: it has no module.wasm.`)
  const wasm = files.get(path)!
  const name = path.includes('/') ? path.split('/')[0].replace(/\.wclap$/, '') : file.name.replace(/\.wclap.*$|\.tar.*$|\.tgz$/, '')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', wasm))
  const id = [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')

  const plugins = await describeModule(context, wasm.slice().buffer, IMPORTED + id)
  // Note effects carry audio-effect too in some bundles; the chain needs audio in and out.
  const effects = plugins.filter((p) => p.features.includes('audio-effect') && !p.features.includes('note-effect'))
  if (!effects.length) {
    const kinds = plugins.some((p) => p.features.includes('instrument')) ? 'instruments' : 'no audio effects'
    throw new Error(`${name} has ${kinds}. The FX chain takes audio effects only.`)
  }

  const writable = await (await (await folder()).getFileHandle(`${id}.wasm`, { create: true })).createWritable()
  await writable.write(wasm)
  await writable.close()
  const bundle: ImportedBundle = {
    id,
    name,
    file: file.name,
    effects: effects.map((e) => ({ pluginId: e.id, name: e.name, vendor: e.vendor, description: e.description })),
  }
  saveList([...importedBundles().filter((b) => b.id !== id), bundle])
  return bundle
}

export async function removeImported(id: string): Promise<void> {
  saveList(importedBundles().filter((b) => b.id !== id))
  try {
    await (await folder()).removeEntry(`${id}.wasm`)
  } catch {
    // Already gone.
  }
}
