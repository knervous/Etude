import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, DoubleSide, Group, InstancedMesh,
  LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Quaternion, type Raycaster, SRGBColorSpace,
  Sprite, SpriteMaterial, Vector3,
} from 'three'
import { isBlack, keyCenter, keyWidth, KEYS } from '../hands/keyboard'
import type { Result } from '../practice/engine'
import { pitchClassName } from '../score/pitch'
import type { PedalSpan, Score, ScoreNote } from '../score/types'

/**
 * Falling notes in 3D: a lane rises behind the keyboard and every note slides down it onto the back edge of
 * its key, reaching the keys exactly at its onset. While a note sounds its key lights in the note's colour and
 * a glow sits where it crosses onto the keys. Each note carries its name, as written (F♯ in a sharp key).
 *
 * Score time maps to distance along the lane; nothing here keeps state between frames beyond reused buffers,
 * so seeking and scrubbing show the right picture at once. Each key can also have its own lane up the roll
 * (`paintLanes`): a strip as wide as the key, lit as the key is, fading out towards the top.
 */

export const NOTE_COLORS = {
  right: '#5b8def',
  left: '#b07cf7',
  single: '#38bdf8',
  other: '#5f6b7d',
  good: '#22c55e',
  close: '#f5a524',
  missed: '#ef4444',
}

export interface HighwayFrame {
  /** Score time at the keys (the engine position). */
  t: number
  /** How much score time the lane shows ahead of the keys. */
  ahead: number
  score: Score
  /** Staves whose notes are drawn in their hand's colour. */
  practised: ReadonlySet<number>
  /** Staves not drawn at all (the other hand when practising one). */
  hidden: ReadonlySet<number>
  results: ReadonlyMap<string, Result>
  handOf: (staff: number) => 'right' | 'left' | null
  labels: boolean
  /** Label size as a sprite scale with size attenuation off: labels keep the same size on screen. */
  labelScale: number
  /** The sustain pedal as marked, drawn as a strip at `pedalX` (mm), coming down with the notes. */
  pedal?: readonly PedalSpan[]
  pedalX?: number
}

/** The pedal strip: teal, apart from the hands' blue and purple and the hints' amber. */
export const PEDAL_COLOR = '#4fb6a3'

/** Notes sounding at the keys this frame, by pitch, with their colour. */
export type Sounding = Map<number, string>

const MAX_NOTES = 1536
const MAX_LABELS = 256
const MAX_BEATS = 96
const MAX_PEDALS = 64
const THICK = 7
const deg = Math.PI / 180
const KEY_COUNT = KEYS.highest - KEYS.lowest + 1
/** A key's lane: from the keys, part way up, and the top; its strength (alpha) at each, as a share of the key's. */
const LANE_ROWS: Array<[number, number]> = [[0, 1], [0.45, 0.55], [1, 0]]
/** Lane strength at the keys: an unlit white key, an unlit black key (dark, over the white lanes), and a lit key. */
const LANE_WHITE = 0.2
const LANE_BLACK = 0.55
const LANE_LIT = 0.7

export class NoteHighway {
  readonly group = new Group()
  /** Lane length in mm and its rise from the horizontal. */
  length = 520
  readonly tilt = 62 * deg
  private notes: InstancedMesh
  /** The pitch of each drawn note, by instance, so a click on one can play it. */
  private pitches = new Int16Array(MAX_NOTES)
  private glows: InstancedMesh
  private pedals: InstancedMesh
  private labels: Sprite[] = []
  private textures = new Map<string, Texture2D>()
  private beats: LineSegments
  private lane: Mesh
  private keyLanes: Mesh
  /** Each key's lane, as the vertices it starts at: white keys first, so the black keys' lanes lie over them. */
  private laneStart = new Map<number, number>()
  private boundary: Mesh
  private readonly dir = new Vector3()
  private readonly normal = new Vector3()
  private readonly origin = new Vector3(0, 1.5, -KEYS.whiteLength)
  private readonly rot = new Quaternion()

