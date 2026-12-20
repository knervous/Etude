import { useEffect, useRef } from 'react'
import { GRAND_SIZE } from '../audio/synth'
import { barShort } from '../score/types'
import type { Prefs, Session } from '../session'
import { CloseIcon, KeysIcon, LoopIcon, MetronomeIcon, SpeedUpIcon } from './icons'
import { BackupSection } from './Backup'
import { StaffThemePicker, ViewPicker } from './Layout'
import { SKIN_TONES } from './skin'
import { Popover } from './Popover'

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
    <button className={`chip square ${on ? 'on' : ''}`} onClick={() => session.setPrefs({ metronome: !on })} title="Metronome (M)" aria-pressed={on}>
      <MetronomeIcon />
      <BeatLight session={session} />
    </button>
  )
}

/** The keyboard under the staff, on or off (in the toolbar, where it takes nothing from the page). */
export function KeyboardToggle({ session }: { session: Session }) {
  const on = session.prefs.keyboard
  return (
    <button className={`chip square ${on ? 'on' : ''}`} onClick={() => session.setPrefs({ keyboard: !on })} aria-pressed={on} aria-label="Keyboard"
      title="Show the keyboard below the score">
      <KeysIcon />
    </button>
  )
}

/** Remembered weak bars, each widened by a bar either side, overlapping ranges merged. */
function weakSpots(session: Session): Array<{ from: number; to: number; score: number }> {
  const { piece, score } = session
  if (!piece || !score) return []
  const bars = session.progress.get(piece.id)?.bars ?? {}
  const last = score.measures.length - 1
  const spots: Array<{ from: number; to: number; score: number }> = []
  for (const m of session.progress.weakestBars(piece.id, 6)) {
    if (m > last) continue
    const from = Math.max(0, m - 1)
    const to = Math.min(last, m + 1)
    const prev = spots[spots.length - 1]
    const s = Math.round(bars[m]?.score ?? 0)
    if (prev && from <= prev.to + 1) {
      prev.to = Math.max(prev.to, to)
      prev.score = Math.min(prev.score, s)
    } else spots.push({ from, to, score: s })
  }
  return spots.sort((a, b) => a.score - b.score).slice(0, 4)
}

/** Loop on/off with its range; × clears it. Without a loop it offers ranges to loop. */
export function LoopChip({ session }: { session: Session }) {
  const { loop, loopOn, score, engine } = session
  if (!score) return null
  const name = (from: number, to: number) => {
    const a = barShort(score.measures[from])
    const b = barShort(score.measures[to])
    return a === b ? `Bar ${a}` : `Bars ${a}–${b}`
  }
  if (!loop) {
    const here = engine ? engine.measureAt(engine.position) : 0
    const end = Math.min(here + 3, score.measures.length - 1)
    const spots = weakSpots(session)
    return (
      <Popover label="Loop" buttonClass="chip" button={<><LoopIcon /> Loop</>} className="loop-popover">
        <div className="menu">
          <button onClick={() => session.setLoop(here, end)}>
            <span>{name(here, end)}</span>
            <small>From the current bar</small>
          </button>
          {spots.length > 0 && <h4>Lowest-scoring passages</h4>}
          {spots.map((s) => (
            <button key={s.from} onClick={() => session.setLoop(s.from, s.to)}>
              <span>{name(s.from, s.to)}</span>
              <small className={s.score < 70 ? 'bad' : 'close'}>{s.score}%</small>
            </button>
          ))}
          <Switch checked={session.prefs.coach} onChange={(coach) => session.setPrefs({ coach })} hint="Adds 5 percentage points, up to 100%.">
            Raise tempo after a clean pass
          </Switch>
          <p className="muted small">Drag across the bar strip to set a loop. Use [ and ] for the endpoints and \ to toggle the loop.</p>
        </div>
      </Popover>
    )
  }
  return (
    <span className={`chip loop-chip ${loopOn ? 'on' : ''}`}>
      <button onClick={() => session.toggleLoop()} title={loopOn ? 'Stop looping (\\)' : 'Loop these bars (\\)'} aria-pressed={loopOn}>
        <LoopIcon /> {name(loop.from, loop.to)}
      </button>
      {session.prefs.mode !== 'listen' && (
        <button className="coach" onClick={() => session.setPrefs({ coach: !session.prefs.coach })} aria-pressed={session.prefs.coach} aria-label="Raise tempo after a clean pass"
          title={session.prefs.coach ? 'Turn off automatic tempo increases' : 'Raise the tempo by 5 percentage points after each clean pass, up to 100%'}>
          <SpeedUpIcon />
        </button>
      )}
      <button className="x" onClick={() => session.clearLoop()} title="Clear the loop" aria-label="Clear the loop">
        <CloseIcon />
      </button>
    </span>
  )
}

