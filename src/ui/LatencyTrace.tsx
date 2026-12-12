import { useEffect, useReducer, useState } from 'react'
import { LatencyTrace, TEST_NOTE_COUNT, type MicCheck, type NoteTrace } from '../audio/latencyTrace'
import { spread } from '../audio/latencyStats'
import { noteName } from '../score/pitch'
import type { Session } from '../session'

interface Stage {
  label: string
  hint: string
  value: (n: NoteTrace) => number | null
}

const STAGES: Stage[] = [
  { label: 'Browser to page', hint: 'Time from MIDI receipt or test-note dispatch to Étude’s input handler.', value: (n) => n.handled - n.received },
  { label: 'Page to the synth', hint: "Time Étude spends processing the note before it reaches the synth.", value: (n) => n.posted - n.handled },
  // The audio thread's clock counts whole milliseconds, which can put this a little below zero; it never is.
  {
    label: 'Audio rendering', hint: "Wait for the next audio block plus synth processing, including first-use sample decoding. Resolution is about 1 ms.",
    value: (n) => Math.max(0, n.rendered - n.posted),
  },
  { label: 'Synth start and sample attack', hint: 'Time from the start of the audio block to the first audible sample.', value: (n) => n.attack },
  { label: 'Audio output', hint: "Browser estimate of buffering and device output delay, with about 1 ms resolution.", value: (n) => n.output },
]

const ms = (v: number | null | undefined) => (v === null || v === undefined ? '–' : Math.abs(v) < 10 ? v.toFixed(1) : String(Math.round(v)))
const SOURCES = { midi: 'MIDI', keys: 'computer key', mouse: 'mouse' } as const
const SELF_TEST_MS = 25

