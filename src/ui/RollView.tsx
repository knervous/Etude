import { useEffect, useRef } from 'react'
import { handOf, otherStaves, singleHand } from '../score/build'
import { pitchClassName } from '../score/pitch'
import type { Session } from '../session'
import { KeyboardToggles } from './Layout'
import { attachNotePointer } from './notePointer'

const BLACK = new Set([1, 3, 6, 8, 10])
/** A colour (#rrggbb or rgb/rgba) at another opacity. */
function rgba(color: string, a: number): string {
  if (color.startsWith('#')) {
    const n = parseInt(color.slice(1, 7), 16)
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
  }
  const [r, g, b] = color.replace(/[^\d.,]/g, '').split(',')
  return `rgba(${r}, ${g}, ${b}, ${a})`
}

const COLORS = {
  right: '#5b8def',
  left: '#b07cf7',
  single: '#38bdf8',
  other: 'rgba(148, 163, 184, 0.32)',
  good: '#22c55e',
  close: '#f5a524',
  missed: '#ef4444',
  hint: '#f59e0b',
}

/**
 * Falling notes onto a keyboard. Time runs downwards; the line above the keys is "now".
 * With keysOnly it is just the keyboard: what you press, and the next keys if asked for.
 * Practising one hand of a two-staff part leaves the other hand's notes out of the roll. Click or tap a key,
 * or a falling note, to play it. With key lanes on, each key has a lane up the roll, lit as the key is (the note
 * sounding on it, the next note, what is held), fading towards the top.
 */
