import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate'
import { BAKE_CHUNK } from './bake'
import type { PerformancePlan } from './motion'
import type { Side } from './rig'

/**
 * Baked hands kept between visits, in the origin private file system: each piece's whole plan and its chunks of
 * poses, so a piece played before shows its hands at once, with nothing to plan or bake. Keyed by everything a pose
 * depends on: the notes (after any transposition), part, tempo, hand, the player's fingers, and the hands' code
 * itself. The workers (bake.worker.ts) read and write it, with synchronous file handles, which every browser with
 * the file system offers in a worker.
 *
 * Poses are packed five to ten times smaller than they bake (more where the hands rest): positions to 1/16 mm and
 * rotations as their three smallest components to 16 bits (fingertips move by under 0.1 mm), each channel as
 * differences from the pose before, then deflated. Chunks are kept as they arrive; once a piece is baked through,
 * each hand's chunks are packed again as one (`joinPacked`), which is 1.3 to 2.5 times smaller again.
 */

const POSITION = 16
const LIMIT = Math.SQRT1_2
const STEPS = 65535

/** Poses kept as baked (deflated), marked by a first byte of 0. */
function asBaked(data: Float32Array): Uint8Array {
  const packed = deflateSync(new Uint8Array(Float32Array.from(data).buffer))
  const tagged = new Uint8Array(packed.length + 1)
  tagged.set(packed, 1)
  return tagged
}

/** Packs poses (bake.ts: position, rotation, scale, then a rotation per bone) of `size` numbers each. */
export function packPoses(data: Float32Array, size: number): Uint8Array {
  const n = data.length / size
  const rotations = (size - 4) / 4
  const channels = 3 + 4 * rotations
  const scale = data[7]
  const out = new Uint16Array(4 + channels * n)
  const head = new Float32Array(out.buffer, 0, 1)
  head[0] = scale
  out[2] = size
  out[3] = n
  for (let f = 0; f < n; f++) {
    const o = f * size
    if (data[o + 7] !== scale) return asBaked(data)
    const put = (c: number, v: number) => {
      out[4 + c * n + f] = v & 0xffff
    }
    for (let j = 0; j < 3; j++) {
      const v = Math.round(data[o + j] * POSITION)
      // Out of 16 bits (two metres from the middle of the keyboard): kept as baked.
      if (v < -32768 || v > 32767) return asBaked(data)
      put(j, v)
    }
    for (let r = 0; r < rotations; r++) {
      const at = r === 0 ? o + 3 : o + 8 + (r - 1) * 4
      let big = 0
      for (let i = 1; i < 4; i++) if (Math.abs(data[at + i]) > Math.abs(data[at + big])) big = i
      const sign = data[at + big] < 0 ? -1 : 1
      const c = 3 + r * 4
      put(c, big)
      let k = 1
      for (let i = 0; i < 4; i++) {
        if (i === big) continue
        put(c + k++, Math.round(((data[at + i] * sign + LIMIT) / (2 * LIMIT)) * STEPS))
      }
    }
  }
  // Each channel as differences from the pose before (mod 2¹⁶).
  for (let c = 0; c < channels; c++) {
    let prev = 0
    for (let f = 0; f < n; f++) {
      const i = 4 + c * n + f
      const v = out[i]
      out[i] = (v - prev) & 0xffff
      prev = v
    }
  }
  const packed = deflateSync(new Uint8Array(out.buffer), { level: 9 })
  // A first byte of 1 marks the packed form.
  const tagged = new Uint8Array(packed.length + 1)
  tagged[0] = 1
  tagged.set(packed, 1)
  return tagged
}

/** Unpacks `packPoses`. */
export function unpackPoses(bytes: Uint8Array): Float32Array {
  const raw = inflateSync(bytes.subarray(1)).slice()
  if (bytes[0] !== 1) return new Float32Array(raw.buffer)
  const u = new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2)
  const scale = new Float32Array(raw.buffer, raw.byteOffset, 1)[0]
  const size = u[2]
  const n = u[3]
  const rotations = (size - 4) / 4
  const channels = 3 + 4 * rotations
  for (let c = 0; c < channels; c++) {
    let prev = 0
    for (let f = 0; f < n; f++) {
      const i = 4 + c * n + f
      prev = (prev + u[i]) & 0xffff
      u[i] = prev
    }
  }
  const data = new Float32Array(n * size)
  const get = (c: number, f: number) => u[4 + c * n + f]
  for (let f = 0; f < n; f++) {
    const o = f * size
    for (let j = 0; j < 3; j++) data[o + j] = ((get(j, f) << 16) >> 16) / POSITION
    data[o + 7] = scale
    for (let r = 0; r < rotations; r++) {
      const at = r === 0 ? o + 3 : o + 8 + (r - 1) * 4
      const c = 3 + r * 4
      const big = get(c, f)
      let k = 1
      let sum = 0
      for (let i = 0; i < 4; i++) {
        if (i === big) continue
        const v = (get(c + k++, f) / STEPS) * 2 * LIMIT - LIMIT
        data[at + i] = v
        sum += v * v
      }
      data[at + big] = Math.sqrt(Math.max(0, 1 - sum))
    }
  }
  return data
}

