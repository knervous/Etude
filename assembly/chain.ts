// The finger solve of src/hands/chain.ts (solveChain) in AssemblyScript, built to src/hands/kernel.wasm by
// `npm run kernel` (-O2, SIMD). The TypeScript is the reference: same passes, scan table and false position; the
// tip's lowest point is summed four skin points at a time in f32, which moves it by under a micrometre.
//
// A chain, as f64 at its pointer (written by src/hands/kernel.ts, then `prepare`):
//   0 hinges  1 skin points  2 softness  3–4 pad direction (y, z)  5–6 curl range  7–8 flex range
//   9–10 spread range  11 spread sign  12 roll sign  13 thumb (0/1)  14 thumb roll gain
//   15–18 spread taper (plateau, end, floor, drop)  19–21 pad contact (prepare)  22 skin points rounded up to 4
//   23… per hinge 13: position, rest rotation (3×3 row-major), share of the curl
//   then the scan table: 12 rows of 16 (element e of the composite transform at scan curl i: row e, lane i)
//   then the skin as f64 x[], y[], z[] (padded by repeating the first point)
//   then the skin as f32 x[], y[], z[] and a lane mask (1 real, 0 padding)

const HEAD: i32 = 23
const HINGE: i32 = 13

let C: usize = 0
let NH: i32 = 0
let NS: i32 = 0
let NSP: i32 = 0
let SCAN: usize = 0
let SK64: usize = 0
let SK32: usize = 0

let cx: f64 = 0
let cy: f64 = 0
let cz: f64 = 0
let vx: f64 = 0
let vy: f64 = 0
let vz: f64 = 0
let r0: f64 = 1
let r1: f64 = 0
let r2: f64 = 0
let r3: f64 = 0
let r4: f64 = 1
let r5: f64 = 0
let r6: f64 = 0
let r7: f64 = 0
let r8: f64 = 1

const AF: usize = memory.data(12 * 8, 16)
const SR: usize = memory.data(16 * 8, 16)

function g(i: i32): f64 {
  return load<f64>(C + (<usize>i << 3))
}

/** Bytes a chain needs. */
export function chainBytes(hinges: i32, points: i32): i32 {
  const padded = (points + 3) & ~3
  return (HEAD + hinges * HINGE + 12 * 16 + 3 * padded) * 8 + 4 * padded * 4
}

/** Where the kernel's own data ends: chains go after it. */
export function heapBase(): usize {
  return __heap_base
}

function bind(chain: usize): void {
  C = chain
  NH = <i32>g(0)
  NS = <i32>g(1)
  NSP = <i32>g(22)
  SCAN = C + (<usize>(HEAD + NH * HINGE) << 3)
  SK64 = SCAN + 12 * 16 * 8
  SK32 = SK64 + (<usize>(3 * NSP) << 3)
}

/** Once the header, hinges and f64 skin are written: the f32 skin and mask, the scan table and the pad contact. */
export function prepare(chain: usize): void {
  bind(chain)
  for (let i = 0; i < NSP; i++) {
    for (let a = 0; a < 3; a++) store<f32>(SK32 + (<usize>(a * NSP + i) << 2), <f32>load<f64>(SK64 + (<usize>(a * NSP + i) << 3)))
    store<f32>(SK32 + (<usize>(3 * NSP + i) << 2), i < NS ? 1 : 0)
  }
  const lo = g(5)
  const hi = g(6)
  for (let i = 0; i < 16; i++) {
    affineAt(i <= 12 ? lo + ((hi - lo) * <f64>i) / 12 : hi)
    for (let e = 0; e < 12; e++) store<f64>(SCAN + (<usize>(e * 16 + i) << 3), load<f64>(AF + (<usize>e << 3)))
  }
  supportScalar(0, g(3), g(4))
  store<f64>(C + 19 * 8, cx)
  store<f64>(C + 20 * 8, cy)
  store<f64>(C + 21 * 8, cz)
}

