import { useEffect, useRef } from 'react'
import { GRAND_SIZE } from '../audio/synth'
import { barShort } from '../score/types'
import type { Prefs, Session } from '../session'
import { CloseIcon, LoopIcon, MetronomeIcon } from './icons'
import { BackupSection } from './Backup'
import { StaffThemePicker, ViewPicker, ZoomControl } from './Layout'
import { lowerPaneOf, PANE_NAMES } from './layoutPrefs'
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
    <button className={`chip ${on ? 'on' : ''}`} onClick={() => session.setPrefs({ metronome: !on })} title="Metronome (M)" aria-pressed={on}>
      <MetronomeIcon />
      <BeatLight session={session} />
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
            <small>4 bars from the cursor</small>
          </button>
          {spots.length > 0 && <h4>Weak spots</h4>}
          {spots.map((s) => (
            <button key={s.from} onClick={() => session.setLoop(s.from, s.to)}>
              <span>{name(s.from, s.to)}</span>
              <small className={s.score < 70 ? 'bad' : 'close'}>{s.score}%</small>
            </button>
          ))}
          <Switch checked={session.prefs.coach} onChange={(coach) => session.setPrefs({ coach })} hint="+5% after each clean pass, up to full tempo.">
            Speed up as I get it
          </Switch>
          <p className="muted small">Or drag across the bar strip. [ and ] set the ends at the cursor; \ toggles.</p>
        </div>
      </Popover>
    )
  }
  return (
    <span className={`chip loop-chip ${loopOn ? 'on' : ''}`}>
      <button onClick={() => session.toggleLoop()} title={loopOn ? 'Stop looping (\\)' : 'Loop these bars (\\)'} aria-pressed={loopOn}>
        <LoopIcon /> {name(loop.from, loop.to)}
        {loopOn && session.prefs.coach && session.prefs.mode !== 'listen' && <i className="coach-dot" title="Speeds up after clean passes" />}
      </button>
      <button className="x" onClick={() => session.clearLoop()} title="Clear the loop" aria-label="Clear the loop">
        <CloseIcon />
      </button>
    </span>
  )
}

