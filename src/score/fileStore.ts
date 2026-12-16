import { localPieceId } from './scoreFile'

// The player's own scores, kept in this browser (IndexedDB): every file they open, and the files, folders and zips
// they add to their library. Nothing is sent anywhere. Files they only opened give way, oldest first, when the
// library outgrows its budget; files they added stay until they remove them.

const DB = 'etude-files'
/** Each file's name, size and history: read without the files themselves. */
const META = 'meta'
/** Each file's bytes, as opened, by piece id. */
const DATA = 'data'
/** Bytes kept at most, over all files. */
export const KEEP_BYTES = 500 * 1024 * 1024
/** Fires 'change' whenever files are kept, added or removed, so lists of them can refresh. */
export const fileEvents = new EventTarget()
const changed = () => fileEvents.dispatchEvent(new Event('change'))

export interface KeptFile {
  /** The piece id, from the file's bytes. */
  id: string
  name: string
  size: number
  /** When it was last opened (ms since 1970), or null for a file added and not opened yet. */
  opened: number | null
  /** When it came into the library. */
  added: number
  /** The zip or folder it was added from, or null for a file on its own. */
  from: string | null
  /** Where it sits in that zip or folder. */
  path: string
  /** Added on purpose, so it stays until removed. */
  kept: boolean
  /** Where else the same file was found: copies under other names are kept once. */
  also: Place[]
}

/** Where a file was found: the zip or folder it was added from, and its path there. */
export interface Place {
  from: string | null
  path: string
}

/** A file to add: its name, its bytes, and the zip or folder it came in. */
export interface NewFile {
  name: string
  data: ArrayBuffer
  from: string | null
  path: string
}

let opening: Promise<IDBDatabase> | null = null

function database(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(META, { keyPath: 'id' })
      request.result.createObjectStore(DATA)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('The browser’s storage could not be opened.'))
    request.onblocked = () => reject(new Error('The browser’s storage is in use by another tab.'))
  })
  opening.catch(() => {
    opening = null
  })
  return opening
}

const done = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve()
  tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('The browser’s storage refused the change.'))
})

const result = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error ?? new Error('The browser’s storage could not be read.'))
})

/** A record as stored, filled out where an older version kept less. */
function normal(raw: Partial<KeptFile> & { id: string; name: string; size: number; at?: number }): KeptFile {
  const at = raw.at ?? Date.now()
  return {
    id: raw.id, name: raw.name, size: raw.size, opened: raw.opened ?? raw.at ?? null, added: raw.added ?? at, from: raw.from ?? null,
    path: raw.path ?? raw.name, kept: raw.kept ?? false,
    also: ((raw.also ?? []) as Array<Place | string>).map((p) => (typeof p === 'string' ? { from: null, path: p } : p)),
  }
}

/** When a file was last of use: opened, or added. */
const lastUse = (f: KeptFile) => Math.max(f.opened ?? 0, f.added)

/**
 * The files to let go to stay within `budget` bytes: files only opened, the one opened longest ago first. Files
 * added on purpose stay, and so does the one opened last.
 */
export function overflow(files: readonly KeptFile[], budget = KEEP_BYTES): string[] {
  let bytes = files.reduce((sum, f) => sum + f.size, 0)
  if (bytes <= budget) return []
  const newest = files.reduce<KeptFile | null>((a, f) => (!a || lastUse(f) > lastUse(a) ? f : a), null)
  const gone: string[] = []
  for (const f of [...files].filter((f) => !f.kept && f !== newest).sort((a, b) => lastUse(a) - lastUse(b))) {
    if (bytes <= budget) break
    gone.push(f.id)
    bytes -= f.size
  }
  return gone
}

async function allMeta(db: IDBDatabase): Promise<KeptFile[]> {
  const raw = await result(db.transaction(META).objectStore(META).getAll() as IDBRequest<Array<Parameters<typeof normal>[0]>>)
  return raw.map(normal)
}

async function prune(db: IDBDatabase): Promise<void> {
  const gone = overflow(await allMeta(db))
  if (!gone.length) return
  const tx = db.transaction([META, DATA], 'readwrite')
  for (const id of gone) {
    tx.objectStore(META).delete(id)
    tx.objectStore(DATA).delete(id)
  }
  await done(tx)
}

/** Keeps a file as opened, or marks it opened again. When storage is blocked or full, the file just isn't kept. */
export async function keepFile(id: string, name: string, data: ArrayBuffer): Promise<void> {
  try {
    const db = await database()
    const tx = db.transaction([META, DATA], 'readwrite')
    const before = await result(tx.objectStore(META).get(id) as IDBRequest<Parameters<typeof normal>[0] | undefined>)
    const now = Date.now()
    const meta: KeptFile = before
      ? { ...normal(before), opened: now }
      : { id, name, size: data.byteLength, opened: now, added: now, from: null, path: name, kept: false, also: [] }
    tx.objectStore(META).put(meta)
    if (!before) tx.objectStore(DATA).put(data, id)
    await done(tx)
    await prune(db)
    changed()
  } catch {
    // Private browsing or a full disk: the file still opens.
  }
}

