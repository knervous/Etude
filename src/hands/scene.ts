import {
  ACESFilmicToneMapping, AmbientLight, BoxGeometry, Color, DirectionalLight, EdgesGeometry, Group, HemisphereLight,
  LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshStandardMaterial, PCFSoftShadowMap, PerspectiveCamera, Raycaster, Scene, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { NoteHighway } from '../roll/highway'
import { isBlack, keyCenter, keyWidth, KEYS } from './keyboard'
import { WRIST_BONE, type HandRig, type Side } from './rig'

/** Where a hand is: its wrist joint in keyboard millimetres and its orientation (radians). */
export interface WristPose {
  x: number
  y: number
  z: number
  /** Turn about the vertical: positive turns the fingers towards higher keys. */
  yaw: number
  /** Positive tips the fingers down. */
  pitch: number
  /** Positive lifts the thumb side. */
  roll: number
}

/**
 * Model frame → keyboard frame. The bespoke hand rig (`tools/build-hands.py`) is exported directly in
 * keyboard orientation (+X rising pitch, +Y dorsal/up, -Z distal along keys) with separate true left and
 * right armatures, so this transform is the identity.
 */
export const MODEL_TO_KEYS = new Matrix4().identity()

/** Places a hand rig so its wrist joint sits at the pose, scaled from model units to millimetres. */
export function placeHand(rig: HandRig, pose: WristPose, scale: number): void {
  const wrist = rig.bones.get(WRIST_BONE)!.position
  const m = new Matrix4().makeTranslation(pose.x, pose.y, pose.z)
  // Yaw about +Y (+ turns fingers towards +X), pitch about +X (+ tips fingers down),
  // roll about +Z (+ lifts the thumb side: +Z on left hand, -Z on right hand).
  const thumbSign = rig.side === 'left' ? 1 : -1
  m.multiply(new Matrix4().makeRotationY(-pose.yaw))
  m.multiply(new Matrix4().makeRotationX(-pose.pitch))
  m.multiply(new Matrix4().makeRotationZ(pose.roll * thumbSign))
  m.multiply(new Matrix4().makeScale(scale, scale, scale))
  m.multiply(new Matrix4().makeTranslation(-wrist.x, -wrist.y, -wrist.z))
  rig.root.matrixAutoUpdate = false
  rig.root.matrix.copy(m)
  rig.root.updateMatrixWorld(true)
}

interface KeyMesh {
  pitch: number
  mesh: Mesh
  pivot: Group
  base: MeshStandardMaterial
}

const WHITE = 0xf3efe6
const BLACK = 0x161a22
/** A faint light edge round each black key, so neighbouring black keys and their sides stand apart. */
const BLACK_EDGE = { color: 0xa9b2c4, opacity: 0.32 }

/**
 * Keyboard, lights, camera, the two hands and, for the roll, the falling notes. Rendering is driven from
 * outside, once per frame. The camera frames the music by itself until the player turns or zooms it
 * (drag to orbit, scroll to zoom, right-drag to pan); `resetCamera` hands it back.
 */
export class HandsScene {
  readonly renderer: WebGLRenderer
  readonly scene = new Scene()
  readonly camera = new PerspectiveCamera(28, 1, 10, 8000)
  private keys = new Map<number, KeyMesh>()
  private tints = new Map<string, MeshStandardMaterial>()
  /** Framed span of the keyboard in mm, as shown and as wanted (the camera glides between them). */
  private shown: [number, number] = [keyCenter(48), keyCenter(84)]
  private wanted: [number, number] = [keyCenter(48), keyCenter(84)]
  private velocity: [number, number] = [0, 0]
  private lastFrame = 0
  private size = { w: 0, h: 0 }
  hands: Partial<Record<Side, HandRig>> = {}
  /** Falling notes, when the scene shows the roll. */
  highway: NoteHighway | null = null
  readonly controls: OrbitControls
  /** The player has moved the camera: automatic framing waits until it is reset. */
  userCamera = false
  /** Just the keyboard, no hands or roll: framed tightly and seen from higher up. */
  keysOnly = false
  private ray = new Raycaster()

  readonly canvas: HTMLCanvasElement

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false })
    this.renderer.outputColorSpace = SRGBColorSpace
    this.renderer.toneMapping = ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = PCFSoftShadowMap
    this.scene.background = new Color(0x10141b)

    this.scene.add(new HemisphereLight(0xf4f1ff, 0x1a1d24, 0.9))
    this.scene.add(new AmbientLight(0xffffff, 0.15))
    const sun = new DirectionalLight(0xfff4e6, 2.4)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 1024)
    sun.shadow.bias = -0.0004
    sun.shadow.normalBias = 0.6
    sun.shadow.radius = 4
    this.sun = sun
    this.scene.add(sun, sun.target)
    const fill = new DirectionalLight(0xdfe8ff, 0.5)
    fill.position.set(0, 300, 600)
    this.scene.add(fill)
    this.buildKeyboard()
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = false
    this.controls.zoomSpeed = 0.8
    this.controls.minDistance = 120
    this.controls.maxDistance = 4000
    this.controls.addEventListener('start', () => {
      this.userCamera = true
    })
  }

  /** Shows or hides the falling notes. */
  setRoll(on: boolean): void {
    if (on === !!this.highway) return
    if (on) {
      this.highway = new NoteHighway()
      this.scene.add(this.highway.group)
    } else if (this.highway) {
      this.scene.remove(this.highway.group)
      this.highway.dispose()
      this.highway = null
    }
    this.fit()
  }

  /** The key, or falling note, under a point on the canvas (client pixels). */
  pickPitch(clientX: number, clientY: number): number | null {
    const r = this.canvas.getBoundingClientRect()
    if (!r.width || !r.height) return null
    const ndc = new Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1)
    this.ray.setFromCamera(ndc, this.camera)
    const meshes = [...this.keys.values()].map((k) => k.mesh)
    const key = this.ray.intersectObjects(meshes, false)[0]
    const note = this.highway?.pick(this.ray)
    if (note && (!key || note.distance < key.distance)) return note.pitch
    return key ? [...this.keys.values()].find((k) => k.mesh === key.object)!.pitch : null
  }

  /** The keyboard x (mm) at the left edge of the view, along the back of the keys, inside the keyboard. */
  leftEdge(): number {
    const back = new Vector3((this.shown[0] + this.shown[1]) / 2, 0, -KEYS.whiteLength).project(this.camera)
    this.ray.setFromCamera(new Vector2(-0.94, back.y), this.camera)
    const { origin, direction } = this.ray.ray
    const first = keyCenter(KEYS.lowest) - 24
    if (Math.abs(direction.z) < 1e-6) return Math.max(first, this.shown[0])
    const t = (-KEYS.whiteLength - origin.z) / direction.z
    return Math.max(first, origin.x + direction.x * t)
  }

  /** Back to the automatic framing after the player has moved the camera. */
  resetCamera(): void {
    this.userCamera = false
    this.fit()
  }

  private sun: DirectionalLight

  private edges: { geometry: EdgesGeometry; material: LineBasicMaterial } | null = null

  private buildKeyboard(): void {
    const bed = new Mesh(
      new BoxGeometry(keyCenter(KEYS.highest) - keyCenter(KEYS.lowest) + 80, 30, 60),
      new MeshStandardMaterial({ color: 0x1b1410, roughness: 0.55 }),
    )
    bed.position.set((keyCenter(KEYS.lowest) + keyCenter(KEYS.highest)) / 2, 0, -KEYS.whiteLength - 30)
    bed.receiveShadow = true
    this.scene.add(bed)
    const whiteGeo = new BoxGeometry(1, KEYS.whiteHeight, KEYS.whiteLength)
    const blackGeo = new BoxGeometry(1, KEYS.blackHeight + 8, KEYS.blackLength)
    this.edges = {
      geometry: new EdgesGeometry(blackGeo),
      material: new LineBasicMaterial({ color: BLACK_EDGE.color, transparent: true, opacity: BLACK_EDGE.opacity }),
    }
    for (let p = KEYS.lowest; p <= KEYS.highest; p++) {
      const black = isBlack(p)
      const base = new MeshStandardMaterial({ color: black ? BLACK : WHITE, roughness: black ? 0.28 : 0.38 })
      const mesh = new Mesh(black ? blackGeo : whiteGeo, base)
      mesh.scale.x = keyWidth(p)
      mesh.receiveShadow = true
      mesh.castShadow = black
      if (black) {
        // A hair outside the faces (about 0.1 mm), so the line never flickers into them; it goes down with the
        // key and stays on when the key is lit.
        const edge = new LineSegments(this.edges.geometry, this.edges.material)
        edge.scale.set(1.012, 1.005, 1.002)
        mesh.add(edge)
      }
      // Keys pivot well behind the fallboard, so the front goes down further than the back.
      const pivot = new Group()
      pivot.position.set(keyCenter(p), 0, -KEYS.whiteLength - KEYS.pivot)
      if (black) mesh.position.set(0, KEYS.blackHeight - (KEYS.blackHeight + 8) / 2, KEYS.whiteLength + KEYS.pivot - (KEYS.whiteLength - KEYS.blackLength / 2))
      else mesh.position.set(0, -KEYS.whiteHeight / 2, KEYS.pivot + KEYS.whiteLength / 2)
      pivot.add(mesh)
      this.scene.add(pivot)
      this.keys.set(p, { pitch: p, mesh, pivot, base })
    }
  }

  setHands(hands: Record<Side, HandRig>): void {
    for (const side of ['left', 'right'] as const) {
      const old = this.hands[side]
      if (old) this.scene.remove(old.root)
      this.scene.add(hands[side].root)
    }
    this.hands = hands
  }

  /** Frames the camera on a span of the keyboard (mm), at once or gliding there. */
  frame(x0: number, x1: number, now: number, snap = false): void {
    this.wanted = [x0, x1]
    const dt = Math.min(0.1, this.lastFrame ? (now - this.lastFrame) / 1000 : 0)
    this.lastFrame = now
    const far = Math.abs(x0 + x1 - this.shown[0] - this.shown[1]) / 2 > 700
    if (snap || far || !dt) {
      this.shown = [x0, x1]
      this.velocity = [0, 0]
    } else {
      // Critically damped spring towards the wanted span (about 0.6 s to settle).
      const k = 7
      for (const i of [0, 1] as const) {
        const err = this.wanted[i] - this.shown[i]
        this.velocity[i] += (k * k * err - 2 * k * this.velocity[i]) * dt
        this.shown[i] += this.velocity[i] * dt
      }
    }
    this.fit()
  }

  /** True while the camera is still moving towards its framing. */
  get gliding(): boolean {
    return Math.abs(this.velocity[0]) + Math.abs(this.velocity[1]) > 0.5 || Math.abs(this.wanted[0] - this.shown[0]) + Math.abs(this.wanted[1] - this.shown[1]) > 0.5
  }

  private fit(): void {
    const { w, h } = this.size
    if (!w || !h) return
    const [x0, x1] = this.shown
    const cx = (x0 + x1) / 2
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.light(x0, x1)
    if (this.userCamera) return
    // Look down at the keys from in front, like a teacher standing behind the player. The camera backs
    // off until the keys and fingers of the framed span fit: from the back of the black keys to just in
    // front of the keyboard, up to the knuckles. Wrists and forearms may run off the bottom edge.
    // With the roll, the keys are framed to the width first and the lane behind them gets whatever height is
    // left (within limits), seen from a lower angle so it faces the camera. A short, wide pane then shows a
    // large keyboard with a shorter lane rather than a small keyboard under a tall one.
    // Just the keys: from higher up, so they look as deep as they can in a short pane.
    const roll = this.highway
    const elevation = (roll ? 34 : this.keysOnly ? 58 : 50) * (Math.PI / 180)
    const target = roll ? new Vector3(cx, 40, -KEYS.whiteLength - 30) : new Vector3(cx, 0, this.keysOnly ? -70 : -60)
    const corners: Vector3[] = []
    const bare = !this.hands.left?.root.visible && !this.hands.right?.root.visible && (!!roll || this.keysOnly)
    const front = bare ? 12 : 45
    const height = front > 12 ? 75 : 20
    // Just the keys may lose the back 30 mm, which only shows the key ends under the fallboard.
    const back = this.keysOnly ? -KEYS.whiteLength + 30 : -KEYS.whiteLength
    for (const x of [x0, x1]) for (const y of [-5, height]) for (const z of [back, front]) corners.push(new Vector3(x, y, z))
    const place = (d: number) => {
      this.camera.position.set(cx, target.y + Math.sin(elevation) * d, target.z + Math.cos(elevation) * d)
      this.camera.lookAt(target)
      this.camera.updateMatrixWorld(true)
    }
    const inView = (pts: Vector3[]) => pts.every((c) => {
      const p = c.clone().project(this.camera)
      return Math.abs(p.x) <= 0.98 && Math.abs(p.y) <= 0.98 && p.z < 1
    })
    const laneTop = (len: number) => {
      if (!roll) return []
      const y = Math.sin(roll.tilt) * len + 8
      const z = -KEYS.whiteLength - Math.cos(roll.tilt) * len
      return [new Vector3(x0, y, z), new Vector3(x1, y, z)]
    }
    const MIN_LANE = 170
    const fits = (d: number) => {
      place(d)
      return inView(corners) && inView(laneTop(MIN_LANE))
    }
    let lo = 150
    let hi = 6000
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2
      if (fits(mid)) hi = mid
      else lo = mid
    }
    place(hi)
    if (roll) {
      // The longest lane that still fits from here.
      let a = MIN_LANE
      let b = 900
      for (let i = 0; i < 20; i++) {
        const mid = (a + b) / 2
        if (inView(laneTop(mid))) a = mid
        else b = mid
      }
      roll.setLength(Math.round(a))
    }
    this.controls.target.copy(target)
    this.controls.update()
  }

  /** Points the key light at the framed span, so shadows stay sharp wherever the camera looks. */
  private light(x0: number, x1: number): void {
    const cx = (x0 + x1) / 2
    const span = x1 - x0 + 400
    this.sun.position.set(cx - span * 0.15, 900, 420)
    this.sun.target.position.set(cx, 0, -60)
    const cam = this.sun.shadow.camera
    cam.left = -span / 2
    cam.right = span / 2
    cam.top = 350
    cam.bottom = -350
    cam.near = 100
    cam.far = 2500
    cam.updateProjectionMatrix()
  }

  /** Sizes the drawing buffer to the canvas. Returns true when it changed. */
  resize(): boolean {
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    if (w === this.size.w && h === this.size.h) return false
    this.size = { w, h }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(w, h, false)
    this.fit()
    return true
  }

  /** Key depression (0–1) and an optional tint per key. */
  setKeys(depth: Map<number, number>, tint: Map<number, string>): void {
    for (const k of this.keys.values()) {
      const d = depth.get(k.pitch) ?? 0
      k.pivot.rotation.x = d * Math.atan2(KEYS.dip, KEYS.whiteLength + KEYS.pivot)
      const color = tint.get(k.pitch)
      k.mesh.material = color ? this.tint(color, isBlack(k.pitch)) : k.base
    }
  }

  private tint(color: string, black: boolean): MeshStandardMaterial {
    const key = color + (black ? 'b' : 'w')
    let m = this.tints.get(key)
    if (!m) {
      m = new MeshStandardMaterial({ color: new Color(color), roughness: 0.35, emissive: new Color(color), emissiveIntensity: black ? 0.35 : 0.15 })
      this.tints.set(key, m)
    }
    return m
  }

  render(): void {
    this.renderer.render(this.scene, this.camera)
  }

  dispose(): void {
    this.controls.dispose()
    this.setRoll(false)
    this.renderer.dispose()
    for (const m of this.tints.values()) m.dispose()
    for (const k of this.keys.values()) k.base.dispose()
    this.edges?.geometry.dispose()
    this.edges?.material.dispose()
  }
}
