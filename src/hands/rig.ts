import { Bone, BufferAttribute, Group, Matrix4, MeshBasicMaterial, MeshStandardMaterial, Quaternion, SkinnedMesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { HAND_SPECS, stretchFor, type HandSpec } from './spec'

export type Side = 'left' | 'right'
export type Finger = 1 | 2 | 3 | 4 | 5

/**
 * The bones of each finger that bend, proximal to distal: the thumb's metacarpal (CMC joint), proximal and
 * distal phalanges; the other fingers' three phalanges (MCP, PIP, DIP joints).
 */
export const FINGER_BONES: Record<Finger, string[]> = {
  1: ['thumb_cmc', 'thumb_mcp', 'thumb_ip'],
  2: ['index_prox', 'index_midd', 'index_dist'],
  3: ['midd_prox', 'midd_midd', 'midd_dist'],
  4: ['ring_prox', 'ring_midd', 'ring_dist'],
  5: ['pinky_prox', 'pinky_midd', 'pinky_dist'],
}
export const WRIST_BONE = 'wrist'
/** The little finger's metacarpal, which flexes at its CMC joint to cup the palm. */
export const CUP_BONE = 'pinky_meta'
/** Forearm, its twist and the wrist's own twist, proximal first: they share forearm rotation. */
export const ARM_BONES = ['forearm', 'forearm_twist', 'wrist_twist'] as const

/** Strips the per-hand `L_`/`R_` bone prefix used in `public/hand.glb`. */
export function canonicalBoneName(name: string): string {
  return name.replace(/^[LR]_/, '')
}

/** Last (distal) bone name of finger `f`. */
export function distalBone(f: Finger): string {
  const chain = FINGER_BONES[f]
  return chain[chain.length - 1]
}

export interface HandRig {
  side: Side
  /** Place, orient and scale the hand with this. Its local frame matches keyboard space (+X right, +Y up, -Z forward). */
  root: Group
  mesh: SkinnedMesh
  /**
   * The same skin drawing depth only, shown with see-through hands: drawn after the keys and before the
   * half-transparent hand, so only the hand's front surface blends and it reads as one even layer.
   */
  depthMesh: SkinnedMesh
  /** Bones keyed by canonical name (without `L_`/`R_` prefix). */
  bones: Map<string, Bone>
  /** Rest local rotation of every bone (canonical name). */
  rest: Map<string, Quaternion>
  /** The size the rig is built to. */
  spec: HandSpec
  /** Length of the last bone of each finger to the fingertip, in model units (measured from the mesh). */
  tipLength: Record<Finger, number>
  /**
   * The skin of each fingertip that can touch a key: points (x, y, z flattened) in the last bone's frame,
   * model units. Whichever of them is lowest is where the finger meets the key (see `ik.ts`).
   */
  tipSkin: Record<Finger, Float32Array>
  /**
   * The outside of each finger segment (the thumb's metacarpal included), for keeping fingers clear of keys
   * they are not playing (clearance.ts): per bone of `FINGER_BONES`, points in that bone's frame, model units.
   */
  bodySkin: Record<Finger, Array<{ bone: string; pts: Float32Array }>>
  /** The model as built, for re-sizing: bind-space positions and normals, and bone heads in the rig's space. */
  base: { position: Float32Array; normal: Float32Array; heads: Map<string, Vector3> }
}

/**
 * Loads the left and right piano hands (`tools/build-hands-mhr.py` → `public/hand.glb`), built from the MHR
 * body model's mean hand (Meta Platforms, Apache License 2.0; see public/third-party-notices.txt).
 *
 * Both are unit-scale (metres), right-handed armatures in keyboard orientation: origin at the wrist joint
 * centre, +X rising pitch, +Y up (dorsal), -Z towards the fallboard (distal). Every bone frame is orthonormal:
 *   local +Y : along the bone
 *   local +Z : palmar
 *   local +X : Y × Z, so a positive rotation about local +X flexes towards the palm on either hand.
 */
export async function loadHands(url: string, spec: HandSpec = HAND_SPECS.medium): Promise<Record<Side, HandRig>> {
  const data = await fetch(url).then((r) => {
    if (!r.ok) throw new Error(`Hand model: HTTP ${r.status}`)
    return r.arrayBuffer()
  })
  return parseHands(data, spec)
}

/** Builds both hands from the model's bytes (also used by the tests, which read the file directly). */
export async function parseHands(data: ArrayBuffer, spec: HandSpec = HAND_SPECS.medium): Promise<Record<Side, HandRig>> {
  const loader = new GLTFLoader()
  // Headless callers only need the geometry and skeleton. There is no browser image decoder.
  if (typeof document === 'undefined' && typeof createImageBitmap === 'undefined') {
    loader.register(() => ({ name: 'EtudeGeometryOnly', loadMaterial: async () => new MeshStandardMaterial() }))
  }
  const gltf = await loader.parseAsync(data, '')
  gltf.scene.updateMatrixWorld(true)
  const leftObj = gltf.scene.getObjectByName('left_hand_rig')
  const rightObj = gltf.scene.getObjectByName('right_hand_rig')
  if (!leftObj || !rightObj) throw new Error('Hand model must contain left_hand_rig and right_hand_rig')
  const hands = { left: makeRig(leftObj as Group, 'left'), right: makeRig(rightObj as Group, 'right') }
  for (const side of ['left', 'right'] as const) applySize(hands[side], spec)
  return hands
}

function makeRig(rigNode: Group, side: Side): HandRig {
  let mesh: SkinnedMesh | null = null
  rigNode.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) mesh = o as SkinnedMesh
  })
  if (!mesh) throw new Error(`Hand model (${side}) has no skinned mesh`)
  const skinned: SkinnedMesh = mesh

  const root = new Group()
  root.name = `${side}-hand`
  root.add(rigNode)
  root.updateMatrixWorld(true)

  const bones = new Map<string, Bone>()
  const rest = new Map<string, Quaternion>()
  const heads = new Map<string, Vector3>()
  const inv = root.matrixWorld.clone().invert()
  for (const b of skinned.skeleton.bones) {
    const key = canonicalBoneName(b.name)
    bones.set(key, b)
    rest.set(key, b.quaternion.clone())
    heads.set(key, b.getWorldPosition(new Vector3()).applyMatrix4(inv))
  }

  const geometry = skinned.geometry
  const hasColor = geometry.hasAttribute('color')
  const baked = skinned.material instanceof MeshStandardMaterial && skinned.material.map
  const material = baked ? skinned.material as MeshStandardMaterial : new MeshStandardMaterial({
    color: 0xe8bba2,
    roughness: 0.62,
    metalness: 0,
  })
  material.vertexColors = hasColor
  // The forearm fades out towards the elbow (vertex alpha); dithered, so it needs no sorting.
  material.alphaHash = hasColor
  skinned.material = material
  skinned.castShadow = true
  skinned.frustumCulled = false

  const depthMesh = new SkinnedMesh(geometry, new MeshBasicMaterial({ colorWrite: false }))
  depthMesh.bind(skinned.skeleton, skinned.bindMatrix)
  depthMesh.position.copy(skinned.position)
  depthMesh.quaternion.copy(skinned.quaternion)
  depthMesh.scale.copy(skinned.scale)
  depthMesh.frustumCulled = false
  depthMesh.visible = false
  depthMesh.renderOrder = 10
  skinned.parent!.add(depthMesh)

  const position = (geometry.getAttribute('position').array as Float32Array).slice()
  const normal = (geometry.getAttribute('normal').array as Float32Array).slice()
  return {
    side, root, mesh: skinned, depthMesh, bones, rest, spec: HAND_SPECS.medium,
    tipLength: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    tipSkin: { 1: new Float32Array(), 2: new Float32Array(), 3: new Float32Array(), 4: new Float32Array(), 5: new Float32Array() },
    bodySkin: { 1: [], 2: [], 3: [], 4: [], 5: [] },
    base: { position, normal, heads },
  }
}

