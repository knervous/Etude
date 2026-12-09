import { useEffect, useRef } from 'react'
import { barShort } from '../score/types'
import type { Prefs, Session } from '../session'
import { CloseIcon, LoopIcon, MetronomeIcon } from './icons'

export function Segmented<T extends string>(props: {
  value: T
  options: Array<[T, string, string?]>
  onChange: (v: T) => void
  label: string
  className?: string
}) {
  return (
    <div className={`segmented ${props.className ?? ''}`} role="radiogroup" aria-label={props.label}>
      {props.options.map(([v, text, title]) => (
        <button key={v} role="radio" aria-checked={props.value === v} className={props.value === v ? 'on' : ''} title={title} onClick={() => props.onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  )
}

export function Switch(props: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; hint?: string }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span className="track" aria-hidden />
      <span className="text">
        {props.children}
        {props.hint && <small>{props.hint}</small>}
      </span>
    </label>
  )
}

/** A dot that flashes on each beat (brighter on the downbeat), redrawn every frame without React. */
export function BeatLight({ session }: { session: Session }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => session.on('frame', () => {
    const el = ref.current
    const engine = session.engine
    if (!el || !engine || !session.score) return
    const beat = session.beatNow()
    const live = (engine.running && !engine.waiting) || !!session.countIn
    el.dataset.beat = live && beat ? String(beat.number) : ''
    el.classList.toggle('down', live && beat?.number === 1)
  }), [session])
  return <span className="beat-light" ref={ref} data-beat="" aria-hidden />
}

export function TempoControl({ session }: { session: Session }) {
  const { prefs, score } = session
  const pct = Math.round(prefs.tempo * 100)
  const bpm = score ? Math.round(score.bpm * prefs.tempo) : null
  return (
    <label className="tempo" title="Practice tempo (↑ ↓)">
      <span className="tempo-bpm" aria-hidden>
        <i>♩</i>
        {bpm ?? '–'}
      </span>
      <input type="range" min={20} max={150} step={5} value={pct} aria-label="Tempo" onChange={(e) => session.setPrefs({ tempo: Number(e.target.value) / 100 })} />
      <output>{pct}%</output>
    </label>
  )
}

export function MetronomeToggle({ session }: { session: Session }) {
  const on = session.prefs.metronome
  return (
    <button className={`chip ${on ? 'on' : ''}`} onClick={() => session.setPrefs({ metronome: !on })} title="Metronome (M)" aria-pressed={on}>
      <MetronomeIcon />
      <BeatLight session={session} />
    </button>
  )
}

/** Loop on/off with its range; × clears it. Drag across the bar strip to set a range. */
export function LoopChip({ session }: { session: Session }) {
  const { loop, loopOn, score } = session
  if (!loop || !score) {
    return (
      <button className="chip" onClick={() => session.toggleLoop()} title="Loop 4 bars from here (\). Or drag across the bar strip.">
        <LoopIcon /> Loop
      </button>
    )
  }
  const from = barShort(score.measures[loop.from])
  const to = barShort(score.measures[loop.to])
  return (
    <span className={`chip loop-chip ${loopOn ? 'on' : ''}`}>
      <button onClick={() => session.toggleLoop()} title={loopOn ? 'Stop looping (\\)' : 'Loop these bars (\\)'} aria-pressed={loopOn}>
        <LoopIcon /> {from === to ? `Bar ${from}` : `Bars ${from}–${to}`}
      </button>
      <button className="x" onClick={() => session.clearLoop()} title="Clear the loop" aria-label="Clear the loop">
        <CloseIcon />
      </button>
    </span>
  )
}

export function SettingsPanel({ session, onCalibrate }: { session: Session; onCalibrate: () => void }) {
  const { prefs, input } = session
  const set = (patch: Partial<Prefs>) => session.setPrefs(patch)
  const midiText = {
    unsupported: 'This browser has no Web MIDI. Use Chrome or Edge.',
    asking: 'Asking for MIDI access…',
    denied: 'MIDI access is blocked for this site.',
    'no-device': 'No MIDI keyboard found. Plug one in by USB.',
    ready: input.devices.join(', '),
  }[input.status]
  return (
    <div className="settings">
      <section>
        <h4>Display</h4>
        <Segmented<Prefs['view']>
          label="View"
          className="wide"
          value={prefs.view}
          onChange={(view) => set({ view })}
          options={[
            ['staff', 'Staff', 'Notation only'],
            ['keys', 'Staff + keys', 'Notation over a keyboard that shows what you play'],
            ['both', 'Staff + roll', 'Notation over falling notes'],
            ['roll', 'Roll', 'Falling notes only'],
          ]}
        />
        {prefs.view !== 'roll' && (
          <div className="row">
            <span className="label">Layout</span>
            <Segmented<Prefs['layout']>
              label="Layout"
              value={prefs.layout}
              onChange={(layout) => set({ layout })}
              options={[['sheet', 'Page', 'Systems wrap like printed music'], ['strip', 'Strip', 'One long line that scrolls past']]}
            />
          </div>
        )}
        {prefs.view !== 'roll' && (
          <div className="row">
            <span className="label">Notation size</span>
            <input type="range" min={25} max={90} step={5} value={prefs.zoom} aria-label="Notation size" onChange={(e) => set({ zoom: Number(e.target.value) })} />
          </div>
        )}
        <Switch checked={prefs.hints} onChange={(hints) => set({ hints })} hint="Wait mode: after 3 s or a wrong note, name the note and light its key. Hinted notes count half.">
          Help when I'm stuck
        </Switch>
        {prefs.view !== 'staff' && (
          <Switch checked={prefs.targets} onChange={(targets) => set({ targets })} hint="Off trains reading: the keys only show what you press.">
            Light up the next keys
          </Switch>
        )}
      </section>
      <section>
        <h4>Sound</h4>
        <Switch checked={prefs.accompany} onChange={(accompany) => set({ accompany })} hint="The parts and hand you are not playing.">
          Play the other parts
        </Switch>
        <Switch checked={prefs.countIn} onChange={(countIn) => set({ countIn })} hint="One bar of clicks before Play and Listen.">
          Count in
        </Switch>
        <Switch checked={prefs.metronome} onChange={(metronome) => set({ metronome })}>
          Metronome
        </Switch>
        <Switch checked={prefs.echo} onChange={(echo) => set({ echo })} hint="Leave off if your piano makes its own sound.">
          Sound my keyboard through the app
        </Switch>
      </section>
      <section>
        <h4>Keyboard</h4>
        <p className={`midi-line ${input.status}`}>
          <i /> {midiText}
          {(input.status === 'no-device' || input.status === 'denied') && (
            <button className="link" onClick={() => void input.enableMidi()}>Retry</button>
          )}
        </p>
        <div className="row">
          <span className="label">Timing correction: <b className="value">{prefs.latency} ms</b></span>
          <button className="small-button" onClick={onCalibrate}>Check timing…</button>
        </div>
        <p className="muted small">
          No keyboard? Computer keys A–; play C to E (W E T Y U O P are the black keys); Z and X shift the octave (now {input.octave}).
        </p>
      </section>
    </div>
  )
}