/** The hinges' composite transform at a curl (contact frame → root frame), into AF. */
function affineAt(curl: f64): void {
  let R0: f64 = 1, R1: f64 = 0, R2: f64 = 0, R3: f64 = 0, R4: f64 = 1, R5: f64 = 0, R6: f64 = 0, R7: f64 = 0, R8: f64 = 1
  let T0: f64 = 0, T1: f64 = 0, T2: f64 = 0
  for (let i = NH - 1; i >= 0; i--) {
    const b = HEAD + i * HINGE
    const th = curl * g(b + 12)
    const c = Math.cos(th)
    const s = Math.sin(th)
    const m0 = g(b + 3), m1 = g(b + 4) * c + g(b + 5) * s, m2 = -g(b + 4) * s + g(b + 5) * c
    const m3 = g(b + 6), m4 = g(b + 7) * c + g(b + 8) * s, m5 = -g(b + 7) * s + g(b + 8) * c
    const m6 = g(b + 9), m7 = g(b + 10) * c + g(b + 11) * s, m8 = -g(b + 10) * s + g(b + 11) * c
    const n0 = m0 * R0 + m1 * R3 + m2 * R6, n1 = m0 * R1 + m1 * R4 + m2 * R7, n2 = m0 * R2 + m1 * R5 + m2 * R8
    const n3 = m3 * R0 + m4 * R3 + m5 * R6, n4 = m3 * R1 + m4 * R4 + m5 * R7, n5 = m3 * R2 + m4 * R5 + m5 * R8
    const n6 = m6 * R0 + m7 * R3 + m8 * R6, n7 = m6 * R1 + m7 * R4 + m8 * R7, n8 = m6 * R2 + m7 * R5 + m8 * R8
    const u0 = m0 * T0 + m1 * T1 + m2 * T2 + g(b), u1 = m3 * T0 + m4 * T1 + m5 * T2 + g(b + 1), u2 = m6 * T0 + m7 * T1 + m8 * T2 + g(b + 2)
    R0 = n0; R1 = n1; R2 = n2; R3 = n3; R4 = n4; R5 = n5; R6 = n6; R7 = n7; R8 = n8; T0 = u0; T1 = u1; T2 = u2
  }
  store<f64>(AF, R0, 0); store<f64>(AF, R1, 8); store<f64>(AF, R2, 16); store<f64>(AF, R3, 24)
  store<f64>(AF, R4, 32); store<f64>(AF, R5, 40); store<f64>(AF, R6, 48); store<f64>(AF, R7, 56)
  store<f64>(AF, R8, 64); store<f64>(AF, T0, 72); store<f64>(AF, T1, 80); store<f64>(AF, T2, 88)
}

/** Where the contact sits in the root's frame at a curl, into (vx, vy, vz). */
function contactInRoot(curl: f64): void {
  let x = cx, y = cy, z = cz
  for (let i = NH - 1; i >= 0; i--) {
    const b = HEAD + i * HINGE
    const th = curl * g(b + 12)
    const c = Math.cos(th)
    const s = Math.sin(th)
    const ry = y * c - z * s
    const rz = y * s + z * c
    const nx = g(b + 3) * x + g(b + 4) * ry + g(b + 5) * rz + g(b)
    const ny = g(b + 6) * x + g(b + 7) * ry + g(b + 8) * rz + g(b + 1)
    const nz = g(b + 9) * x + g(b + 10) * ry + g(b + 11) * rz + g(b + 2)
    x = nx; y = ny; z = nz
  }
  vx = x; vy = y; vz = z
}

function reach(curl: f64): f64 {
  contactInRoot(curl)
  return Math.sqrt(vx * vx + vy * vy + vz * vz)
}

/** The tip's smoothed lowest point along (dx, dy, dz) in f64, one point at a time, into (cx, cy, cz). */
function supportScalar(dx: f64, dy: f64, dz: f64): void {
  const xs = SK64, ys = SK64 + (<usize>NSP << 3), zs = SK64 + (<usize>(2 * NSP) << 3)
  let top = -Infinity
  for (let i = 0; i < NS; i++) {
    const o = <usize>i << 3
    const d = load<f64>(xs + o) * dx + load<f64>(ys + o) * dy + load<f64>(zs + o) * dz
    if (d > top) top = d
  }
  const soft = g(2)
  const cut = top - 30 * soft
  let sum: f64 = 0, x: f64 = 0, y: f64 = 0, z: f64 = 0
  for (let i = 0; i < NS; i++) {
    const o = <usize>i << 3
    const px = load<f64>(xs + o), py = load<f64>(ys + o), pz = load<f64>(zs + o)
    const dot = px * dx + py * dy + pz * dz
    if (dot < cut) continue
    const w = Math.exp((dot - top) / soft)
    sum += w
    x += w * px
    y += w * py
    z += w * pz
  }
  x /= sum; y /= sum; z /= sum
  const s = top + soft * Math.log(sum) - (x * dx + y * dy + z * dz)
  cx = x + dx * s; cy = y + dy * s; cz = z + dz * s
}