export function RollView({ session, keysOnly = false }: { session: Session; keysOnly?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d')!
    // What was last drawn where, in CSS pixels, to find the key or note under a pointer.
    let hit: { lo: number; hi: number; area: number; kh: number; keyRect: (p: number) => [number, number]; whites: number[]; ww: number } | null = null
    let drawn: Array<[number, number, number, number, number]> = []
    const pick = (clientX: number, clientY: number): number | null => {
      if (!hit) return null
      const r = canvas.getBoundingClientRect()
      const x = clientX - r.left
      const y = clientY - r.top
      if (y < hit.area) {
        for (let i = drawn.length - 1; i >= 0; i--) {
          const [nx, ny, nw, nh, pitch] = drawn[i]
          if (x >= nx && x <= nx + nw && y >= ny && y <= ny + nh) return pitch
        }
        return null
      }
      if (y <= hit.area + hit.kh * 0.62) {
        for (let p = hit.lo; p <= hit.hi; p++) {
          if (!BLACK.has(p % 12)) continue
          const [bx, bw] = hit.keyRect(p)
          if (x >= bx && x <= bx + bw) return p
        }
      }
      return hit.whites[Math.min(hit.whites.length - 1, Math.max(0, Math.floor(x / hit.ww)))] ?? null
    }
    const unpoint = attachNotePointer(canvas, canvas, session, pick)

    const draw = () => {
      const dpr = window.devicePixelRatio || 1
      const W = canvas.clientWidth
      const H = canvas.clientHeight
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr)
        canvas.height = Math.round(H * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#10141b'
      ctx.fillRect(0, 0, W, H)
      const score = session.score
      const engine = session.engine
      if (!score || !engine) return

      // Key range: the piece's range rounded out to whole octaves, at least three octaves.
      let lo = Math.max(21, Math.floor((score.minPitch - 1) / 12) * 12)
      let hi = Math.min(108, Math.ceil((score.maxPitch + 2) / 12) * 12 - 1)
      while (hi - lo < 35) {
        if (lo > 21) lo -= 12
        if (hi - lo < 35 && hi < 108) hi += 12
        if (lo <= 21 && hi >= 108) break
      }
      const whites: number[] = []
      for (let p = lo; p <= hi; p++) if (!BLACK.has(p % 12)) whites.push(p)
      const ww = W / whites.length
      const whiteIndex = new Map(whites.map((p, i) => [p, i]))
      const keyRect = (p: number): [number, number] => {
        if (!BLACK.has(p % 12)) return [whiteIndex.get(p)! * ww, ww]
        const left = whiteIndex.get(p - 1)
        return left === undefined ? [-100, 0] : [(left + 1) * ww - ww * 0.3, ww * 0.6]
      }
      const kh = keysOnly ? H : Math.min(H * 0.32, ww * 5.2, 150)
      const area = H - kh
      hit = { lo, hi, area, kh, keyRect, whites, ww }
      drawn = []
      const ahead = session.prefs.rollSeconds * 1000 * engine.settings.tempo
      const pxPerMs = area / ahead
      const pos = engine.position
      const mine = new Set(engine.settings.mode === 'listen' ? score.staves : engine.settings.practise)
      const step = engine.currentStep()
      const stepIds = new Set(step?.notes.map((n) => n.id))
      const sounding = new Set<number>()
      const part = score.parts[session.partIndex]
      const hands = session.prefs.hands
      // Only the chosen part, and with one hand practised, not the other hand's notes either.
      const hidden = new Set(otherStaves(score, session.partIndex))
      if (!keysOnly && part?.staves.length === 2 && hands !== 'both') hidden.add(part.staves[hands === 'right' ? 1 : 0])
      const single = singleHand(score, session.partIndex, hands)
      const sideOf = (staff: number) => handOf(score, staff) ?? (single && part?.staves.includes(staff) ? single : null)
      const names = !keysOnly && session.prefs.noteNames
      const noteColor = (n: (typeof score.notes)[number]): string => {
        const result = engine.results.get(n.id)
        if (result === 'good') return COLORS.good
        if (result === 'missed') return COLORS.missed
        if (result) return COLORS.close
        return mine.has(n.staff) ? COLORS[sideOf(n.staff) ?? 'single'] : COLORS.other
      }
      const heldColor = (j: string) => (j === 'match' ? COLORS.good : j === 'wrong' ? COLORS.missed : '#94a3b8')
      // Next keys: always with the targets setting, otherwise only as a hint once the player is stuck.
      const expected = new Map<number, string>()
      const hinting = !session.prefs.targets
      const shown = hinting ? engine.hint() : (step?.notes ?? []).filter((n) => !engine.results.has(n.id))
      for (const n of shown) expected.set(n.pitch, hinting ? COLORS.hint : COLORS[sideOf(n.staff) ?? 'single'])

      // Beat lines: faint on each beat, stronger on the downbeat.
      for (const b of score.beats) {
        if (b.ms < pos) continue
        if (b.ms > pos + ahead) break
        const y = area - (b.ms - pos) * pxPerMs
        ctx.fillStyle = b.downbeat ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.05)'
        ctx.fillRect(0, Math.round(y), W, 1)
      }

      // The sustain pedal as marked: a strip down the left edge, falling with the notes; a lift shows as a gap.
      if (!keysOnly) {
        ctx.fillStyle = 'rgba(79, 182, 163, 0.8)'
        for (const span of session.pedalOf()) {
          if (span.onMs > pos + ahead) break
          if (span.offMs <= pos) continue
          const top = Math.max(0, area - (span.offMs - pos) * pxPerMs) + 2
          const bottom = Math.min(area, area - (span.onMs - pos) * pxPerMs) - 2
          if (bottom > top) ctx.fillRect(3, top, 5, bottom - top)
        }
      }

      // Octave guides
      ctx.fillStyle = 'rgba(255,255,255,0.035)'
      for (const p of whites) if (p % 12 === 0) ctx.fillRect(keyRect(p)[0], 0, 1, area)

      // The keys' lanes: lit as the keys are (a note sounding on it, then the next note, then what is held), fading
      // towards the top; the black keys' lanes dark over the white keys'.
      if (!keysOnly && session.prefs.keyLanes) {
        const lit = new Map<number, string>()
        for (const n of score.notes) {
          if (n.onMs > pos) break
          if (n.onMs + n.durMs > pos && !hidden.has(n.staff)) lit.set(n.pitch, noteColor(n))
        }
        for (const [p, color] of expected) if (!session.held.has(p)) lit.set(p, color)
        for (const [p, j] of session.held) lit.set(p, heldColor(j))
        const strip = (p: number, color: string, alpha: number) => {
          const [x, w] = keyRect(p)
          const fade = ctx.createLinearGradient(0, 0, 0, area)
          fade.addColorStop(0, rgba(color, 0))
          fade.addColorStop(0.55, rgba(color, alpha * 0.55))
          fade.addColorStop(1, rgba(color, alpha))
          ctx.fillStyle = fade
          ctx.fillRect(x + 0.5, 0, w - 1, area)
        }
        for (const p of whites) strip(p, lit.get(p) ?? '#d1dbef', lit.has(p) ? 0.7 : 0.2)
        for (let p = lo; p <= hi; p++) if (BLACK.has(p % 12)) strip(p, lit.get(p) ?? '#000000', lit.has(p) ? 0.7 : 0.55)
      }

      for (const n of score.notes) {
        if (n.onMs > pos + ahead) break
        if (keysOnly) {
          if (n.onMs > pos) break
          if (!mine.has(n.staff) && !hidden.has(n.staff) && pos < n.onMs + n.durMs && n.onMs + n.durMs > pos) sounding.add(n.pitch)
          continue
        }
        if (n.onMs + n.durMs < pos - 50) continue
        if (n.pitch < lo || n.pitch > hi || hidden.has(n.staff)) continue
        const isMine = mine.has(n.staff)
        if (!isMine && n.onMs <= pos && pos < n.onMs + n.durMs) sounding.add(n.pitch)
        const [x, w] = keyRect(n.pitch)
        const yOn = area - (n.onMs - pos) * pxPerMs
        const yOff = area - (n.onMs + n.durMs - pos) * pxPerMs
        const top = Math.max(0, yOff)
        const bottom = Math.min(area, yOn)
        if (bottom <= top) continue
        ctx.fillStyle = noteColor(n)
        ctx.beginPath()
        ctx.roundRect(x + 1.5, top, Math.max(w - 3, 2), Math.max(bottom - top, 3), Math.min(5, w / 3))
        ctx.fill()
        drawn.push([x, top, w, Math.max(bottom - top, 3), n.pitch])
        if (stepIds.has(n.id)) {
          ctx.strokeStyle = '#ffffff'
          ctx.lineWidth = 2
          ctx.stroke()
        }
        // The note's name as written, at its leading end, where it is wide and long enough to hold it.
        if (names && w >= 9 && bottom - top >= 13) {
          ctx.fillStyle = 'rgba(11, 15, 22, 0.85)'
          ctx.font = `600 ${Math.min(11, Math.max(8, w * 0.55))}px system-ui, sans-serif`
          ctx.textAlign = 'center'
          ctx.fillText(pitchClassName(n.pitch, n.pname), x + w / 2, bottom - 4)
        }
      }

      // Now line
      if (!keysOnly) {
        ctx.fillStyle = engine.waiting ? '#f5a524' : 'rgba(255,255,255,0.55)'
        ctx.fillRect(0, area - 1, W, 2)
      }

      // Keys
      const keyColor = (p: number): string | null => {
        const j = session.held.get(p)
        if (j) return heldColor(j)
        if (sounding.has(p)) return BLACK.has(p % 12) ? '#64748b' : '#cbd5e1'
        return null
      }
      const pulse = hinting ? 0.7 + 0.3 * Math.sin(performance.now() / 160) : 1

      const hintFill = (p: number, black: boolean) => (expected.has(p) && hinting ? (black ? '#8a5a0a' : '#fde7b0') : null)
      for (const p of whites) {
        const [x, w] = keyRect(p)
        ctx.fillStyle = keyColor(p) ?? hintFill(p, false) ?? '#f4f1ea'
        ctx.fillRect(x + 0.5, area + 1, w - 1, kh - 1)
        if (p % 12 === 0) {
          ctx.fillStyle = '#7b8494'
          ctx.font = `${Math.min(11, ww * 0.45)}px system-ui, sans-serif`
          ctx.textAlign = 'center'
          ctx.fillText(`C${p / 12 - 1}`, x + w / 2, area + kh - 6)
        }
      }
      for (let p = lo; p <= hi; p++) {
        if (!BLACK.has(p % 12)) continue
        const [x, w] = keyRect(p)
        ctx.fillStyle = keyColor(p) ?? hintFill(p, true) ?? '#1c2230'
        ctx.fillRect(x, area + 1, w, kh * 0.62)
      }
      ctx.globalAlpha = pulse
      for (const [p, color] of expected) {
        const [x, w] = keyRect(p)
        const black = BLACK.has(p % 12)
        const cy = area + (black ? kh * 0.62 - w * 0.6 : kh - Math.min(26, kh * 0.3))
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(x + w / 2, cy, Math.max(3, w * 0.22), 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }

    const off = session.on('frame', draw)
    draw()
    return () => {
      off()
      unpoint()
    }
  }, [session, keysOnly])

  return <canvas className={`roll ${keysOnly ? 'keys-only' : ''}`} ref={canvasRef} style={{ touchAction: 'none' }} />
}

/** The flat keyboard as a pane: falling notes over it in the roll (or when switched on under the staff), with its switches. */
export function RollPane({ session, roll }: { session: Session; roll: boolean }) {
  return (
    <div className="roll-pane">
      <RollView session={session} keysOnly={!roll && !session.prefs.falling} />
      <div className="view3d-tools" role="toolbar" aria-label="Keyboard">
        <KeyboardToggles session={session} roll={roll} three={false} />
      </div>
    </div>
  )
}