/** Packed chunks of one hand, in order, packed again as one run of poses. */
export function joinPacked(chunks: Uint8Array[]): Uint8Array {
  const parts = chunks.map(unpackPoses)
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    all.set(p, at)
    at += p.length
  }
  return packPoses(all, all.length / (chunks.length * BAKE_CHUNK))
}

/** A hand's poses packed as one (`joinPacked`), split into its chunks again from chunk `first`. */
export function splitPacked(bytes: Uint8Array, first: number, count: number): Array<{ chunk: number; data: Float32Array }> {
  const all = unpackPoses(bytes)
  const length = all.length / count
  return Array.from({ length: count }, (_, i) => ({ chunk: first + i, data: all.subarray(i * length, (i + 1) * length) }))
}

/** A 53-bit hash of a string (cyrb53), as base 36. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/**
 * A plan as text: JSON that keeps what structured cloning keeps and JSON does not (Maps, Sets, numbers that are not
 * finite and negative zero, undefined, and an object reached by more than one path, such as a contact in both a
 * hand's contacts and its finger's), so the plan read back is the plan that was kept.
 */
export function freeze(value: unknown): string {
  const seen = new Map<object, number>()
  const out = (v: unknown): unknown => {
    if (v === undefined) return { $u: 1 }
    if (typeof v === 'number') return Object.is(v, -0) ? { $n: '-0' } : Number.isFinite(v) ? v : { $n: String(v) }
    if (v === null || typeof v !== 'object') return v
    const id = seen.get(v)
    if (id !== undefined) return { $r: id }
    seen.set(v, seen.size)
    if (Array.isArray(v)) return v.map(out)
    if (v instanceof Map) return { $m: [...v].map(([k, x]) => [out(k), out(x)]) }
    if (v instanceof Set) return { $s: [...v].map(out) }
    if (Object.getPrototypeOf(v) !== Object.prototype) throw new Error(`Cannot keep a ${v.constructor?.name}`)
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      if (k.startsWith('$')) throw new Error(`Cannot keep the key ${k}`)
      o[k] = out(x)
    }
    return o
  }
  return JSON.stringify(out(value))
}

/** Reads back `freeze`. */
export function thaw(text: string): unknown {
  const seen: unknown[] = []
  const back = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v
    if (Array.isArray(v)) {
      const a: unknown[] = []
      seen.push(a)
      for (const x of v) a.push(back(x))
      return a
    }
    const o = v as Record<string, unknown>
    if ('$u' in o) return undefined
    if ('$n' in o) return Number(o.$n)
    if ('$r' in o) return seen[o.$r as number]
    if ('$m' in o) {
      const m = new Map()
      seen.push(m)
      for (const [k, x] of o.$m as unknown[][]) m.set(back(k), back(x))
      return m
    }
    if ('$s' in o) {
      const set = new Set()
      seen.push(set)
      for (const x of o.$s as unknown[]) set.add(back(x))
      return set
    }
    const r: Record<string, unknown> = {}
    seen.push(r)
    for (const k of Object.keys(o)) r[k] = back(o[k])
    return r
  }
  return back(JSON.parse(text))
}

/** Pieces kept; the least recently opened goes first. */
const PIECES = 24

export interface CachedPlan {
  plan: PerformancePlan
  size: Record<Side, number>
}

/** A kept piece read back: its plan, every chunk kept, and the hands kept as one (`joinPacked`). */
export interface Kept extends CachedPlan {
  chunks: Array<{ side: Side; chunk: number; data: Float32Array }>
  joined: Side[]
}

let folder: Promise<FileSystemDirectoryHandle | null> | undefined

/** The kept pieces' folder (one folder each), or null where the file system or its worker writes are unavailable. */
function root(): Promise<FileSystemDirectoryHandle | null> {
  folder ??= (async () => {
    try {
      if (typeof FileSystemFileHandle === 'undefined' || !('createSyncAccessHandle' in FileSystemFileHandle.prototype)) return null
      return await (await navigator.storage.getDirectory()).getDirectoryHandle('hands', { create: true })
    } catch {
      return null
    }
  })()
  return folder
}