  constructor() {
    this.dir.set(0, Math.sin(this.tilt), -Math.cos(this.tilt))
    this.normal.set(0, Math.cos(this.tilt), Math.sin(this.tilt))
    this.rot.setFromAxisAngle(new Vector3(1, 0, 0), -(90 * deg - this.tilt))

    const lo = keyCenter(KEYS.lowest) - 30
    const hi = keyCenter(KEYS.highest) + 30
    this.lane = new Mesh(new PlaneGeometry(1, 1), new MeshStandardMaterial({ color: 0x0c1016, roughness: 0.9, metalness: 0, transparent: true, opacity: 0.92 }))
    this.lane.receiveShadow = true
    this.lane.renderOrder = -1
    this.group.add(this.lane)
    this.layLane(lo, hi)

    const rows = LANE_ROWS.length
    const lanes = new BufferGeometry()
    lanes.setAttribute('position', new BufferAttribute(new Float32Array(KEY_COUNT * rows * 2 * 3), 3))
    lanes.setAttribute('color', new BufferAttribute(new Float32Array(KEY_COUNT * rows * 2 * 4), 4))
    const index: number[] = []
    const order = [...Array(KEY_COUNT).keys()].map((i) => KEYS.lowest + i).sort((a, b) => Number(isBlack(a)) - Number(isBlack(b)))
    order.forEach((pitch, k) => {
      const v = k * rows * 2
      this.laneStart.set(pitch, v)
      for (let r = 0; r < rows - 1; r++) {
        const a = v + r * 2
        index.push(a, a + 1, a + 3, a, a + 3, a + 2)
      }
    })
    lanes.setIndex(index)
    this.keyLanes = new Mesh(lanes, new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide }))
    this.keyLanes.visible = false
    this.keyLanes.frustumCulled = false
    this.group.add(this.keyLanes)
    this.layKeyLanes()

    this.notes = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ roughness: 0.38, metalness: 0.05 }), MAX_NOTES)
    this.notes.count = 0
    this.notes.frustumCulled = false
    this.group.add(this.notes)

    this.glows = new InstancedMesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, map: glowTexture() }), 128)
    this.glows.count = 0
    this.glows.frustumCulled = false
    this.glows.renderOrder = 3
    this.group.add(this.glows)

    this.pedals = new InstancedMesh(
      new BoxGeometry(1, 1, 1),
      new MeshStandardMaterial({ color: PEDAL_COLOR, emissive: PEDAL_COLOR, emissiveIntensity: 0.25, roughness: 0.5, transparent: true, opacity: 0.85 }),
      MAX_PEDALS,
    )
    this.pedals.count = 0
    this.pedals.frustumCulled = false
    this.group.add(this.pedals)

    const beatGeo = new BufferGeometry()
    beatGeo.setAttribute('position', new BufferAttribute(new Float32Array(MAX_BEATS * 6), 3))
    beatGeo.setAttribute('color', new BufferAttribute(new Float32Array(MAX_BEATS * 6), 3))
    this.beats = new LineSegments(beatGeo, new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 }))
    this.beats.frustumCulled = false
    this.group.add(this.beats)

    // The line where notes reach the keys.
    this.boundary = new Mesh(new BoxGeometry(hi - lo, 1.2, 1.2), new MeshBasicMaterial({ color: 0xdfe8ff, transparent: true, opacity: 0.35 }))
    this.boundary.position.set((lo + hi) / 2, this.origin.y + 0.6, this.origin.z)
    this.group.add(this.boundary)

    for (let i = 0; i < MAX_LABELS; i++) {
      const s = new Sprite(new SpriteMaterial({ transparent: true, depthWrite: false, sizeAttenuation: false }))
      s.visible = false
      s.renderOrder = 4
      this.labels.push(s)
      this.group.add(s)
    }
  }

  private layLane(lo: number, hi: number): void {
    const mid = this.origin.clone().addScaledVector(this.dir, this.length / 2)
    this.lane.position.set((lo + hi) / 2, mid.y - 1, mid.z)
    // The plane's own y runs along the lane and its normal faces up off it, like a note's length and thickness.
    this.lane.quaternion.copy(this.rot)
    this.lane.scale.set(hi - lo, this.length, 1)
  }

  /** Sets the lane length (mm), e.g. to suit the view's shape. */
  setLength(mm: number): void {
    if (Math.abs(mm - this.length) < 1) return
    this.length = mm
    this.layLane(keyCenter(KEYS.lowest) - 30, keyCenter(KEYS.highest) + 30)
    this.layKeyLanes()
  }

  /** The keys' lanes on the lane's surface, under the notes and the beat lines: black keys' a little above white keys'. */
  private layKeyLanes(): void {
    const pos = this.keyLanes.geometry.getAttribute('position') as BufferAttribute
    const p = new Vector3()
    for (const [pitch, v] of this.laneStart) {
      const half = keyWidth(pitch) / 2
      const x = keyCenter(pitch)
      LANE_ROWS.forEach(([share], r) => {
        this.at(0, share * this.length, isBlack(pitch) ? 0.2 : 0.1, p)
        pos.setXYZ(v + r * 2, x - half, p.y, p.z)
        pos.setXYZ(v + r * 2 + 1, x + half, p.y, p.z)
      })
    }
    pos.needsUpdate = true
  }

  /**
   * Shows each key's lane, lit in its key's colour where the key is lit (sounding, next, or held: `tint`, by
   * pitch), or hides them all (null).
   */
  paintLanes(tint: ReadonlyMap<number, string> | null): void {
    this.keyLanes.visible = !!tint
    if (!tint) return
    const col = this.keyLanes.geometry.getAttribute('color') as BufferAttribute
    const c = new Color()
    for (const [pitch, v] of this.laneStart) {
      const lit = tint.get(pitch)
      const black = isBlack(pitch)
      if (lit) c.set(lit)
      else if (black) c.setRGB(0, 0, 0)
      else c.setRGB(0.82, 0.86, 0.94)
      const strength = lit ? LANE_LIT : black ? LANE_BLACK : LANE_WHITE
      LANE_ROWS.forEach(([, share], r) => {
        col.setXYZW(v + r * 2, c.r, c.g, c.b, strength * share)
        col.setXYZW(v + r * 2 + 1, c.r, c.g, c.b, strength * share)
      })
    }
    col.needsUpdate = true
  }

  /** Point on the lane at distance s from the keys, at height h off its surface. */
  private at(x: number, s: number, h: number, out: Vector3): Vector3 {
    return out.copy(this.origin).addScaledVector(this.dir, s).addScaledVector(this.normal, h).setX(x)
  }

  update(f: HighwayFrame): Sounding {
    const sounding: Sounding = new Map()
    const k = this.length / Math.max(1, f.ahead)
    const past = 60 / k
    const m = new Matrix4()
    const p = new Vector3()
    const sc = new Vector3()
    const color = new Color()
    let n = 0
    let g = 0
    let l = 0
    const notes = f.score.notes
    // Notes are sorted by onset; long notes may start well before the window, so look back a little.
    let i = lowerBound(notes, f.t - 20000)
    for (; i < notes.length; i++) {
      const note = notes[i]
      if (note.onMs > f.t + f.ahead) break
      if (f.hidden.has(note.staff)) continue
      const end = note.onMs + note.durMs
      if (end < f.t - past) continue
      const s0 = Math.max(0, (note.onMs - f.t) * k)
      const s1 = Math.min(this.length, (end - f.t) * k)
      if (s1 <= s0 + 0.5 && note.onMs > f.t) continue
      const hex = noteColor(note, f)
      color.set(hex)
      const on = note.onMs <= f.t && f.t < end
      if (on) {
        sounding.set(note.pitch, hex)
        color.lerp(WHITE, 0.25)
      }
      const black = isBlack(note.pitch)
      const w = keyWidth(note.pitch) * (black ? 0.95 : 0.78)
      const len = Math.max(2, s1 - s0)
      if (n < MAX_NOTES) {
        this.at(keyCenter(note.pitch), (s0 + s1) / 2, THICK / 2 + (black ? 2 : 0), p)
        m.compose(p, this.rot, sc.set(w, len, THICK))
        this.notes.setMatrixAt(n, m)
        this.notes.setColorAt(n, color)
        this.pitches[n] = note.pitch
        n++
      }
      if (on && g < 128) {
        // A glow where the note crosses onto its key.
        p.set(keyCenter(note.pitch), this.origin.y + 3, this.origin.z + 4)
        m.compose(p, FLAT, sc.set(w * 2.4, 34, 1))
        this.glows.setMatrixAt(g, m)
        this.glows.setColorAt(g, color.set(hex))
        g++
      }
      if (f.labels && l < MAX_LABELS && note.onMs >= f.t - past) {
        const label = this.labels[l++]
        const text = pitchClassName(note.pitch, note.pname)
        const tex = this.texture(text)
        if (label.material.map !== tex) {
          // The first texture changes the shader; later ones only swap the map.
          if (!label.material.map) label.material.needsUpdate = true
          label.material.map = tex
        }
        // Just above the note's leading end, off the lane so its own bar never hides it.
        this.at(keyCenter(note.pitch), Math.max(s0, 0) + 9, THICK + (black ? 2 : 0) + 8, label.position)
        label.scale.set(f.labelScale, f.labelScale, 1)
        label.visible = true
      }
    }
    this.notes.count = n
    this.notes.instanceMatrix.needsUpdate = true
    if (this.notes.instanceColor) this.notes.instanceColor.needsUpdate = true
    this.glows.count = g
    this.glows.instanceMatrix.needsUpdate = true
    if (this.glows.instanceColor) this.glows.instanceColor.needsUpdate = true
    for (let j = l; j < this.labels.length && this.labels[j].visible; j++) this.labels[j].visible = false
    this.drawPedal(f, k)
    this.drawBeats(f, k)
    return sounding
  }

  /** The note the ray meets first, if any, and how far along the ray. */
  pick(ray: Raycaster): { pitch: number; distance: number } | null {
    if (!this.notes.count) return null
    const hit = ray.intersectObject(this.notes, false)[0]
    return hit?.instanceId === undefined ? null : { pitch: this.pitches[hit.instanceId], distance: hit.distance }
  }

  /** The marked pedal as flat bars along one edge, a small gap where it changes, so a lift shows as a break. */
  private drawPedal(f: HighwayFrame, k: number): void {
    let n = 0
    if (f.pedal && f.pedalX !== undefined) {
      const m = new Matrix4()
      const p = new Vector3()
      const sc = new Vector3()
      for (const span of f.pedal) {
        if (n >= MAX_PEDALS || span.onMs > f.t + f.ahead) break
        if (span.offMs <= f.t) continue
        const s0 = Math.max(0, (span.onMs - f.t) * k) + 2.5
        const s1 = Math.min(this.length, (span.offMs - f.t) * k) - 2.5
        if (s1 <= s0) continue
        this.at(f.pedalX, (s0 + s1) / 2, 1.5, p)
        m.compose(p, this.rot, sc.set(6, s1 - s0, 3))
        this.pedals.setMatrixAt(n++, m)
      }
    }
    this.pedals.count = n
    this.pedals.instanceMatrix.needsUpdate = true
  }

  /** Beat lines across the lane, stronger on the downbeat. */
  private drawBeats(f: HighwayFrame, k: number): void {
    const pos = this.beats.geometry.getAttribute('position') as BufferAttribute
    const col = this.beats.geometry.getAttribute('color') as BufferAttribute
    const lo = keyCenter(KEYS.lowest) - 30
    const hi = keyCenter(KEYS.highest) + 30
    const v = new Vector3()
    let b = 0
    for (const beat of f.score.beats) {
      if (beat.ms < f.t) continue
      if (beat.ms > f.t + f.ahead || b >= MAX_BEATS) break
      this.at(0, (beat.ms - f.t) * k, 0.3, v)
      const c = beat.downbeat ? 0.32 : 0.12
      pos.setXYZ(b * 2, lo, v.y, v.z)
      pos.setXYZ(b * 2 + 1, hi, v.y, v.z)
      col.setXYZ(b * 2, c, c, c * 1.1)
      col.setXYZ(b * 2 + 1, c, c, c * 1.1)
      b++
    }
    this.beats.geometry.setDrawRange(0, b * 2)
    pos.needsUpdate = true
    col.needsUpdate = true
  }

  /** A label texture per name, drawn once. */
  private texture(text: string): Texture2D {
    let tex = this.textures.get(text)
    if (tex) return tex
    const c = textureCanvas(128)
    const ctx = c.getContext('2d') as CanvasRenderingContext2D
    ctx.font = `700 ${text.length > 1 ? 58 : 66}px Inter, system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 14
    ctx.strokeStyle = 'rgba(8, 11, 16, 0.92)'
    ctx.strokeText(text, 64, 68)
    ctx.fillStyle = '#ffffff'
    ctx.fillText(text, 64, 68)
    tex = new CanvasTexture(c)
    tex.colorSpace = SRGBColorSpace
    tex.anisotropy = 4
    this.textures.set(text, tex)
    return tex
  }

  dispose(): void {
    this.notes.geometry.dispose()
    ;(this.notes.material as MeshStandardMaterial).dispose()
    this.pedals.geometry.dispose()
    ;(this.pedals.material as MeshStandardMaterial).dispose()
    this.glows.geometry.dispose()
    ;(this.glows.material as MeshBasicMaterial).map?.dispose()
    ;(this.glows.material as MeshBasicMaterial).dispose()
    this.beats.geometry.dispose()
    ;(this.beats.material as LineBasicMaterial).dispose()
    this.lane.geometry.dispose()
    ;(this.lane.material as MeshStandardMaterial).dispose()
    this.keyLanes.geometry.dispose()
    ;(this.keyLanes.material as MeshBasicMaterial).dispose()
    this.boundary.geometry.dispose()
    ;(this.boundary.material as MeshBasicMaterial).dispose()
    for (const s of this.labels) s.material.dispose()
    for (const t of this.textures.values()) t.dispose()
  }
}

const WHITE = new Color(1, 1, 1)
const FLAT = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -90 * deg)

function noteColor(note: ScoreNote, f: HighwayFrame): string {
  const result = f.results.get(note.id)
  if (result === 'good') return NOTE_COLORS.good
  if (result === 'missed') return NOTE_COLORS.missed
  if (result) return NOTE_COLORS.close
  if (!f.practised.has(note.staff)) return NOTE_COLORS.other
  return NOTE_COLORS[f.handOf(note.staff) ?? 'single']
}

function lowerBound(notes: ScoreNote[], t: number): number {
  let lo = 0
  let hi = notes.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (notes[mid].onMs < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** A soft radial spot for the glow where a note meets its key. */
/** A texture drawn on a canvas, on the page or off it (when the view draws in a worker). */
type Texture2D = CanvasTexture<HTMLCanvasElement | OffscreenCanvas>

/** A square canvas to draw a texture on: off the page when the view draws in a worker. */
function textureCanvas(size: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof document === 'undefined') return new OffscreenCanvas(size, size)
  const c = document.createElement('canvas')
  c.width = c.height = size
  return c
}

function glowTexture(): Texture2D {
  const c = textureCanvas(64)
  const ctx = c.getContext('2d') as CanvasRenderingContext2D
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, 'rgba(255,255,255,0.95)')
  grad.addColorStop(0.35, 'rgba(255,255,255,0.45)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 64, 64)
  const tex = new CanvasTexture(c)
  tex.colorSpace = SRGBColorSpace
  return tex
}