/** e^x for four f32 lanes, x in [−30, 0] (the Cephes expf polynomial). */
function exp4(x: v128): v128 {
  const n = f32x4.nearest(f32x4.mul(x, f32x4.splat(1.44269504)))
  let r = f32x4.sub(x, f32x4.mul(n, f32x4.splat(0.693359375)))
  r = f32x4.sub(r, f32x4.mul(n, f32x4.splat(-2.12194440e-4)))
  const r2 = f32x4.mul(r, r)
  let p = f32x4.splat(1.9875691500e-4)
  p = f32x4.add(f32x4.mul(p, r), f32x4.splat(1.3981999507e-3))
  p = f32x4.add(f32x4.mul(p, r), f32x4.splat(8.3334519073e-3))
  p = f32x4.add(f32x4.mul(p, r), f32x4.splat(4.1665795894e-2))
  p = f32x4.add(f32x4.mul(p, r), f32x4.splat(1.6666665459e-1))
  p = f32x4.add(f32x4.mul(p, r), f32x4.splat(5.0000001201e-1))
  p = f32x4.add(f32x4.add(f32x4.mul(p, r2), r), f32x4.splat(1.0))
  const pow = i32x4.shl(i32x4.add(i32x4.trunc_sat_f32x4_s(n), i32x4.splat(127)), 23)
  return f32x4.mul(p, pow)
}

/** The tip's smoothed lowest point along (dx, dy, dz), four f32 points at a time, into (cx, cy, cz). */
function support(dx: f64, dy: f64, dz: f64): void {
  const xs = SK32, ys = SK32 + (<usize>NSP << 2), zs = SK32 + (<usize>(2 * NSP) << 2), mask = SK32 + (<usize>(3 * NSP) << 2)
  const DX = f32x4.splat(<f32>dx), DY = f32x4.splat(<f32>dy), DZ = f32x4.splat(<f32>dz)
  // Padding repeats a real point, so it leaves the highest unchanged.
  let m = f32x4.splat(-Infinity)
  for (let i = 0; i < NSP; i += 4) {
    const o = <usize>i << 2
    m = f32x4.max(m, f32x4.add(f32x4.add(f32x4.mul(v128.load(xs + o), DX), f32x4.mul(v128.load(ys + o), DY)), f32x4.mul(v128.load(zs + o), DZ)))
  }
  const top: f32 = Mathf.max(Mathf.max(f32x4.extract_lane(m, 0), f32x4.extract_lane(m, 1)), Mathf.max(f32x4.extract_lane(m, 2), f32x4.extract_lane(m, 3)))
  const soft = <f32>g(2)
  const TOP = f32x4.splat(top), INV = f32x4.splat(1 / soft), LIM = f32x4.splat(-30)
  let S = f32x4.splat(0), X = f32x4.splat(0), Y = f32x4.splat(0), Z = f32x4.splat(0)
  for (let i = 0; i < NSP; i += 4) {
    const o = <usize>i << 2
    const px = v128.load(xs + o), py = v128.load(ys + o), pz = v128.load(zs + o)
    const u = f32x4.mul(f32x4.sub(f32x4.add(f32x4.add(f32x4.mul(px, DX), f32x4.mul(py, DY)), f32x4.mul(pz, DZ)), TOP), INV)
    // Points more than 30 softness lengths above the lowest weigh under e⁻³⁰: left out, as is padding.
    const w = f32x4.mul(v128.and(exp4(f32x4.max(u, LIM)), f32x4.ge(u, LIM)), v128.load(mask + o))
    S = f32x4.add(S, w)
    X = f32x4.add(X, f32x4.mul(w, px))
    Y = f32x4.add(Y, f32x4.mul(w, py))
    Z = f32x4.add(Z, f32x4.mul(w, pz))
  }
  const sum = <f64>f32x4.extract_lane(S, 0) + <f64>f32x4.extract_lane(S, 1) + <f64>f32x4.extract_lane(S, 2) + <f64>f32x4.extract_lane(S, 3)
  const x = (<f64>f32x4.extract_lane(X, 0) + <f64>f32x4.extract_lane(X, 1) + <f64>f32x4.extract_lane(X, 2) + <f64>f32x4.extract_lane(X, 3)) / sum
  const y = (<f64>f32x4.extract_lane(Y, 0) + <f64>f32x4.extract_lane(Y, 1) + <f64>f32x4.extract_lane(Y, 2) + <f64>f32x4.extract_lane(Y, 3)) / sum
  const z = (<f64>f32x4.extract_lane(Z, 0) + <f64>f32x4.extract_lane(Z, 1) + <f64>f32x4.extract_lane(Z, 2) + <f64>f32x4.extract_lane(Z, 3)) / sum
  const s = <f64>top + <f64>soft * Math.log(sum) - (x * dx + y * dy + z * dz)
  cx = x + dx * s; cy = y + dy * s; cz = z + dz * s
}