/** How far a piece is transposed, in words. */
function transposeLabel(n: number): string {
  if (!n) return 'As written'
  return `${n > 0 ? 'Up' : 'Down'} ${Math.abs(n)} semitone${Math.abs(n) === 1 ? '' : 's'}`
}

export function SettingsPanel({ session, onCalibrate }: { session: Session; onCalibrate: (dialog: 'tap' | 'trace') => void }) {
  const soundFont = useRef<HTMLInputElement>(null)
  const { prefs, input } = session
  const set = (patch: Partial<Prefs>) => session.setPrefs(patch)
  // The keyboard shows (the roll, or under the staff); the hands on it, drawn in 3D.
  const keyboard = prefs.view === 'roll' || prefs.keyboard
  const hands3d = keyboard && prefs.drawing === '3d' && prefs.showHands
  const midiText = {
    unsupported: 'Use Chrome or Edge to connect a MIDI keyboard.',
    asking: 'Waiting for MIDI permission…',
    denied: 'Allow MIDI access in your browser and retry.',
    'no-device': 'Connect a MIDI keyboard and retry.',
    ready: input.devices.join(', '),
  }[input.status]
  return (
    <div className="settings">
      <section>
        <h4>Display</h4>
        <ViewPicker session={session} />
        {keyboard && (
          <div className="row">
            <span className="label">Keyboard</span>
            <Segmented<'3d' | '2d'>
              label="Keyboard"
              value={prefs.drawing}
              onChange={(drawing) => set({ drawing })}
              options={[['3d', '3D', 'Rotate or zoom the keyboard and show the hands'], ['2d', '2D', 'Use a flat keyboard with falling notes']]}
            />
          </div>
        )}
        {hands3d && (
          <div className="row">
            <span className="label">Skin tone</span>
            <div className="theme-picker" role="radiogroup" aria-label="Skin tone">
              {SKIN_TONES.map(([tone, label, color]) => (
                <button key={tone} type="button" role="radio" aria-checked={prefs.skinTone === tone} aria-label={label} title={label}
                  className={prefs.skinTone === tone ? 'on' : ''} onClick={() => set({ skinTone: tone })}>
                  <span className="theme-swatch skin" style={{ background: color }} aria-hidden />
                </button>
              ))}
            </div>
          </div>
        )}
        {hands3d && (
          <div className="row">
            <span className="label" title="Set the reach used for the hands and suggested fingering">Hand size</span>
            <Segmented<Prefs['handSize']>
              label="Hand size"
              value={prefs.handSize}
              onChange={(handSize) => set({ handSize })}
              options={[['small', 'Small', '17.5 cm hand length, octave reach'], ['medium', 'Medium', '18.5 cm hand length, ninth reach'], ['large', 'Large', '20 cm hand length, tenth reach']]}
            />
          </div>
        )}
        {prefs.view === 'staff' && (
          <div className="row">
            <span className="label">Notation colors</span>
            <StaffThemePicker session={session} />
          </div>
        )}
      </section>
      <section>
        <h4>Practice</h4>
        {session.score && (
          <div className="row">
            <span className="label" title="Transpose the notation, playback, and hand positions">Key</span>
            <div className="stepper" role="group" aria-label="Transpose">
              <button type="button" className="chip" aria-label="Down a semitone" disabled={session.transpose <= -12 || session.loading} onClick={() => session.setTranspose(session.transpose - 1)}>−</button>
              <span className="stepper-value" aria-live="polite">{transposeLabel(session.transpose)}</span>
              <button type="button" className="chip" aria-label="Up a semitone" disabled={session.transpose >= 12 || session.loading} onClick={() => session.setTranspose(session.transpose + 1)}>+</button>
              {session.transpose !== 0 && <button type="button" className="chip" disabled={session.loading} onClick={() => session.setTranspose(0)}>Original</button>}
            </div>
          </div>
        )}
        <div className="row">
          <span className="label" title="Hide notes near the cursor to practice reading ahead (R)">Read ahead</span>
          <Segmented<Prefs['readAhead']>
            label="Read ahead"
            value={prefs.readAhead}
            onChange={(readAhead) => set({ readAhead })}
            options={[['off', 'Off'], ['1', '1 beat'], ['2', '2 beats'], ['bar', 'Bar']]}
          />
        </div>
        <Switch checked={prefs.track} onChange={(track) => set({ track })} hint="Save runs, best scores, and practice time in this browser. Learning paths always track progress.">
          Track practice
        </Switch>
        <Switch checked={prefs.hints} onChange={(hints) => set({ hints })} hint="In Wait mode, show the note and key after three seconds or a wrong note. Notes played with a hint earn half credit.">
          Show hints
        </Switch>
        <Switch checked={prefs.missLabel} onChange={(missLabel) => set({ missLabel })} hint="On the staff, a short message names the note you played and the one that was expected.">
          Explain wrong notes
        </Switch>
      </section>
      <section>
        <h4>Sound</h4>
        <Switch checked={prefs.accompany} onChange={(accompany) => set({ accompany })}>
          Play accompaniment
        </Switch>
        <Switch checked={prefs.countIn} onChange={(countIn) => set({ countIn })} hint="One bar of clicks before Play and Listen.">
          Count in
        </Switch>
        <div className="instrument-picker">
          <strong>{session.instrument?.preset ?? 'Built-in piano'}</strong>
          <p className="muted small">{session.instrument?.file ?? 'GeneralUser GS'}</p>
          <input ref={soundFont} type="file" accept=".sf2,.sf3" aria-label="SoundFont file" hidden onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void session.useLocalInstrument(file)
          }} />
          <div className="instrument-actions">
            <button type="button" className="chip" disabled={session.instrumentLoading || session.instrument?.kind === 'grand'}
              aria-pressed={session.instrument?.kind === 'grand' || (prefs.grand && !session.audioReady)}
              title="Use the sampled Yamaha C5 for your part and save it as your default"
              onClick={() => void session.useLocalInstrument('grand')}>
              {session.grandProgress !== null
                ? `Loading concert grand… ${Math.floor(session.grandProgress * 100)}%`
                : prefs.grand && !session.audioReady ? 'Concert grand selected'
                : session.synth?.hasGrand ? 'Concert grand' : `Concert grand · ${GRAND_SIZE}`}
            </button>
            <button type="button" className="chip" disabled={session.instrumentLoading} onClick={() => soundFont.current?.click()}>
              {session.instrumentLoading && session.grandProgress === null ? 'Loading instrument…' : 'Import SoundFont'}
            </button>
            {import.meta.env.DEV && (
              <button type="button" className="chip" disabled={session.instrumentLoading || session.instrument?.kind === 'coopiano'}
                aria-pressed={session.instrument?.kind === 'coopiano'}
                title="Peter Cooper's physically modeled piano, as a WebCLAP plugin (local development only)"
                onClick={() => void session.useLocalInstrument('coopiano')}>
                coopiano
              </button>
            )}
            {import.meta.env.DEV && session.instrument?.kind === 'coopiano' && (
              <button type="button" className="chip" title="Open coopiano's own panel in a window that stays on top"
                onClick={() => void session.openPianoPanel()}>
                coopiano panel
              </button>
            )}
            {session.instrument && (
              <button type="button" className="chip" disabled={session.instrumentLoading} onClick={() => void session.useLocalInstrument()}>
                Use built-in piano
              </button>
            )}
          </div>
          {session.instrumentError && <p className="small instrument-error" role="alert">{session.instrumentError}</p>}
        </div>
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
          <button className="small-button" onClick={() => onCalibrate('tap')}>Check timing…</button>
          <button className="small-button" onClick={() => onCalibrate('trace')} title="Measure the delay from a key press to sound">Trace delay…</button>
        </div>
        <p className="muted small">
          Play with A–; on your computer keyboard. W, E, T, Y, U, O, and P are the black keys. Use Z and X to change the octave (currently {input.octave}).
        </p>
      </section>
      <BackupSection session={session} />
    </div>
  )
}
