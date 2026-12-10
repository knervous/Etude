import { Bone, Group, MeshBasicMaterial, MeshStandardMaterial, Quaternion, SkinnedMesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

export type Side = 'left' | 'right'
export type Finger = 1 | 2 | 3 | 4 | 5

/**
 * Canonical bone names of each finger, proximal to distal.
 * The thumb is a true 3-segment anatomical chain (CMC metacarpal, MCP proximal, IP distal);
 * fingers 2–5 each have a metacarpal plus three phalanges.
 */
export const FINGER_BONES: Record<Finger, string[]> = {
  1: ['thumb_cmc', 'thumb_mcp', 'thumb_ip'],
  2: ['index_meta', 'index_prox', 'index_midd', 'index_dist'],
  3: ['midd_meta', 'midd_prox', 'midd_midd', 'midd_dist'],
  4: ['ring_meta', 'ring_prox', 'ring_midd', 'ring_dist'],
  5: ['pinky_meta', 'pinky_prox', 'pinky_midd', 'pinky_dist'],
}
export const WRIST_BONE = 'wrist'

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
  /** Length of the last bone of each finger to the fingertip, in model units (measured from the mesh). */
  tipLength: Record<Finger, number>
  /**
   * The skin of each fingertip that can touch a key: points (x, y, z flattened) in the last bone's frame,
   * model units. Whichever of them is lowest is where the finger meets the key (see `ik.ts`).
   */
  tipSkin: Record<Finger, Float32Array>
}

/**
 * Loads the bespoke Left + Right piano hand pair (`tools/build-hands.py` → `public/hand.glb`).
 *
 * Both hands are genuine, unit-scale, right-handed armatures in keyboard coordinates (origin at wrist,
 * +X rising pitch, +Y dorsal/up, -Z distal along keys). Every bone's local frame is strictly orthonormal:
 *   local +Y : distal along the bone
 *   local +Z : palmar (flexion direction)
 *   local +X : Y × Z  (so +rotation about local +X always flexes toward the palm on both hands)
 */
export async function loadHands(url: string): Promise<Record<Side, HandRig>> {
  const data = await fetch(url).then((r) => {
    if (!r.ok) throw new Error(`Hand model: HTTP ${r.status}`)
    return r.arrayBuffer()
  })
  return parseHands(data)
}

/** Builds both hands from the model's bytes (also used by the tests, which read the file directly). */
export async function parseHands(data: ArrayBuffer): Promise<Record<Side, HandRig>> {
  const loader = new GLTFLoader()
  const gltf = await loader.parseAsync(data.slice(0), '')
  gltf.scene.updateMatrixWorld(true)
  const leftObj = gltf.scene.getObjectByName('left_hand_rig')
  const rightObj = gltf.scene.getObjectByName('right_hand_rig')
  if (!leftObj || !rightObj) throw new Error('Hand model must contain left_hand_rig and right_hand_rig')
  return {
    left: makeRig(leftObj, 'left'),
    right: makeRig(rightObj, 'right'),
  }
}

function makeRig(rigNode: Group | ReturnType<Group['getObjectByName']> & object, side: Side): HandRig {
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
  for (const b of skinned.skeleton.bones) {
    const key = canonicalBoneName(b.name)
    bones.set(key, b)
    rest.set(key, b.quaternion.clone())
  }

  skinned.material = new MeshStandardMaterial({
    color: side === 'left' ? 0xe3b49a : 0xe8bba2,
    roughness: 0.69,
    metalness: 0,
    vertexColors: skinned.geometry.hasAttribute('color'),
  })
  skinned.castShadow = true
  skinned.frustumCulled = false

  const depthMesh = new SkinnedMesh(skinned.geometry, new MeshBasicMaterial({ colorWrite: false }))
  depthMesh.bind(skinned.skeleton, skinned.bindMatrix)
  depthMesh.position.copy(skinned.position)
  depthMesh.quaternion.copy(skinned.quaternion)
  depthMesh.scale.copy(skinned.scale)
  depthMesh.frustumCulled = false
  depthMesh.visible = false
  depthMesh.renderOrder = 10
  skinned.parent!.add(depthMesh)

  const tips = measureTips(skinned, bones)
  return { side, root, mesh: skinned, depthMesh, bones, rest, tipLength: tips.length, tipSkin: tips.skin }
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
  // Directions on the palmar (+z) and distal (+y) side of the bone, either side (±x) included: a 9 x 9 grid.
  const dirs: Vector3[] = []
  for (let a = -30; a <= 120; a += 150 / 8) {
    for (let b = -80; b <= 80; b += 20) {
      const ar = (a * Math.PI) / 180
      const br = (b * Math.PI) / 180
      dirs.push(new Vector3(Math.sin(br), Math.sin(ar) * Math.cos(br), Math.cos(ar) * Math.cos(br)))
    }
  }
  for (const f of [1, 2, 3, 4, 5] as Finger[]) {
    const last = distalBone(f)
    const bone = bones.get(last)!
    const inv = bone.matrixWorld.clone().invert()
    let best = 0
    const rigid: Vector3[] = []
    for (let i = 0; i < pos.count; i++) {
      let w = 0
      for (let k = 0; k < 4; k++) if (names[idx.getComponent(i, k)] === last) w += wt.getComponent(i, k)
      if (w < 0.5) continue
      v.fromBufferAttribute(pos, i).applyMatrix4(inv)
      if (v.y > best) best = v.y
      // Only vertices that move with the bone alone: the crease at the joint stretches with the joint.
      if (w > 0.96) rigid.push(v.clone())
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
