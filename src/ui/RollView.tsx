import { useEffect, useRef } from 'react'
import { handOf } from '../score/build'
import type { Session } from '../session'

const BLACK = new Set([1, 3, 6, 8, 10])
const COLORS = {
  right: '#5b8def',
  left: '#b07cf7',
  single: '#38bdf8',
  other: 'rgba(148, 163, 184, 0.32)',
  good: '#22c55e',
  close: '#f5a524',
  missed: '#ef4444',
}

/**
 * Falling notes onto a keyboard. Time runs downwards; the line above the keys is "now".
 * With keysOnly it is just the keyboard: what you press, and the next keys if asked for.
 */
export function RollView({ session, keysOnly = false }: { session: Session; keysOnly?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d')!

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
      const ahead = session.prefs.rollSeconds * 1000 * engine.settings.tempo
      const pxPerMs = area / ahead
      const pos = engine.position
      const mine = new Set(engine.settings.mode === 'listen' ? score.staves : engine.settings.practise)
      const step = engine.currentStep()
      const stepIds = new Set(step?.notes.map((n) => n.id))
      const sounding = new Set<number>()

      // Beat lines: faint on each beat, stronger on the downbeat.
      for (const b of score.beats) {
        if (b.ms < pos) continue
        if (b.ms > pos + ahead) break
        const y = area - (b.ms - pos) * pxPerMs
        ctx.fillStyle = b.downbeat ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.05)'
        ctx.fillRect(0, Math.round(y), W, 1)
      }

      // Octave guides
      ctx.fillStyle = 'rgba(255,255,255,0.035)'
      for (const p of whites) if (p % 12 === 0) ctx.fillRect(keyRect(p)[0], 0, 1, area)

      for (const n of score.notes) {
        if (n.onMs > pos + ahead) break
        if (keysOnly) {
          if (n.onMs > pos) break
          if (!mine.has(n.staff) && pos < n.onMs + n.durMs && n.onMs + n.durMs > pos) sounding.add(n.pitch)
          continue
        }
        if (n.onMs + n.durMs < pos - 50) continue
        if (n.pitch < lo || n.pitch > hi) continue
        const isMine = mine.has(n.staff)
        if (!isMine && n.onMs <= pos && pos < n.onMs + n.durMs) sounding.add(n.pitch)
        const [x, w] = keyRect(n.pitch)
        const yOn = area - (n.onMs - pos) * pxPerMs
        const yOff = area - (n.onMs + n.durMs - pos) * pxPerMs
        const top = Math.max(0, yOff)
        const bottom = Math.min(area, yOn)
        if (bottom <= top) continue
        const result = engine.results.get(n.id)
        const hand = handOf(score, n.staff)
        let color = isMine ? COLORS[hand ?? 'single'] : COLORS.other
        if (result === 'good') color = COLORS.good
        else if (result === 'missed') color = COLORS.missed
        else if (result) color = COLORS.close
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.roundRect(x + 1.5, top, Math.max(w - 3, 2), Math.max(bottom - top, 3), Math.min(5, w / 3))
        ctx.fill()
        if (stepIds.has(n.id)) {
          ctx.strokeStyle = '#ffffff'
          ctx.lineWidth = 2
          ctx.stroke()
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
        if (j === 'match') return COLORS.good
        if (j === 'wrong') return COLORS.missed
        if (j === 'ignored') return '#94a3b8'
        if (sounding.has(p)) return BLACK.has(p % 12) ? '#64748b' : '#cbd5e1'
        return null
      }
      const expected = new Map<number, string>()
      if (session.prefs.targets) for (const n of step?.notes ?? []) if (!engine.results.has(n.id)) expected.set(n.pitch, COLORS[handOf(score, n.staff) ?? 'single'])

      for (const p of whites) {
        const [x, w] = keyRect(p)
        ctx.fillStyle = keyColor(p) ?? '#f4f1ea'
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
        ctx.fillStyle = keyColor(p) ?? '#1c2230'
        ctx.fillRect(x, area + 1, w, kh * 0.62)
      }
      for (const [p, color] of expected) {
        const [x, w] = keyRect(p)
        const black = BLACK.has(p % 12)
        const cy = area + (black ? kh * 0.62 - w * 0.6 : kh - Math.min(26, kh * 0.3))
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(x + w / 2, cy, Math.max(3, w * 0.22), 0, Math.PI * 2)
        ctx.fill()
      }
    }

    const off = session.on('frame', draw)
    draw()
    return off
  }, [session, keysOnly])

  return <canvas className={`roll ${keysOnly ? 'keys-only' : ''}`} ref={canvasRef} />
}