/** Times the player's notes from the browser to the speakers, stage by stage, and checks the output with the microphone. */
export function LatencyTraceDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const [trace, setTrace] = useState<LatencyTrace | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const [mic, setMic] = useState<MicCheck | string | null>(null)
  const [self, setSelf] = useState<number[] | string | null>(null)
  const [busy, setBusy] = useState<'notes' | 'mic' | 'self' | null>(null)
  const [played, setPlayed] = useState(0)

  useEffect(() => {
    let open = true
    let started: LatencyTrace | null = null
    void (async () => {
      if (!(await session.enableAudio()) || !session.synth) throw new Error(session.audioError ?? 'The audio did not start.')
      const t = await LatencyTrace.start(session.synth)
      if (!open) return t.stop()
      started = t
      t.onChange(redraw)
      session.setTracer((e, posted) => t.note(e, posted))
      setTrace(t)
    })().catch((e: Error) => open && setError(e.message))
    return () => {
      open = false
      session.setTracer(null)
      started?.stop()
    }
  }, [session])

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose])

  // Errors once the dialog has closed (the trace stops any test in progress) go nowhere.
  const runNotes = async () => {
    if (!trace) return
    setBusy('notes')
    setPlayed(0)
    try {
      await trace.testKeyboard((e) => session.input.emit(e), setPlayed)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(null)
  }
  const runMic = async () => {
    if (!trace) return
    setBusy('mic')
    try {
      setMic(await trace.micCheck())
    } catch (e) {
      setMic((e as Error).name === 'NotAllowedError' ? 'Allow microphone access in your browser and retry.' : (e as Error).message)
    }
    setBusy(null)
  }
  const runSelf = async () => {
    if (!trace) return
    setBusy('self')
    try {
      setSelf(await trace.selfTest(SELF_TEST_MS))
    } catch (e) {
      setSelf((e as Error).message)
    }
    setBusy(null)
  }

  const notes = trace?.notes ?? []
  const ctx = session.synth?.ctx

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="calibration latency-trace" role="dialog" aria-label="Piano latency">
        <h2>Piano latency</h2>
        <p>
          Play single notes a moment apart or select Play test notes. The trace starts when the browser receives each note and estimates when sound reaches the speakers. Test notes don’t count toward practice.
        </p>
        {error && <p className="instrument-error" role="alert">{error}</p>}
        {trace && !trace.tapped && <p className="instrument-error">Switch from {trace.sound} to a SoundFont piano to use the trace.</p>}
        <table>
          <thead>
            <tr><th>Stage</th><th>Median</th><th>Worst</th><th>Last</th></tr>
          </thead>
          <tbody>
            <tr className="unmeasured" title="The keyboard's own scan and its USB link happen before the browser sees the note.">
              <td>Keyboard and connection</td><td colSpan={3}>Outside the browser trace</td>
            </tr>
            {STAGES.map((stage) => {
              const values = notes.map(stage.value).filter((v): v is number => v !== null)
              const s = spread(values)
              return (
                <tr key={stage.label} title={stage.hint}>
                  <td>{stage.label}</td><td>{ms(s?.median)}</td><td>{ms(s?.worst)}</td><td>{notes[0] ? ms(stage.value(notes[0])) : '–'}</td>
                </tr>
              )
            })}
            {(() => {
              const s = spread(notes.map((n) => n.total).filter((v): v is number => v !== null))
              return <tr className="total"><td>Total, in ms</td><td>{ms(s?.median)}</td><td>{ms(s?.worst)}</td><td>{ms(notes[0]?.total)}</td></tr>
            })()}
          </tbody>
        </table>
        <p className="muted small">
          {notes.length ? `${notes.length} note${notes.length === 1 ? '' : 's'}` : 'No notes yet'}
          {notes[0] && ` · last: ${noteName(notes[0].pitch)} from ${notes[0].synthetic ? 'the test keyboard' : SOURCES[notes[0].source]}, velocity ${notes[0].velocity}`}
          {notes[0] && notes[0].attack === null && (notes[0].masked ? ' (other notes masked the start)' : ' (not heard)')}
          {ctx && ` · ${ctx.sampleRate / 1000} kHz, the browser reports ${ms(ctx.baseLatency * 1000)} ms base and ${ms((ctx.outputLatency || 0) * 1000)} ms output latency`}
          {trace && ` · ${trace.sound}`}
        </p>
        <div className="row">
          <button className="small-button" disabled={!trace || busy !== null} onClick={() => void runNotes()}>
            {busy === 'notes' ? `Playing test notes… ${played} of ${TEST_NOTE_COUNT}` : 'Play test notes'}
          </button>
          <button className="small-button" disabled={!notes.length || busy === 'notes'} onClick={() => trace?.clear()}>Clear</button>
        </div>
        <p className="muted small">
          The test keyboard sends {TEST_NOTE_COUNT} notes from a separate thread. Compare the first two runs to see the cost of decoding samples on first use.
        </p>
        <section className="mic-check">
          <h3>Microphone check</h3>
          <p className="muted small">
            Use speakers for this check. Étude plays eight clicks and measures the time it takes for your microphone to pick them up.
          </p>
          {mic !== null && <p>{typeof mic === 'string' ? mic : micResult(mic)}</p>}
          {self !== null && <p>{typeof self === 'string' ? self : selfResult(self)}</p>}
          <div className="row">
            <button className="small-button" disabled={!trace || busy !== null} onClick={() => void runMic()}>
              {busy === 'mic' ? 'Listening…' : mic ? 'Check again' : 'Start microphone check'}
            </button>
            <button className="small-button" disabled={!trace || busy !== null} onClick={() => void runSelf()}
              title={`Runs the check through a ${SELF_TEST_MS} ms delay inside the browser instead of the speakers and microphone, silently`}>
              {busy === 'self' ? 'Testing…' : 'Run silent self-test'}
            </button>
          </div>
        </section>
        <footer>
          <button onClick={onClose}>Close</button>
        </footer>
      </div>
    </div>
  )
}

function selfResult(roundTrips: number[]): string {
  const s = spread(roundTrips)
  if (!s) return 'The self-test detected no clicks.'
  const low = Math.min(...roundTrips).toFixed(1)
  const high = s.worst.toFixed(1)
  const found = low === high ? `${low} ms` : `${low} to ${high} ms`
  return `The self-test detected ${roundTrips.length} of 8 clicks at ${found} with a ${SELF_TEST_MS} ms test delay.`
}

function micResult(m: MicCheck): string {
  const rt = spread(m.roundTrips)
  const out = spread(m.outputs)
  if (!rt) return "The microphone didn't hear the clicks. Turn the speakers up, or move the microphone closer, and check again."
  const low = Math.min(...m.roundTrips)
  const heard = `The microphone picked up ${m.roundTrips.length} of ${m.played} clicks. Round-trip delay was ${ms(rt.median)} ms (range ${ms(low)}–${ms(rt.worst)} ms).`
  if (!out) return heard
  // About a millisecond for the sound to cross from the speakers to the microphone.
  const left = rt.median - out.median - 1 - (m.micLatency ?? 0)
  return m.micLatency === null
    ? `${heard} The browser estimates ${ms(out.median)} ms for output. The remaining ${ms(left)} ms includes microphone delay and any error in the output estimate.`
    : `${heard} The browser estimates ${ms(out.median)} ms for output and reports ${ms(m.micLatency)} ms for the microphone. That leaves ${ms(left)} ms unaccounted for.`
}