/** Where a file was found, as the library shows it: "zip / path", or the path alone. */
export const placeOf = (f: Place) => (f.from ? `${f.from} / ${f.path}` : f.path)

/**
 * Adds files to the library to stay until removed (a file already there is marked to stay). Identical files are
 * kept once, with each other place they were found. Asks the browser to keep the library through storage
 * pressure. Says how many were new, how many it already had, and how many were copies of others added with them.
 */
export async function addFiles(files: readonly NewFile[], onProgress?: (done: number) => void): Promise<{ added: number; known: number; copies: number }> {
  void navigator.storage?.persist?.().catch(() => false)
  const db = await database()
  let added = 0
  let known = 0
  let copies = 0
  // Every record this call wrote, by id, so a copy later in the list joins it.
  const written = new Map<string, KeptFile>()
  const alsoAt = (record: KeptFile, f: NewFile) => {
    const place = placeOf(f)
    if (place !== placeOf(record) && !record.also.some((p) => placeOf(p) === place)) record.also.push({ from: f.from, path: f.path })
  }
  // In batches, so a big zip doesn't hold one long transaction.
  for (let start = 0; start < files.length; start += 40) {
    const batch = await Promise.all(files.slice(start, start + 40).map(async (f) => ({ ...f, id: await localPieceId(f.data) })))
    const tx = db.transaction([META, DATA], 'readwrite')
    const meta = tx.objectStore(META)
    const befores = await Promise.all(batch.map((f) => written.has(f.id) ? undefined : result(meta.get(f.id) as IDBRequest<Parameters<typeof normal>[0] | undefined>)))
    const now = Date.now()
    batch.forEach((f, i) => {
      let record = written.get(f.id)
      if (record) {
        copies++
        alsoAt(record, f)
      } else if (befores[i]) {
        known++
        record = { ...normal(befores[i]!), kept: true }
        if (!record.from && f.from) Object.assign(record, { from: f.from, path: f.path })
        else alsoAt(record, f)
      } else {
        added++
        record = { id: f.id, name: f.name, size: f.data.byteLength, opened: null, added: now, from: f.from, path: f.path, kept: true, also: [] }
        tx.objectStore(DATA).put(f.data, f.id)
      }
      written.set(f.id, record)
      meta.put(record)
    })
    await done(tx)
    onProgress?.(Math.min(files.length, start + 40))
  }
  changed()
  return { added, known, copies }
}

/**
 * Opens a file found under several names as the one the player picked: that name becomes its own, and the others
 * stay with it.
 */
export async function nameAs(id: string, place: Place): Promise<void> {
  try {
    const db = await database()
    const tx = db.transaction(META, 'readwrite')
    const raw = await result(tx.objectStore(META).get(id) as IDBRequest<Parameters<typeof normal>[0] | undefined>)
    if (!raw) return
    const record = normal(raw)
    if (placeOf(record) === placeOf(place)) return
    const name = place.path.split('/').pop() ?? place.path
    const also = [{ from: record.from, path: record.path }, ...record.also.filter((p) => placeOf(p) !== placeOf(place))]
    tx.objectStore(META).put({ ...record, name, from: place.from, path: place.path, also } satisfies KeptFile)
    await done(tx)
  } catch {
    // The file still opens, under the name it had.
  }
}

/** A kept file's name and bytes, or null when it isn't kept (or storage can't be read). */
export async function keptFile(id: string): Promise<{ name: string; data: ArrayBuffer } | null> {
  try {
    const tx = (await database()).transaction([META, DATA])
    const [meta, data] = await Promise.all([
      result(tx.objectStore(META).get(id) as IDBRequest<KeptFile | undefined>),
      result(tx.objectStore(DATA).get(id) as IDBRequest<ArrayBuffer | undefined>),
    ])
    return meta && data ? { name: meta.name, data } : null
  } catch {
    return null
  }
}

/** Every kept file's name, size and history, by piece id. */
export async function keptFiles(): Promise<Map<string, KeptFile>> {
  try {
    return new Map((await allMeta(await database())).map((file) => [file.id, file]))
  } catch {
    return new Map()
  }
}

/** Removes files from the library. */
export async function forgetFiles(ids: readonly string[]): Promise<void> {
  const tx = (await database()).transaction([META, DATA], 'readwrite')
  for (const id of ids) {
    tx.objectStore(META).delete(id)
    tx.objectStore(DATA).delete(id)
  }
  await done(tx)
  changed()
}
