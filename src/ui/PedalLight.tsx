import { useEffect, useRef } from 'react'
import { spanAt } from '../practice/pedal'
import type { Session } from '../session'

/**
 * The sustain pedal as marked at the current spot, and the player's own pedal beside it when a MIDI keyboard
 * is connected: green when they agree, amber when not. Information only; pedalling is never scored.
 */
export function PedalLight({ session }: { session: Session }) {
  const ref = useRef<HTMLSpanElement>(null)
  const spans = session.pedalOf()
  const hasMidi = session.input.status === 'ready'

  useEffect(() => session.on('frame', () => {
    const el = ref.current
    const engine = session.engine
    if (!el || !engine) return
    const marked = spanAt(session.pedalOf(), engine.position) >= 0
    const yours = session.pedalDown
    const state = `${marked ? 'down' : 'up'} ${hasMidi ? (yours === marked ? 'agree' : 'differ') : ''} ${yours ? 'yours' : ''}`
    if (el.dataset.state === state) return
    el.dataset.state = state
    el.classList.toggle('down', marked)
    el.classList.toggle('yours', hasMidi && yours)
    el.classList.toggle('agree', hasMidi && yours === marked)
    el.classList.toggle('differ', hasMidi && yours !== marked)
    el.title = `Sustain pedal: ${marked ? 'down here' : 'up here'} in the score${hasMidi ? ` · yours is ${yours ? 'down' : 'up'}` : ''} (not scored)`
  }), [session, hasMidi])

  if (!spans.length) return null
  return (
    <span className="pedal-light" ref={ref} aria-live="off">
      <b>Ped.</b>
      {hasMidi && <i aria-hidden />}
    </span>
  )
}
