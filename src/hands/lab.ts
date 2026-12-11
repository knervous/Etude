// Development page for the hands: tools/hands-lab.html. Not part of the app build.
// ?t=<ms> freezes time; ?play=1 loops; ?piece=scale|fast|black|bmajor|chords|octaves|alberti|leaps picks the
// test part; ?cam=x,y,z moves the camera; ?size=small|medium|large sets the hand size.
// ?pose=f:flex,spread,pip,dip;… shows the right hand held still over middle C with those joint angles (degrees,
// thumb: CMC flexion, abduction, MCP, IP), e.g. ?pose=1:20,30,10,5;2:25,0,45,12 — for checking the rig's axes. The readout shows, per frame, the deepest the skin goes into a key
// it is not playing (and into its own, beyond the key's travel), the skin's stretch, and per finger its
// phase, how far the IK falls short of its target and its joint angles.
import handUrl from '../../public/hand.glb?url'
import { anglesOf, penetration, Skin } from './audit'
import { fingerHand } from './fingering'
import { resetPose, setFinger, type SolveInfo } from './ik'
import { poseHand } from './pose'
import { keyCenter } from './keyboard'
import { DEFAULT_PARAMS, planHand, sampleHand, type HandTrack } from './motion'
import type { HandNote } from './notes'
import { handScale, measureProfile } from './profile'
import { loadHands, type Finger, type Side } from './rig'
import { specFor, type HandSize } from './spec'
import { HandsScene, placeHand } from './scene'
import { lastArm, type ArmInfo } from './arm'

const params = new URLSearchParams(location.search)
const info = document.getElementById('info')!
const canvas = document.createElement('canvas')
document.body.appendChild(canvas)
const view = new HandsScene(canvas)
// The scene's own orbit controls; the lab's camera settings switch off its automatic framing.
const controls = view.controls

const note = (id: string, pitch: number, onMs: number, durMs: number): HandNote => ({ id, pitch, onMs, offMs: onMs + durMs, grace: false })
const line = (prefix: string, pitches: number[], step: number, start = 0) => pitches.map((p, i) => note(prefix + i, p, start + i * step, step))
const upDown = (from: number[]) => from.concat(from.slice(0, -1).reverse())
const PIECES: Record<string, Partial<Record<Side, HandNote[]>>> = {
  scale: {
    right: line('r', [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 77, 76, 74, 72, 71, 69, 67, 65, 64, 62, 60], 300),
    left: line('l', [48, 50, 52, 53, 55, 57, 59, 60, 59, 57, 55, 53, 52, 50, 48], 450),
  },
  fast: { right: line('r', upDown([60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84]), 110) },
  // The tests' scales (contact.test.ts).
  testscale: { right: line('s', upDown([60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84]), 180) },
  testleft: { left: line('l', upDown([36, 38, 40, 41, 43, 45, 47, 48, 50, 52, 53, 55, 57, 59, 60]), 180) },
  black: { right: line('r', [66, 68, 70, 73, 75, 73, 70, 68, 66, 63, 61, 63, 66, 70, 68, 66], 220) },
  bmajor: { right: line('r', upDown([59, 61, 63, 64, 66, 68, 70, 71, 73, 75, 76, 78, 80, 82, 83]), 200) },
  alberti: {
    right: line('r', [72, 76, 79, 76, 74, 77, 79, 77, 72, 76, 79, 84], 600),
    left: line('l', [48, 55, 52, 55, 47, 55, 50, 55, 48, 55, 52, 55, 47, 55, 50, 55, 48, 55, 52, 55, 48, 55, 52, 55], 300),
  },
  chords: {
    right: [[60, 64, 67], [60, 65, 69], [59, 62, 67], [60, 64, 67], [63, 67, 70], [61, 65, 68], [66, 70, 73]].flatMap((c, i) => c.map((p, j) => note(`r${i}-${j}`, p, i * 900, 800))),
    left: [[48, 55], [41, 53], [43, 55], [48, 55], [39, 51], [37, 49], [42, 54]].flatMap((c, i) => c.map((p, j) => note(`l${i}-${j}`, p, i * 900, 800))),
  },
  octaves: { right: [60, 62, 64, 66, 67, 69, 70, 72].flatMap((p, i) => [note(`o${i}a`, p, i * 250, 240), note(`o${i}b`, p + 12, i * 250, 240)]) },
  leaps: { left: line('l', [36, 48, 43, 55, 41, 53, 31, 43, 36, 48, 40, 52], 300) },
}
const piece = PIECES[params.get('piece') ?? 'scale'] ?? PIECES.scale
const FINGERS: Finger[] = [1, 2, 3, 4, 5]