export function SettingsPanel({ session, onCalibrate }: { session: Session; onCalibrate: () => void }) {
  const soundFont = useRef<HTMLInputElement>(null)
  const { prefs, input } = session
  const set = (patch: Partial<Prefs>) => session.setPrefs(patch)
  const rollView = prefs.view === 'both' || prefs.view === 'roll'
  const roll3d = rollView && prefs.drawing === '3d'
  const hands3d = prefs.view === 'hands' || (roll3d && prefs.rollHands)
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
        <ViewPicker session={session} />
        {lowerPaneOf(prefs.view) && (
          <div className="row">
            <span className="label" title="Float the lower pane over the staff in its own small window">{PANE_NAMES[lowerPaneOf(prefs.view)!]}</span>
            <Segmented<'docked' | 'floating'>
              label="Lower pane"
              value={prefs.pip ? 'floating' : 'docked'}
              onChange={(v) => set({ pip: v === 'floating' })}
              options={[['docked', 'Docked', 'Under the staff; drag the bar between them to resize'], ['floating', 'Floating', 'Picture in picture: a small window you can move and resize']]}
            />
          </div>
        )}
        {(rollView || prefs.view === 'keys') && (
          <div className="row">
            <span className="label">Keyboard</span>
            <Segmented<'3d' | '2d'>
              label="Keyboard"
              value={prefs.drawing}
              onChange={(drawing) => set({ drawing })}
              options={[['3d', '3D', 'A lit 3D keyboard you can turn; in the roll the notes slide down onto it and the hands can play them'], ['2d', '2D', 'A flat keyboard and falling notes: lighter on slower computers']]}
            />
          </div>
        )}
        {roll3d && (
          <Switch checked={prefs.rollHands} onChange={(rollHands) => set({ rollHands })} hint="The 3D hands play the falling notes with the suggested fingering.">
            Show hands
          </Switch>
        )}
        {rollView && (
          <Switch checked={prefs.noteNames} onChange={(noteNames) => set({ noteNames })} hint="Each falling note shows its name as written, such as F♯ or B♭.">
            Note names
          </Switch>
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
          <Switch checked={prefs.seeThrough} onChange={(seeThrough) => set({ seeThrough })} hint="Hands at half opacity, so the keys under them show.">
            See-through hands
          </Switch>
        )}
        {hands3d && (
          <div className="row">
            <span className="label" title="The drawn hands and how far the suggested fingering stretches them">Hand size</span>
            <Segmented<Prefs['handSize']>
              label="Hand size"
              value={prefs.handSize}
              onChange={(handSize) => set({ handSize })}
              options={[['small', 'Small', 'About 17 cm from wrist to fingertip'], ['medium', 'Medium', 'About 18.5 cm'], ['large', 'Large', 'About 20 cm']]}
            />
          </div>
        )}
        {prefs.view !== 'roll' && (
          <div className="row">
            <span className="label">Layout</span>
            <Segmented<Prefs['layout']>
              label="Layout"
              value={prefs.layout}
              onChange={(layout) => set({ layout })}
              options={[['sheet', 'Page', 'Systems wrap like printed music'], ['book', 'Book', 'Two pages side by side that turn as you play'], ['strip', 'Strip', 'One long line that scrolls past']]}
            />
          </div>
        )}
        {prefs.view !== 'roll' && (
          <div className="row">
            <span className="label" title="Also − and = on the keyboard, or Ctrl + scroll over the staff">Notation size</span>
            <ZoomControl session={session} />
          </div>
        )}
        {prefs.view !== 'roll' && (
          <div className="row">
            <span className="label">Notation colours</span>
            <StaffThemePicker session={session} />
          </div>
        )}
        {prefs.view === 'keys' && (
          <Switch checked={prefs.targets} onChange={(targets) => set({ targets })} hint="Off trains reading: the keys only show what you press.">
            Light up the next keys
          </Switch>
        )}
      </section>
      <section>
        <h4>Practice</h4>
        <div className="row">
          <span className="label" title="Covers the music as you play it, so your eyes stay ahead of your hands (R)">Read ahead</span>
          <Segmented<Prefs['readAhead']>
            label="Read ahead"
            value={prefs.readAhead}
            onChange={(readAhead) => set({ readAhead })}
            options={[['off', 'Off'], ['1', '1 beat'], ['2', '2 beats'], ['bar', 'Bar']]}
          />
        </div>
        <Switch checked={prefs.track} onChange={(track) => set({ track })} hint="Records runs, best scores and practice time, and shows the running score. Finish shows how a run went. Learning-path lessons always track.">
          Track my practice
        </Switch>
        <Switch checked={prefs.hints} onChange={(hints) => set({ hints })} hint="Wait mode: after 3 s or a wrong note, name the note and light its key. Hinted notes count half.">
          Help when I'm stuck
        </Switch>
        <Switch checked={prefs.coach} onChange={(coach) => set({ coach })} hint="Loops: +5% after each clean pass up to full tempo, −5% after two rough ones.">
          Speed up as I get it
        </Switch>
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
        <div className="instrument-picker">
          <strong>{session.instrument?.preset ?? 'Built-in piano'}</strong>
          <p className="muted small">{session.instrument?.file ?? 'GeneralUser GS. Choose the concert grand, or import a local .sf2 or .sf3 instrument.'}</p>
          <input ref={soundFont} type="file" accept=".sf2,.sf3" aria-label="SoundFont file" hidden onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void session.useLocalInstrument(file)
          }} />
          <div className="instrument-actions">
            <button type="button" className="chip" disabled={session.instrumentLoading || session.instrument?.kind === 'grand'}
              aria-pressed={session.instrument?.kind === 'grand' || (prefs.grand && !session.audioReady)}
              title="Salamander Grand Piano, a sampled Yamaha C5. Other parts and the clicks keep the built-in sounds. Remembered for next time."
              onClick={() => void session.useLocalInstrument('grand')}>
              {session.grandProgress !== null
                ? `Loading concert grand… ${Math.floor(session.grandProgress * 100)}%`
                : prefs.grand && !session.audioReady ? 'Concert grand · loads with the sound'
                : session.synth?.hasGrand ? 'Concert grand' : `Concert grand · ${GRAND_SIZE}`}
            </button>
            <button type="button" className="chip" disabled={session.instrumentLoading} onClick={() => soundFont.current?.click()}>
              {session.instrumentLoading && session.grandProgress === null ? 'Loading instrument…' : 'Import SoundFont'}
            </button>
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
          <button className="small-button" onClick={onCalibrate}>Check timing…</button>
        </div>
        <p className="muted small">
          No keyboard? Computer keys A–; play C to E (W E T Y U O P are the black keys); Z and X shift the octave (now {input.octave}).
        </p>
      </section>
      <BackupSection session={session} />
    </div>
  )
}