const _m = new Matrix4()
const _toRig = new Matrix4()
const _fromRig = new Matrix4()
const _v = new Vector3()
const _n = new Vector3()

/**
 * Re-proportions a rig to a hand size: lengths along the hand scale with hand length, breadths and thickness
 * with hand breadth (Greiner 1991), both relative to the model as built. Bone heads and the skin move together,
 * so the skin binds to the new skeleton exactly. Leaves the rig at rest.
 */
export function applySize(rig: HandRig, spec: HandSpec): void {
  rig.spec = spec
  const { along, across } = stretchFor(spec)
  for (const [name, q] of rig.rest) rig.bones.get(name)!.quaternion.copy(q)
  const keep = rig.root.matrix.clone()
  const keepAuto = rig.root.matrixAutoUpdate
  rig.root.matrixAutoUpdate = false
  rig.root.matrix.identity()
  rig.root.updateMatrixWorld(true)
  // Model frame: x across, y through (dorsal), z along (distal is -z).
  const stretch = (p: Vector3) => p.set(p.x * across, p.y * across, p.z * along)
  // Parents before children.
  const depth = (b: Bone) => {
    let d = 0
    for (let p = b.parent; p && (p as Bone).isBone; p = p.parent) d++
    return d
  }
  const ordered = [...rig.mesh.skeleton.bones].sort((a, b) => depth(a) - depth(b))
  for (const b of ordered) {
    const name = canonicalBoneName(b.name)
    const head = stretch(rig.base.heads.get(name)!.clone())
    const parent = b.parent as Bone
    parent.updateWorldMatrix(true, false)
    b.position.copy(head.applyMatrix4(_m.copy(parent.matrixWorld).invert()))
    b.updateMatrixWorld(true)
  }
  rig.mesh.skeleton.calculateInverses()
  // Skin positions in the rig's space (the mesh's frame at rest), stretched; normals by the inverse stretch.
  const geo = rig.mesh.geometry
  const pos = geo.getAttribute('position') as BufferAttribute
  const nor = geo.getAttribute('normal') as BufferAttribute
  _toRig.copy(rig.mesh.matrixWorld)
  _fromRig.copy(_toRig).invert()
  const { position, normal } = rig.base
  for (let i = 0; i < pos.count; i++) {
    _v.set(position[i * 3], position[i * 3 + 1], position[i * 3 + 2]).applyMatrix4(_toRig)
    stretch(_v).applyMatrix4(_fromRig)
    pos.setXYZ(i, _v.x, _v.y, _v.z)
    _n.set(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]).transformDirection(_toRig)
    _n.set(_n.x / across, _n.y / across, _n.z / along).normalize().transformDirection(_fromRig)
    nor.setXYZ(i, _n.x, _n.y, _n.z)
  }
  pos.needsUpdate = true
  nor.needsUpdate = true
  geo.computeBoundingSphere()
  const tips = measureTips(rig.mesh, rig.bones)
  rig.tipLength = tips.length
  rig.tipSkin = tips.skin
  rig.bodySkin = measureBody(rig.mesh, rig.bones)
  rig.root.matrix.copy(keep)
  rig.root.matrixAutoUpdate = keepAuto
  rig.root.updateMatrixWorld(true)
}