loadHands(handUrl, specFor((params.get('size') ?? 'medium') as HandSize)).then((hands) => {
  if (params.has('pose')) return gallery(hands)
  const scale = handScale()
  const profile = measureProfile(hands.right, scale)
  view.setHands(hands)
  const tracks: Partial<Record<Side, HandTrack>> = {}
  const skins: Partial<Record<Side, Skin>> = {}
  let end = 0
  for (const side of ['left', 'right'] as const) {
    const notes = piece[side]
    hands[side].root.visible = !!notes
    if (!notes) continue
    const fingers = new Map<string, Finger>()
    for (const [id, f] of fingerHand(side, notes).fingers) if (f) fingers.set(id, f)
    tracks[side] = planHand(side, [], notes, fingers, { tempo: 1, profile, params: DEFAULT_PARAMS })
    end = Math.max(end, ...notes.map((n) => n.offMs))
    // Skin edge lengths at rest, for the stretch readout.
    const skin = new Skin(hands[side])
    resetPose(hands[side])
    placeHand(hands[side], { x: 0, y: 100, z: 0, yaw: 0, pitch: 0, roll: 0 }, scale)
    skin.calibrate()
    skins[side] = skin
  }
  const xs = Object.values(piece).flat().map((n) => keyCenter(n.pitch))
  const lo = Math.min(...xs) - 60
  const hi = Math.max(...xs) + 60
  const [cx, cy, cz] = (params.get('cam') ?? '').split(',').map(Number)
  let framed = false
  const t0 = performance.now()
  const fmt = (v: number, d = 0) => v.toFixed(d)
  view.renderer.setAnimationLoop((now) => {
    if (view.resize() || !framed) {
      view.frame(lo, hi, now, true)
      if (params.has('cam')) {
        view.userCamera = true
        view.camera.position.set(cx, cy, cz)
      }
      controls.target.set((lo + hi) / 2, 0, -60)
      framed = true
    }
    const t = params.has('t') ? Number(params.get('t')) : params.get('play') ? ((now - t0) % (end + 800)) - 400 : 0
    const lines = [`t = ${fmt(t)} ms   wrist height ${profile.wristHeight} mm, reach ${JSON.stringify(profile.reach)}`]
    const depth = new Map<number, number>()
    for (const side of ['left', 'right'] as const) {
      const track = tracks[side]
      if (!track) continue
      const frame = sampleHand(track, t)
      const rig = hands[side]
      const infos: Partial<Record<Finger, SolveInfo>> = { 1: {} as SolveInfo, 2: {} as SolveInfo, 3: {} as SolveInfo, 4: {} as SolveInfo, 5: {} as SolveInfo }
      const misses = poseHand(rig, track, t, frame, infos)
      const own: Partial<Record<Finger, number>> = {}
      for (const f of FINGERS) {
        const d = infos[f]!
        const miss = misses[f]
        const a = anglesOf(rig, f)
        const c = track.byFinger[f].find((c) => c.start <= t && t <= c.up)
        if (c) own[f] = c.pitch
        lines.push(`  ${side} ${f} ${frame.phase[f].padEnd(7)} ${c ? `key ${c.pitch}` : '      '} miss ${fmt(miss, 1).padStart(4)} mm${d.clamped ? ' (at a limit)' : ''}  flex ${fmt(a.flex)} spread ${fmt(a.spread)} curl ${fmt(a.hinge[0])}°`)
      }
      rig.root.updateMatrixWorld(true)
      const skin = skins[side]!
      skin.update()
      for (const d of frame.down) depth.set(d.pitch, Math.max(depth.get(d.pitch) ?? 0, d.depth))
      const p = penetration(skin, new Map(frame.down.map((d) => [d.pitch, d.depth])), own)
      const st = skin.stretch()
      const where = (h: typeof p.worst) => (h ? `${fmt(h.depth, 1)} mm (finger ${h.part.finger || 'palm'} segment ${h.part.segment}, key ${h.pitch})` : '0')
      const arm = armInfo(rig)
      lines.push(`${side}: wrist flex ${fmt(arm.flex)}° deviation ${fmt(arm.deviation)}° (+ ulnar) forearm rotation ${fmt(arm.twist)}° elbow ${[arm.elbow.x, arm.elbow.y, arm.elbow.z].map((v) => fmt(v)).join(',')}${arm.clamped ? ' (outside playing range)' : ''}`)
      lines.push(`${side}: wrist ${[frame.wrist.x, frame.wrist.y, frame.wrist.z].map((v) => fmt(v)).join(',')} yaw ${fmt(frame.wrist.yaw * 57.3, 1)}°  into keys ${where(p.worst)}  own key ${where(p.own)}  skin stretch ${fmt(st.ratio, 2)}× squash ${fmt(st.squash, 2)}×`)
    }
    view.setKeys(depth, new Map())
    controls.update()
    view.render()
    info.textContent = lines.join('\n')
  })
})

/** The right hand held still with the joint angles from ?pose, the left hidden. */
function gallery(hands: Awaited<ReturnType<typeof loadHands>>): void {
  view.setHands(hands)
  hands.left.root.visible = false
  const rig = hands.right
  const angles = new Map<Finger, number[]>()
  for (const part of (params.get('pose') ?? '').split(';')) {
    const [f, list] = part.split(':')
    if (f && list) angles.set(Number(f) as Finger, list.split(',').map(Number))
  }
  const cx = keyCenter(62)
  view.renderer.setAnimationLoop((now) => {
    if (view.resize()) view.frame(cx - 120, cx + 120, now, true)
    resetPose(rig)
    placeHand(rig, { x: cx, y: 90, z: 70, yaw: 0, pitch: (Number(params.get('pitch') ?? -10) * Math.PI) / 180, roll: 0 }, handScale())
    for (const [f, [flex = 0, spread = 0, pip = 0, dip = 0]] of angles) setFinger(rig, f, { flex, spread, pip, dip })
    rig.root.updateMatrixWorld(true)
    if (params.has('cam')) {
      const [x, y, z] = (params.get('cam') ?? '').split(',').map(Number)
      view.userCamera = true
      view.camera.position.set(x, y, z)
      controls.target.set(cx, 40, 0)
    }
    controls.update()
    view.render()
    info.textContent = `pose ${params.get('pose')}`
  })
}

function armInfo(rig: Parameters<typeof lastArm>[0]): ArmInfo {
  return lastArm(rig)
}
