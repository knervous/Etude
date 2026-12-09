import { useEffect, useReducer, useRef, useState } from 'react'
import type { Mode } from './practice/engine'
import { Session, type Hands, type PieceEntry, type Prefs, type Summary } from './session'
import { barShort } from './score/types'
import { BarStrip } from './ui/BarStrip'
import { Library } from './ui/Library'
import { RollView } from './ui/RollView'
import { StaffView } from './ui/StaffView'
import { SummaryPanel } from './ui/Summary'

let shared: Session | null = null
const getSession = () => {
  if (!shared) {
    shared = new Session()
    // Handy in the console and in browser tests during development.
    if (import.meta.env.DEV) (window as unknown as { etude: Session }).etude = shared
  }
  return shared
}

function Segmented<T extends string>(props: { value: T; options: Array<[T, string, string?]>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.label}>
      {props.options.map(([v, text, title]) => (
        <button key={v} role="radio" aria-checked={props.value === v} className={props.value === v ? 'on' : ''} title={title} onClick={() => props.onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  )
}

/** A dot that flashes on each beat (brighter on the downbeat), redrawn every frame without React. */
function BeatLight({ session }: { session: Session }) {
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

function CountIn({ session }: { session: Session }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => session.on('frame', () => {
    const el = ref.current
    if (!el) return
    const beat = session.countIn ? session.beatNow() : null
    el.style.display = beat ? 'grid' : 'none'
    if (beat) el.textContent = String(beat.number)
  }), [session])
  return <div className="count-in" ref={ref} aria-live="polite" />
}

const MODE_HINT: Record<Mode, string> = {
  wait: 'Play the first note to start. The music waits for you at each note.',
  play: 'Press Space and play along in time. Notes you miss turn red.',
  listen: 'Press Space to listen. Follow the cursor and read ahead.',
}

export default function App() {
  const session = getSession()
  const [, refresh] = useReducer((x: number) => x + 1, 0)
  const [pieces, setPieces] = useState<PieceEntry[]>([])
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [indexError, setIndexError] = useState<string | null>(null)
  const [shownSummary, setShownSummary] = useState<Summary | null>(null)
  // Open the results panel when a full run-through finishes (loop passes get a toast instead).
  useEffect(() => session.on('summary', (s) => {
    if (!s.loop) setShownSummary(s)
  }), [session])

  useEffect(() => session.on('change', refresh), [session])
  useEffect(() => {
    const t = setInterval(() => session.engine?.running && refresh(), 150)
    return () => clearInterval(t)
  }, [session])

  useEffect(() => {
    fetch('/library/index.json')
      .then((r) => {
        if (!r.ok) throw new Error('No library yet: run `npm run library:fetch`, then reload.')
        return r.json()
      })
      .then((data: { pieces: PieceEntry[] }) => {
        setPieces(data.pieces)
        const last = localStorage.getItem('etude.lastPiece')
        const start = data.pieces.find((p) => p.id === last) ?? data.pieces.find((p) => p.id === 'opentiles/ode-to-joy') ?? data.pieces[0]
        if (start && !session.piece) void session.load(start)
      })
      .catch((e: Error) => setIndexError(e.message))
  }, [session])

  const { prefs, score, engine, piece } = session
  const set = (patch: Partial<Prefs>) => session.setPrefs(patch)

  useEffect(() => {
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && (e.target as HTMLInputElement).type !== 'range'
    const down = (e: KeyboardEvent) => {
      if (libraryOpen || shownSummary || typing(e)) return
      if (session.input.handleKey(e, true)) {
        e.preventDefault()
        return
      }
      const p = session.prefs
      const handled = (() => {
        switch (e.key) {
          case ' ': session.toggle(); return true
          case 'Enter': case 'Home': session.restart(); return true
          case 'ArrowLeft': session.seekMeasure(-1); return true
          case 'ArrowRight': session.seekMeasure(1); return true
          case 'ArrowUp': session.setPrefs({ tempo: Math.min(1.5, Math.round((p.tempo + 0.05) * 100) / 100) }); return true
          case 'ArrowDown': session.setPrefs({ tempo: Math.max(0.2, Math.round((p.tempo - 0.05) * 100) / 100) }); return true
          case '1': session.setPrefs({ hands: 'both' }); return true
          case '2': session.setPrefs({ hands: 'right' }); return true
          case '3': session.setPrefs({ hands: 'left' }); return true
          case '[': case ']': {
            if (!session.engine || !session.score) return true
            const m = session.engine.measureAt(session.engine.position)
            const loop = session.loop ?? { from: m, to: m }
            session.setLoop(e.key === '[' ? m : loop.from, e.key === ']' ? m : loop.to)
            return true
          }
          case '\\': session.toggleLoop(); return true
          case '/': setLibraryOpen(true); return true
          case 'm': case 'M': session.setPrefs({ metronome: !session.prefs.metronome }); return true
        }
        return false
      })()
      if (handled) e.preventDefault()
    }
    const up = (e: KeyboardEvent) => {
      if (!typing(e)) session.input.handleKey(e, false)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [session, libraryOpen, shownSummary])

  const part = score?.parts[session.partIndex]
  const twoHands = part?.staves.length === 2
  const measure = engine ? engine.measureAt(engine.position) : 0
  const stats = engine?.stats
  const accuracy = engine?.accuracy() ?? null
  const midi = session.input
  const midiText = {
    unsupported: 'No Web MIDI in this browser (use Chrome or Edge)',
    asking: 'Asking for MIDI access…',
    denied: 'MIDI access blocked',
    'no-device': 'No MIDI keyboard found',
    ready: midi.devices.join(', '),
  }[midi.status]
  const label = (i: number) => barShort(score?.measures[i], String(i + 1))

  return (
    <div className="app">
      <header className="toolbar">
        <button className="library-button" onClick={() => setLibraryOpen(true)} title="Library (/)">
          <span className="lib-icon">♪</span>
          <span className="piece">
            <strong>{piece?.title ?? (session.loading ? 'Loading…' : 'Choose a piece')}</strong>
            {piece && <small>{piece.composer}{piece.collection ? ` · ${piece.collection}` : ''}</small>}
          </span>
        </button>

        <div className="group">
          <button className="icon" onClick={() => session.restart()} title="Back to start (Enter)" aria-label="Back to start">⏮</button>
          <button className="play" onClick={() => session.toggle()} title="Play / pause (Space)" aria-label={engine?.running ? 'Pause' : 'Play'}>
            {engine?.running ? '❚❚' : '▶'}
          </button>
        </div>

        <Segmented<Mode>
          label="Mode"
          value={prefs.mode}
          onChange={(mode) => set({ mode })}
          options={[
            ['wait', 'Wait', 'The music waits until you play the right notes'],
            ['play', 'Play', 'Play along in time; grades early, late and missed notes'],
            ['listen', 'Listen', 'Plays everything while you read'],
          ]}
        />

        {score && score.parts.length > 1 && (
          <label className="field" title="The part you play; the others accompany you">
            <select aria-label="Part I play" value={session.partIndex} onChange={(e) => session.setPart(Number(e.target.value))}>
              {score.parts.map((p) => (
                <option key={p.index} value={p.index}>I play: {p.name}</option>
              ))}
            </select>
          </label>
        )}
        {twoHands && (
          <Segmented<Hands>
            label="Hands"
            value={prefs.hands}
            onChange={(hands) => set({ hands })}
            options={[['both', 'Both', '1'], ['right', 'Right', '2'], ['left', 'Left', '3']]}
          />
        )}
        <label className="check" title="Sound the parts and hands you are not playing">
          <input type="checkbox" checked={prefs.accompany} onChange={(e) => set({ accompany: e.target.checked })} /> Others
        </label>

        <label className="field tempo" title="Tempo (↑ ↓)">
          <span aria-hidden>♩</span>
          <input type="range" min={20} max={150} step={5} value={Math.round(prefs.tempo * 100)} onChange={(e) => set({ tempo: Number(e.target.value) / 100 })} />
          <output>{Math.round(prefs.tempo * 100)}%</output>
        </label>

        <button className={`toggle ${prefs.metronome ? 'on' : ''}`} onClick={() => set({ metronome: !prefs.metronome })} title="Metronome (M)" aria-pressed={prefs.metronome}>
          <BeatLight session={session} /> Click
        </button>

        <div className="group loop" title="Loop bars ([ and ] set the ends at the cursor, \ toggles)">
          <button className={session.loopOn ? 'on' : ''} onClick={() => session.toggleLoop()}>⟲ Loop</button>
          {session.loop && (
            <>
              <input type="number" min={1} max={score?.measures.length} value={session.loop.from + 1} aria-label="Loop from bar"
                onChange={(e) => session.setLoop(Number(e.target.value) - 1, session.loop!.to, session.loopOn)} />
              <span>–</span>
              <input type="number" min={1} max={score?.measures.length} value={session.loop.to + 1} aria-label="Loop to bar"
                onChange={(e) => session.setLoop(session.loop!.from, Number(e.target.value) - 1, session.loopOn)} />
            </>
          )}
        </div>

        <div className="spacer" />

        <Segmented<Prefs['view']>
          label="View"
          value={prefs.view}
          onChange={(view) => set({ view })}
          options={[['staff', 'Staff'], ['both', 'Both'], ['roll', 'Roll']]}
        />
        {prefs.view !== 'roll' && (
          <>
            <Segmented<Prefs['layout']>
              label="Layout"
              value={prefs.layout}
              onChange={(layout) => set({ layout })}
              options={[['sheet', 'Page', 'Systems wrap like printed music'], ['strip', 'Strip', 'One long line that scrolls past']]}
            />
          </>
        )}
      </header>

      <BarStrip session={session} />
      <main className={`stage view-${prefs.view}`}>
        {prefs.view !== 'roll' && <StaffView session={session} />}
        {prefs.view !== 'staff' && <RollView session={session} />}
        <CountIn session={session} />
        {!session.audioReady && (
          <button className="audio-prompt" onClick={() => void session.enableAudio()}>
            🔈 Click to turn on sound
          </button>
        )}
        {(indexError || session.error) && <div className="banner error">{indexError ?? session.error}</div>}
        {engine && !engine.running && !session.finishedStats && !session.loading && (
          <div className="banner hint">{MODE_HINT[prefs.mode]}</div>
        )}
        {session.summary?.loop && session.lastPass && engine?.running && (
          <div className="banner done" key={session.passes.length}>
            Pass {session.passes.length}: {session.passes[session.passes.length - 1] ?? '–'}%
            {session.passes.length > 1 && ` (${session.passes.slice(-4).join(' → ')})`}
          </div>
        )}
      </main>

      <footer className="statusbar">
        <span className="bar">Bar {label(measure)} / {score?.measures.length ?? 0}</span>
        {engine?.waiting && <span className="waiting">waiting for you</span>}
        {stats && prefs.mode !== 'listen' && (
          <span className="stats">
            <b className="good">✓ {stats.good}</b>
            <b className="close">~ {stats.early + stats.late + stats.retry}</b>
            <b className="missed">✗ {stats.missed}</b>
            <b className="wrong">wrong {stats.wrong}</b>
            {accuracy !== null && <b>{accuracy}%</b>}
          </span>
        )}
        {session.passes.length > 0 && <span className="passes">passes: {session.passes.join(' · ')}%</span>}
        <span className="spacer" />
        {prefs.view !== 'roll' && (
          <span className="zoom" title="Notation size">
            <button onClick={() => set({ zoom: Math.max(25, prefs.zoom - 5) })} aria-label="Smaller notation">A−</button>
            <button onClick={() => set({ zoom: Math.min(90, prefs.zoom + 5) })} aria-label="Larger notation">A+</button>
          </span>
        )}
        <span className={`midi ${midi.status}`} title="Computer keys A–; play C to E (W, E, T, Y, U, O, P are black keys); Z/X change octave">
          <i /> {midiText} · keys: octave {midi.octave}
        </span>
        <label className="check" title="Also sound your MIDI keyboard through the app (off if your piano makes its own sound)">
          <input type="checkbox" checked={prefs.echo} onChange={(e) => set({ echo: e.target.checked })} /> Hear my keyboard
        </label>
        {piece && (
          <a className="credit" href={piece.sourceUrl} target="_blank" rel="noreferrer" title={piece.credit ?? ''}>
            {piece.source} · {piece.licence}
          </a>
        )}
      </footer>

      {shownSummary && <SummaryPanel session={session} data={shownSummary} onClose={() => setShownSummary(null)} />}
      {libraryOpen && (
        <Library
          pieces={pieces}
          currentId={piece?.id}
          onClose={() => setLibraryOpen(false)}
          onPick={(p) => {
            setLibraryOpen(false)
            void session.load(p)
          }}
        />
      )}
    </div>
  )
}