/** UV seam copies are appended in the GLB and kept out of the original contact samples. */
function contactVertexCount(mesh: SkinnedMesh): number {
  const count = mesh.geometry.getAttribute('position').count
  const source = mesh.geometry.userData.contactVertexCount
  return Number.isInteger(source) && source > 0 && source <= count ? source : count
}

/**
 * Each finger segment's skin from the mesh: the vertices that move mostly with the segment's bone (in its frame),
 * an even sample of about 90 of them, so every side of the segment that could lie over a key is there.
 */
function measureBody(mesh: SkinnedMesh, bones: Map<string, Bone>): Record<Finger, Array<{ bone: string; pts: Float32Array }>> {
  const pos = mesh.geometry.getAttribute('position')
  const idx = mesh.geometry.getAttribute('skinIndex')
  const wt = mesh.geometry.getAttribute('skinWeight')
  const names = mesh.skeleton.bones.map((b) => canonicalBoneName(b.name))
  const v = new Vector3()
  mesh.updateMatrixWorld(true)
  const out = {} as Record<Finger, Array<{ bone: string; pts: Float32Array }>>
  const count = contactVertexCount(mesh)
  for (const f of [1, 2, 3, 4, 5] as Finger[]) {
    out[f] = FINGER_BONES[f].map((name) => {
      const inv = bones.get(name)!.matrixWorld.clone().invert()
      const own: Vector3[] = []
      for (let i = 0; i < count; i++) {
        let w = 0
        for (let k = 0; k < 4; k++) if (names[idx.getComponent(i, k)] === name) w += wt.getComponent(i, k)
        if (w > 0.5) own.push(v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(inv).clone())
      }
      const step = Math.max(1, Math.round(own.length / 90))
      const pts: number[] = []
      for (let i = 0; i < own.length; i += step) pts.push(own[i].x, own[i].y, own[i].z)
      return { bone: name, pts: new Float32Array(pts) }
    })
  }
  return out
}

