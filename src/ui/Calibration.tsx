import { useEffect, useRef, useState } from 'react'
import { median } from '../progress/store'
import type { Session } from '../session'

const BEAT_MS = 600
const LEAD = 2
const SCORED = 8

type Phase = 'intro' | 'running' | 'done'

/**
 * Tap along with clicks to measure the delay between hearing a sound and the key press arriving
 * (audio output plus MIDI input). The median offset is subtracted from every press when grading.
 */
export function Calibration({ session, onClose }: { session: Session; onClose: () => void }) {
  const [phase, setPhase] = useState<Phase>('intro')
  const [beat, setBeat] = useState(-1)
  const [offsets, setOffsets] = useState<Array<number | null>>([])
  const clicks = useRef<number[]>([])
  const timers = useRef<number[]>([])

  const stop = () => {
    timers.current.forEach(clearTimeout)
    timers.current.length = 0
    session.setCapture(null)
  }
  useEffect(() => {
    const pending = timers.current
    return () => {
      pending.forEach(clearTimeout)
      session.setCapture(null)
    }
  }, [session])

  const tap = (time: number) => {
    const c = clicks.current
    if (!c.length) return
    let best = -1
    for (let i = LEAD; i < c.length; i++) if (best < 0 || Math.abs(time - c[i]) < Math.abs(time - c[best])) best = i
    const offset = time - c[best]
    if (offset < -200 || offset > 450) return
    setOffsets((o) => (o[best - LEAD] === null ? Object.assign([...o], { [best - LEAD]: Math.round(offset) }) : o))
  }

  const start = async () => {
    stop()
    await session.enableAudio()
    const synth = session.synth
    if (!synth?.ready) return
    const t0 = synth.ctx.currentTime + 0.5
    clicks.current = []
    for (let i = 0; i < LEAD + SCORED; i++) {
      const at = t0 + (i * BEAT_MS) / 1000
      synth.click(i < LEAD || (i - LEAD) % 4 === 0, at)
      const perf = synth.perfTimeOf(at)
      clicks.current.push(perf)
      timers.current.push(window.setTimeout(() => setBeat(i), Math.max(0, perf - performance.now())))
    }
    const end = clicks.current[clicks.current.length - 1] + BEAT_MS
    timers.current.push(window.setTimeout(() => {
      session.setCapture(null)
      setPhase('done')
    }, end - performance.now()))
    setOffsets(Array(SCORED).fill(null))
    setBeat(-1)
    setPhase('running')
    session.setCapture((e) => tap(e.time))
  }

  // Space or Enter also taps, for checking the screen and speakers without a keyboard.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (phase === 'running' && (e.code === 'Space' || e.code === 'Enter') && !e.repeat) {
        e.preventDefault()
        e.stopPropagation()
        tap(e.timeStamp)
      }
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })

  const answered = offsets.filter((o): o is number => o !== null)
  const result = answered.length >= SCORED / 2 ? Math.round(median(answered) ?? 0) : null
  const saved = session.prefs.latency
  const clamp = (ms: number) => Math.min(400, Math.max(0, ms))

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="calibration" role="dialog" aria-label="Timing check">
        <h2>Timing check</h2>
        {phase === 'intro' && (
          <>
            <p>
              You'll hear two lead-in clicks, then eight more. Play any key on your keyboard exactly with each of the eight. This measures how late
              presses arrive compared with the sound, which depends on your speakers or headphones and on the keyboard connection.
            </p>
            <p className="muted small">Current correction: {saved} ms. Use the same audio setup you use for practice.</p>
          </>
        )}
        {phase !== 'intro' && (
          <div className="beats" aria-hidden>
            {Array.from({ length: LEAD + SCORED }, (_, i) => {
              const o = i >= LEAD ? offsets[i - LEAD] : undefined
              return (
                <span key={i} className={`${i < LEAD ? 'lead' : ''} ${beat === i ? 'now' : ''} ${o !== null && o !== undefined ? 'hit' : ''}`}>
                  {o !== null && o !== undefined ? `${o > 0 ? '+' : ''}${o}` : ''}
                </span>
              )
            })}
          </div>
        )}
        {phase === 'running' && <p className="muted">{beat < LEAD ? 'Get ready…' : 'Play with each click'}</p>}
        {phase === 'done' && (
          <p>
            {result === null
              ? `Only ${answered.length} of ${SCORED} taps were counted. Try again, playing on each click.`
              : `Your presses arrive ${result} ms after the click${result < 0 ? ' (you played ahead)' : ''}. Etude will allow for ${clamp(result)} ms.`}
          </p>
        )}
        <footer>
          {phase === 'intro' && <button className="primary" onClick={() => void start()}>Start</button>}
          {phase === 'done' && result !== null && (
            <button className="primary" onClick={() => { session.setPrefs({ latency: clamp(result) }); onClose() }}>Use {clamp(result)} ms</button>
          )}
          {phase === 'done' && <button onClick={() => void start()}>Try again</button>}
          {saved !== 0 && phase !== 'running' && <button onClick={() => { session.setPrefs({ latency: 0 }); onClose() }}>Reset to 0</button>}
          <button onClick={onClose}>{phase === 'done' ? 'Close' : 'Cancel'}</button>
        </footer>
      </div>
    </div>
  )
}