/** The reach at the 13 scan curls from the table, two at a time, into SR. */
function scan(): void {
  const CX = f64x2.splat(cx), CY = f64x2.splat(cy), CZ = f64x2.splat(cz)
  for (let i = 0; i < 14; i += 2) {
    const S = SCAN + (<usize>i << 3)
    const x = f64x2.add(f64x2.add(f64x2.add(f64x2.mul(v128.load(S), CX), f64x2.mul(v128.load(S + 128), CY)), f64x2.mul(v128.load(S + 256), CZ)), v128.load(S + 1152))
    const y = f64x2.add(f64x2.add(f64x2.add(f64x2.mul(v128.load(S + 384), CX), f64x2.mul(v128.load(S + 512), CY)), f64x2.mul(v128.load(S + 640), CZ)), v128.load(S + 1280))
    const z = f64x2.add(f64x2.add(f64x2.add(f64x2.mul(v128.load(S + 768), CX), f64x2.mul(v128.load(S + 896), CY)), f64x2.mul(v128.load(S + 1024), CZ)), v128.load(S + 1408))
    v128.store(SR + (<usize>i << 3), f64x2.sqrt(f64x2.add(f64x2.add(f64x2.mul(x, x), f64x2.mul(y, y)), f64x2.mul(z, z))))
  }
}

/** chain.ts curlFor: the least curl in [lo, hi] reaching `want`, else the curl of longest reach. Leaves SR. */
function curlFor(lo: f64, hi: f64, want: f64): f64 {
  if (lo == g(5) && hi == g(6)) scan()
  else for (let i = 0; i <= 12; i++) store<f64>(SR + (<usize>i << 3), reach(lo + ((hi - lo) * <f64>i) / 12))
  let top = lo
  let best = load<f64>(SR)
  for (let i = 1; i <= 12; i++) {
    const r = load<f64>(SR + (<usize>i << 3))
    if (r > best) {
      best = r
      top = lo + ((hi - lo) * <f64>i) / 12
    }
  }
  if (want >= best) return top
  const rising = load<f64>(SR) <= want
  if (!rising && load<f64>(SR, 96) >= want) return hi
  let a = rising ? lo : top
  let b = rising ? top : hi
  let fa = reach(a) - want
  let fb = reach(b) - want
  let side = 0
  for (let i = 0; i < 30; i++) {
    const c = (a * fb - b * fa) / (fb - fa)
    const fc = reach(c) - want
    if (Math.abs(fc) < 1e-10 || Math.abs(b - a) < 1e-9) return c
    if ((fc < 0) == (fa < 0)) {
      a = c; fa = fc
      if (side == -1) fb /= 2
      side = -1
    } else {
      b = c; fb = fc
      if (side == 1) fa /= 2
      side = 1
    }
  }
  return (a + b) / 2
}

function spreadScale(deg: f64): f64 {
  const t = (Math.max(0, deg) - g(15)) / (g(16) - g(15))
  return t <= 0 ? 1 : Math.max(g(17), 1 - g(18) * Math.min(1, t))
}

function thumbRoll(across: f64, palmar: f64): f64 {
  const theta = Math.hypot(across, palmar)
  if (theta < 1e-9) return 0
  const deg = Math.PI / 180
  const azi = Math.atan2(across, -palmar)
  return g(14) * theta * Math.tan(36.57 * deg * Math.cos(azi - 134.5 * deg) + 7.5 * deg)
}

/** The root's turn Rz(spread · sign) · Rx(flex) · Ry(twist) into (r0 … r8). */
function rootMatrix(flex: f64, spread: f64, twist: f64): void {
  const a = spread * g(11)
  const ca = Math.cos(a), sa = Math.sin(a)
  const cb = Math.cos(flex), sb = Math.sin(flex)
  const m0 = ca, m1 = -sa * cb, m2 = sa * sb
  const m3 = sa, m4 = ca * cb, m5 = -ca * sb
  const m6: f64 = 0, m7 = sb, m8 = cb
  if (twist != 0) {
    const cc = Math.cos(twist), sc = Math.sin(twist)
    r0 = m0 * cc - m2 * sc; r1 = m1; r2 = m0 * sc + m2 * cc
    r3 = m3 * cc - m5 * sc; r4 = m4; r5 = m3 * sc + m5 * cc
    r6 = m6 * cc - m8 * sc; r7 = m7; r8 = m6 * sc + m8 * cc
    return
  }
  r0 = m0; r1 = m1; r2 = m2; r3 = m3; r4 = m4; r5 = m5; r6 = m6; r7 = m7; r8 = m8
}