/**
 * Each fingertip from the mesh: the distance from the last joint to the furthest vertex along the bone, and
 * the vertices that bound the tip from below in any playing orientation (the support points of the rigid
 * part of the last segment for directions on its palmar (+z) and distal (+y) side).
 */
function measureTips(mesh: SkinnedMesh, bones: Map<string, Bone>): { length: Record<Finger, number>; skin: Record<Finger, Float32Array> } {
  const pos = mesh.geometry.getAttribute('position')
  const idx = mesh.geometry.getAttribute('skinIndex')
  const wt = mesh.geometry.getAttribute('skinWeight')
  const names = mesh.skeleton.bones.map((b) => canonicalBoneName(b.name))
  const length = {} as Record<Finger, number>
  const skin = {} as Record<Finger, Float32Array>
  const v = new Vector3()
  mesh.updateMatrixWorld(true)
  const toWorld = mesh.matrixWorld
  // Directions on the palmar (+z) and distal (+y) side of the bone, either side (±x) included: a 9 x 9 grid.
  // The thumb plays on the radial side of its pad, so it gets the sides in full.
  const grid = (sideMax: number) => {
    const out: Vector3[] = []
    for (let a = -30; a <= 120; a += 150 / 8) {
      for (let b = -sideMax; b <= sideMax; b += sideMax / 4) {
        const ar = (a * Math.PI) / 180
        const br = (b * Math.PI) / 180
        out.push(new Vector3(Math.sin(br), Math.sin(ar) * Math.cos(br), Math.cos(ar) * Math.cos(br)))
      }
    }
    return out
  }
  const fingerDirs = grid(80)
  const thumbDirs = [...grid(80), ...grid(90).map((d) => d.clone().applyAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)), ...grid(90).map((d) => d.clone().applyAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2))]
  const count = contactVertexCount(mesh)
  for (const f of [1, 2, 3, 4, 5] as Finger[]) {
    const dirs = f === 1 ? thumbDirs : fingerDirs
    const last = distalBone(f)
    const bone = bones.get(last)!
    const inv = bone.matrixWorld.clone().invert()
    let best = 0
    const rigid: Vector3[] = []
    for (let i = 0; i < count; i++) {
      let w = 0
      for (let k = 0; k < 4; k++) if (names[idx.getComponent(i, k)] === last) w += wt.getComponent(i, k)
      if (w < 0.5) continue
      v.fromBufferAttribute(pos, i).applyMatrix4(toWorld).applyMatrix4(inv)
      if (v.y > best) best = v.y
      // Only vertices that move with the bone alone: the crease at the joint stretches with the joint.
      // (The thumb's pad runs back across its IP crease: it rests on that too.)
      if (w > (f === 1 ? 0.6 : 0.96)) rigid.push(v.clone())
    }
    length[f] = best
    const keep = new Set<number>()
    for (const d of dirs) {
      let k = 0
      for (let i = 1; i < rigid.length; i++) if (rigid[i].dot(d) > rigid[k].dot(d)) k = i
      keep.add(k)
    }
    skin[f] = new Float32Array([...keep].sort((a, b) => a - b).flatMap((i) => [rigid[i].x, rigid[i].y, rigid[i].z]))
  }
  return { length, skin }
}
