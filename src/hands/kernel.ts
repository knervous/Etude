import kernelUrl from './kernel.wasm?url'
import { setChainKernel, type ChainData } from './chain'
import { SPREAD_TAPER, THUMB_ROLL_GAIN } from './limits'

/**
 * The finger solve (chain.ts, solveChain) as WebAssembly: assembly/chain.ts, built to kernel.wasm by
 * `npm run kernel` (-O2, SIMD). About five times as fast as the TypeScript, which stays the reference and the
 * fallback wherever WebAssembly SIMD is missing.
 */
interface Exports {
  memory: WebAssembly.Memory
  heapBase(): number
  chainBytes(hinges: number, points: number): number
  prepare(chain: number): void
  solveChain(chain: number, tx: number, ty: number, tz: number, dx: number, dy: number, dz: number, octave: number, out: number): void
}

/** Chains are written once each; past this much memory they are all dropped and written again as needed. */
const LIMIT = 8 << 20

let k: Exports | null = null
let base = 0
let top = 0
let out = 0
let f64 = new Float64Array(0)
let result = new Float64Array(0)
let placed = new WeakMap<ChainData, number>()
let loading: Promise<boolean> | null = null

function views(): void {
  f64 = new Float64Array(k!.memory.buffer)
  result = f64.subarray(out / 8, out / 8 + 12)
}

function alloc(bytes: number): number {
  const at = top
  top = (top + bytes + 15) & ~15
  const have = k!.memory.buffer.byteLength
  if (top > have) k!.memory.grow(Math.ceil((top - have) / 65536))
  views()
  return at
}

/** Writes a chain into the kernel's memory (once). */
function chainAt(d: ChainData): number {
  let p = placed.get(d)
  if (p !== undefined) return p
  if (top > LIMIT) {
    top = base
    placed = new WeakMap()
  }
  const nh = d.hinges.length
  const ns = d.skin.length / 3
  const nsp = (ns + 3) & ~3
  p = alloc(k!.chainBytes(nh, ns))
  const i = p / 8
  const pl = Math.hypot(d.pad[0], d.pad[1])
  f64.set([
    nh, ns, d.soft, d.pad[0] / pl, d.pad[1] / pl, d.curl[0], d.curl[1], d.flex[0], d.flex[1], d.spread[0], d.spread[1],
    d.spreadSign, d.rollSign, d.thumb ? 1 : 0, THUMB_ROLL_GAIN, SPREAD_TAPER.plateau, SPREAD_TAPER.end, SPREAD_TAPER.floor,
    SPREAD_TAPER.drop, 0, 0, 0, nsp,
  ], i)
  d.hinges.forEach((h, j) => {
    const { x, y, z, w } = h.rest
    f64.set([
      h.pos.x, h.pos.y, h.pos.z,
      1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
      2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
      2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
      h.share,
    ], i + 23 + j * 13)
  })
  const skin = i + 23 + nh * 13 + 12 * 16
  for (let j = 0; j < nsp; j++) {
    const q = j < ns ? j : 0
    f64[skin + j] = d.skin[q * 3]
    f64[skin + nsp + j] = d.skin[q * 3 + 1]
    f64[skin + 2 * nsp + j] = d.skin[q * 3 + 2]
  }
  k!.prepare(p)
  placed.set(d, p)
  return p
}

function solve(d: ChainData, tx: number, ty: number, tz: number, dx: number, dy: number, dz: number, octave: number): Float64Array {
  k!.solveChain(chainAt(d), tx, ty, tz, dx, dy, dz, octave, out)
  return result
}

/**
 * Loads the kernel and routes every finger solve through it. Resolves false (the TypeScript solve stays) where
 * WebAssembly or its SIMD is unavailable. `bytes` for tests, which have no server to fetch from.
 */
export function initKernel(bytes?: BufferSource): Promise<boolean> {
  loading ??= (async () => {
    try {
      if (typeof WebAssembly !== 'object') return false
      const source = bytes ?? (await (await fetch(kernelUrl)).arrayBuffer())
      if (!WebAssembly.validate(source)) return false
      const { instance } = await WebAssembly.instantiate(source, { env: { abort: () => { throw new Error('hand kernel abort') } } })
      k = instance.exports as unknown as Exports
      top = (k.heapBase() + 15) & ~15
      out = alloc(96)
      base = top
      setChainKernel(solve)
      return true
    } catch {
      return false
    }
  })()
  return loading
}

/** Back to the TypeScript solve (tests). */
export function dropKernel(): void {
  setChainKernel(null)
  k = null
  loading = null
  placed = new WeakMap()
}
