import { Bone, Group, Matrix4, MeshBasicMaterial, MeshStandardMaterial, Quaternion, SkinnedMesh, Vector3, type Object3D } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

export type Side = 'left' | 'right'
export type Finger = 1 | 2 | 3 | 4 | 5

/** Bones of one finger, from the carpus out. The thumb's first bone is the trapezium (CMC joint). */
export const FINGER_BONES: Record<Finger, [string, string, string, string]> = {
  1: ['thumb_trapez', 'thumb_meta', 'thumb_prox', 'thumb_dist'],
  2: ['index_meta', 'index_prox', 'index_midd', 'index_dist'],
  3: ['midd_meta', 'midd_prox', 'midd_midd', 'midd_dist'],
  4: ['ring_meta', 'ring_prox', 'ring_midd', 'ring_dist'],
  5: ['pinky_meta', 'pinky_prox', 'pinky_midd', 'pinky_dist'],
}
export const WRIST_BONE = 'radius_ulna'

export interface HandRig {
  side: Side
  /** Place, orient and scale the hand with this. Its local frame is the model's, see `modelToHand`. */
  root: Group
  mesh: SkinnedMesh
  /**
   * The same skin drawing depth only, shown with see-through hands: drawn after the keys and before the
   * half-transparent hand, so only the hand's front surface blends and it reads as one even layer.
   */
  depthMesh: SkinnedMesh
  bones: Map<string, Bone>
  /** Rest local rotation of every bone, after normalisation. */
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
 * The hand model (Do_Neuroscience, CC BY-NC 4.0) is a left hand: fingers along +Y, thumb towards -Z,
 * palm facing -X. Every finger flexes by a positive rotation about its bone's local +Z; local +Y runs
 * along the bone, so local -X is the palm side.
 *
 * Its rig root carries a non-uniform scale, so a bone rotating under it would stretch as it bends.
 * `normalise` bakes that scale away: every bone gets an orthonormal frame at its true position and
 * the inverse bind matrices are recomputed, so the mesh is unchanged at rest and every bone is rigid.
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
  const [left, right] = await Promise.all([loader.parseAsync(data.slice(0), ''), loader.parseAsync(data.slice(0), '')])
  return { left: makeRig(left.scene, 'left'), right: makeRig(right.scene, 'right') }
}

function makeRig(scene: Group, side: Side): HandRig {
  let mesh: SkinnedMesh | null = null
  scene.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) mesh = o as SkinnedMesh
  })
  if (!mesh) throw new Error('Hand model has no skinned mesh')
  const skinned: SkinnedMesh = mesh
  normalise(skinned)
  const bones = new Map(skinned.skeleton.bones.map((b) => [b.name, b]))
  const rest = new Map(skinned.skeleton.bones.map((b) => [b.name, b.quaternion.clone()]))
  skinned.material = new MeshStandardMaterial({
    color: side === 'left' ? 0xe3b49a : 0xe8bba2,
    roughness: 0.62,
    metalness: 0,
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
  const root = new Group()
  root.name = `${side}-hand`
  root.add(scene)
  const tips = measureTips(skinned, bones)
  return { side, root, mesh: skinned, depthMesh, bones, rest, tipLength: tips.length, tipSkin: tips.skin }
}

/** Gives every bone a rigid, orthonormal frame at its current world position and rebinds the mesh. */
function normalise(mesh: SkinnedMesh): void {
  const top = rootOf(mesh)
  top.updateMatrixWorld(true)
  const bones = mesh.skeleton.bones
  const world = new Map<Bone, { p: Vector3; q: Quaternion }>()
  const m = new Matrix4()
  for (const b of bones) {
    const e = b.matrixWorld.elements
    const y = new Vector3(e[4], e[5], e[6]).normalize()
    const z = new Vector3(e[8], e[9], e[10])
    z.addScaledVector(y, -z.dot(y)).normalize()
    const x = new Vector3().crossVectors(y, z)
    m.makeBasis(x, y, z)
    world.set(b, { p: new Vector3(e[12], e[13], e[14]), q: new Quaternion().setFromRotationMatrix(m) })
  }
  // Everything above the skeleton becomes the identity; the bones carry the whole transform.
  for (let o: Object3D | null = bones[0].parent; o; o = o.parent) {
    o.position.set(0, 0, 0)
    o.quaternion.identity()
    o.scale.set(1, 1, 1)
  }
  for (const b of bones) {
    const own = world.get(b)!
    const parent = b.parent instanceof Bone ? world.get(b.parent) : undefined
    if (parent) {
      const inv = parent.q.clone().invert()
      b.position.copy(own.p).sub(parent.p).applyQuaternion(inv)
      b.quaternion.copy(inv).multiply(own.q)
    } else {
      b.position.copy(own.p)
      b.quaternion.copy(own.q)
    }
    b.scale.set(1, 1, 1)
  }
  top.updateMatrixWorld(true)
  mesh.skeleton.calculateInverses()
}

function rootOf(o: Object3D): Object3D {
  while (o.parent) o = o.parent
  return o
}

/**
 * Each fingertip from the mesh: the distance from the last joint to the furthest vertex along the bone, and
 * the vertices that bound the tip from below in any playing orientation (the support points of the rigid
 * part of the last segment for directions on its palmar and distal side).
 */
function measureTips(mesh: SkinnedMesh, bones: Map<string, Bone>): { length: Record<Finger, number>; skin: Record<Finger, Float32Array> } {
  const pos = mesh.geometry.getAttribute('position')
  const idx = mesh.geometry.getAttribute('skinIndex')
  const wt = mesh.geometry.getAttribute('skinWeight')
  const names = mesh.skeleton.bones.map((b) => b.name)
  const length = {} as Record<Finger, number>
  const skin = {} as Record<Finger, Float32Array>
  const v = new Vector3()
  // Directions on the palmar (-x) and distal (+y) side of the bone, either side (z) included: a 9 x 9 grid.
  const dirs: Vector3[] = []
  for (let a = -30; a <= 120; a += 150 / 8) {
    for (let b = -80; b <= 80; b += 20) {
      const ar = (a * Math.PI) / 180
      const br = (b * Math.PI) / 180
      dirs.push(new Vector3(-Math.cos(ar) * Math.cos(br), Math.sin(ar) * Math.cos(br), Math.sin(br)))
    }
  }
  for (const f of [1, 2, 3, 4, 5] as Finger[]) {
    const last = FINGER_BONES[f][3]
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
      if (w > 0.98) rigid.push(v.clone())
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