async function pieceFolder(key: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
  try {
    return (await (await root())?.getDirectoryHandle(key, { create })) ?? null
  } catch {
    return null
  }
}

async function write(dir: FileSystemDirectoryHandle, name: string, bytes: Uint8Array): Promise<void> {
  const file = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle()
  try {
    file.truncate(0)
    file.write(bytes, { at: 0 })
    file.flush()
  } finally {
    file.close()
  }
}

async function read(dir: FileSystemDirectoryHandle, name: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer())
  } catch {
    return null
  }
}

const now = () => new Uint8Array(Float64Array.of(Date.now()).buffer)

async function names(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const out: string[] = []
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) out.push(name)
  return out
}

/**
 * A piece played before: its plan and what was baked of it, or null. In a folder per piece: `plan`, each chunk as
 * `left.3` (a hand's third second), a hand kept as one as `left` (its first chunk and count, then the poses), and
 * `used`, when it was last opened.
 */
export async function loadKept(key: string): Promise<Kept | null> {
  const dir = await pieceFolder(key, false)
  const plan = dir && (await read(dir, 'plan'))
  if (!dir || !plan) return null
  try {
    const kept = thaw(strFromU8(inflateSync(plan))) as CachedPlan
    const chunks: Kept['chunks'] = []
    const joined: Side[] = []
    for (const name of await names(dir)) {
      const m = /^(left|right)(?:\.(-?\d+))?$/.exec(name)
      const bytes = m && (await read(dir, name))
      if (!m || !bytes) continue
      const side = m[1] as Side
      try {
        if (m[2] !== undefined) chunks.push({ side, chunk: Number(m[2]), data: unpackPoses(bytes) })
        else {
          const [first, count] = new Int32Array(bytes.slice(0, 8).buffer)
          for (const c of splitPacked(bytes.subarray(8), first, count)) chunks.push({ side, ...c })
          joined.push(side)
        }
      } catch {
        // Cut short (the page closed while it was written): baked again.
      }
    }
    await write(dir, 'used', now()).catch(() => {})
    return { ...kept, chunks, joined }
  } catch {
    return null
  }
}

/** Keeps a piece's whole plan, and lets the least recently opened pieces go. */
export async function keepPlan(key: string, plan: CachedPlan): Promise<void> {
  const dir = await pieceFolder(key, true)
  if (!dir) return
  try {
    await write(dir, 'plan', deflateSync(strToU8(freeze(plan)), { level: 6 }))
    await write(dir, 'used', now())
    await trim()
  } catch {
    // Full or unavailable: the hands are baked again next time.
  }
}

/** Keeps a packed chunk (`packPoses`). */
export async function keepChunk(key: string, side: Side, chunk: number, packed: Uint8Array): Promise<void> {
  const dir = await pieceFolder(key, true)
  if (dir) await write(dir, `${side}.${chunk}`, packed).catch(() => {})
}

/** A hand baked through: its chunks packed again as one (`joinPacked`), in their place. */
export async function joinKept(key: string, side: Side, first: number, count: number): Promise<void> {
  const dir = await pieceFolder(key, false)
  if (!dir) return
  const chunks: Uint8Array[] = []
  for (let k = first; k < first + count; k++) {
    const bytes = await read(dir, `${side}.${k}`)
    // One missing (not kept, or the piece let go): left as it is.
    if (!bytes) return
    chunks.push(bytes)
  }
  try {
    const joined = joinPacked(chunks)
    const out = new Uint8Array(8 + joined.length)
    out.set(new Uint8Array(Int32Array.of(first, count).buffer))
    out.set(joined, 8)
    await write(dir, side, out)
    for (let k = first; k < first + count; k++) await dir.removeEntry(`${side}.${k}`).catch(() => {})
  } catch {
    // As above.
  }
}

/** Keeps the most recently opened pieces. */
async function trim(): Promise<void> {
  const dir = await root()
  if (!dir) return
  const pieces: Array<{ name: string; at: number }> = []
  for (const name of await names(dir)) {
    const piece = await pieceFolder(name, false)
    const used = piece && (await read(piece, 'used'))
    pieces.push({ name, at: used?.length === 8 ? new Float64Array(used.slice().buffer)[0] : 0 })
  }
  pieces.sort((a, b) => b.at - a.at)
  for (const { name } of pieces.slice(PIECES)) await dir.removeEntry(name, { recursive: true }).catch(() => {})
}