/** The tip's lowest point along down (root rest frame) for the root's turn and a curl, into (cx, cy, cz). */
function lowest(curl: f64, dx: f64, dy: f64, dz: f64): void {
  let x = r0 * dx + r3 * dy + r6 * dz
  let y = r1 * dx + r4 * dy + r7 * dz
  let z = r2 * dx + r5 * dy + r8 * dz
  for (let i = 0; i < NH; i++) {
    const b = HEAD + i * HINGE
    const tx = g(b + 3) * x + g(b + 6) * y + g(b + 9) * z
    const ty = g(b + 4) * x + g(b + 7) * y + g(b + 10) * z
    const tz = g(b + 5) * x + g(b + 8) * y + g(b + 11) * z
    const th = curl * g(b + 12)
    const c = Math.cos(th), s = Math.sin(th)
    x = tx
    y = ty * c + tz * s
    z = -ty * s + tz * c
  }
  const n = Math.sqrt(x * x + y * y + z * z)
  support(x / n, y / n, z / n)
}

function clamp(v: f64, lo: f64, hi: f64): f64 {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * chain.ts solveChain for a target and down in the root's rest frame. Writes 12 f64 at out: flex, spread, curl,
 * twist, miss, want, reachMin, reachMax, clamped (0/1), and where the contact landed (x y z).
 */
export function solveChain(chain: usize, tx: f64, ty: f64, tz: f64, dx: f64, dy: f64, dz: f64, octave: f64, out: usize): void {
  if (chain != C) bind(chain)
  const want = Math.sqrt(tx * tx + ty * ty + tz * tz)
  const thumb = g(13) != 0
  const curlMin = thumb ? g(5) * (1 - octave) : g(5)
  cx = g(19); cy = g(20); cz = g(21)
  let flex: f64 = 0, spread: f64 = 0, curl: f64 = 0, twist: f64 = 0, clamped: f64 = 0
  for (let pass = 0; pass < 3; pass++) {
    curl = curlFor(curlMin, g(6), want)
    contactInRoot(curl)
    let px = vx, pz = vz
    const py = vy
    if (twist != 0) {
      const c = Math.cos(twist), s = Math.sin(twist)
      const nx = c * px + s * pz
      pz = -s * px + c * pz
      px = nx
    }
    const scale = Math.sqrt(px * px + py * py + pz * pz) / Math.max(1e-12, want)
    const sx = tx * scale, sy = ty * scale, sz = tz * scale
    const r = Math.hypot(py, pz)
    const phi = Math.atan2(pz, py)
    const flexRaw = Math.asin(clamp(sz / Math.max(1e-12, r), -1, 1)) - phi
    flex = clamp(flexRaw, g(7), g(8))
    const yz = r * Math.cos(flex + phi)
    const local = Math.atan2(sy, sx) - Math.atan2(yz, px)
    const spreadRaw = Math.atan2(Math.sin(local), Math.cos(local)) * g(11)
    const k = thumb ? 1 : spreadScale((flex * 180) / Math.PI)
    spread = clamp(spreadRaw, g(9) * k, g(10) * k)
    clamped = flex != flexRaw || spread != spreadRaw || curl == curlMin || curl == g(6) ? 1 : 0
    if (pass == 2) break
    if (thumb) twist = thumbRoll(flex, spread) * g(12)
    rootMatrix(flex, spread, twist)
    lowest(curl, dx, dy, dz)
  }
  // The last pass's scan, over [curlMin, curl max].
  const reachMin = load<f64>(SR, 96)
  const reachMax = load<f64>(SR)
  rootMatrix(flex, spread, twist)
  lowest(curl, dx, dy, dz)
  contactInRoot(curl)
  const ax = r0 * vx + r1 * vy + r2 * vz
  const ay = r3 * vx + r4 * vy + r5 * vz
  const az = r6 * vx + r7 * vy + r8 * vz
  store<f64>(out, flex); store<f64>(out, spread, 8); store<f64>(out, curl, 16); store<f64>(out, twist, 24)
  store<f64>(out, Math.sqrt((ax - tx) * (ax - tx) + (ay - ty) * (ay - ty) + (az - tz) * (az - tz)), 32)
  store<f64>(out, want, 40); store<f64>(out, reachMin, 48); store<f64>(out, reachMax, 56)
  store<f64>(out, clamped, 64); store<f64>(out, ax, 72); store<f64>(out, ay, 80); store<f64>(out, az, 88)
}
