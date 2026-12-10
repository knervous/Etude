import { useEffect, useReducer, useRef, useState } from 'react'
import { featuredId, fetchMedia } from './media'
import type { Mode } from './practice/engine'
import { Session, type Hands, type PieceEntry, type Prefs, type Summary } from './session'
import { barShort } from './score/types'
import { BarStrip } from './ui/BarStrip'
import { Calibration } from './ui/Calibration'
import { LoopChip, MetronomeToggle, Segmented, SettingsPanel, TempoControl } from './ui/Controls'
import { HomeIcon, LibraryIcon, PauseIcon, PlayIcon, RestartIcon, SettingsIcon } from './ui/icons'
import { Popover } from './ui/Popover'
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

export default function Studio({ browse, mode, onHome }: { browse: boolean; mode?: Mode; onHome: () => void }) {
  const session = getSession()
  useEffect(() => {
    if (mode) session.setPrefs({ mode })
    session.setStudioActive(true)
    void session.enableAudio()
    return () => session.setStudioActive(false)
  }, [session, mode])
  const [, refresh] = useReducer((x: number) => x + 1, 0)
  const [pieces, setPieces] = useState<PieceEntry[]>([])
  const [libraryOpen, setLibraryOpen] = useState(browse)
  const [indexError, setIndexError] = useState<string | null>(null)
  const [attempt, retryIndex] = useReducer((n: number) => n + 1, 0)
  const [shownSummary, setShownSummary] = useState<Summary | null>(null)
  const [calibrating, setCalibrating] = useState(false)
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
    const abort = new AbortController()
    fetchMedia('library/index.json', abort.signal)
      .then((r) => r.json())
      .then((data: { pieces: PieceEntry[] }) => {
        if (abort.signal.aborted) return
        setPieces(data.pieces)
        const start = data.pieces.find((p) => p.id === featuredId)
        if (!start) throw new Error('Grunewald is unavailable in the library.')
        if (session.piece?.id !== start.id || session.loading) void session.load(start)
      })
      .catch((e: Error) => { if (!abort.signal.aborted) setIndexError(e.message) })
    return () => abort.abort()
  }, [session, attempt])

  const { prefs, score, engine, piece } = session
  const set = (patch: Partial<Prefs>) => session.setPrefs(patch)

  useEffect(() => {
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && (e.target as HTMLInputElement).type !== 'range'
    const down = (e: KeyboardEvent) => {
      if (calibrating) {
        if (session.input.handleKey(e, true)) e.preventDefault()
        return
      }
      if (libraryOpen || shownSummary || typing(e) ||
        (e.target instanceof HTMLButtonElement && (e.key === 'Enter' || e.key === ' '))) return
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
          case 'r': case 'R': {
            const order: Prefs['readAhead'][] = ['off', '1', '2', 'bar']
            session.setPrefs({ readAhead: order[(order.indexOf(p.readAhead) + 1) % order.length] })
            return true
          }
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
  }, [session, libraryOpen, shownSummary, calibrating])

  const part = score?.parts[session.partIndex]
  const twoHands = part?.staves.length === 2
  const measure = engine ? engine.measureAt(engine.position) : 0
  const stats = engine?.stats
  const accuracy = engine?.accuracy() ?? null
  const midi = session.input
  const midiText = {
    unsupported: 'Computer keys',
    asking: 'MIDI…',
    denied: 'Computer keys',
    'no-device': 'Computer keys',
    ready: midi.devices.join(', '),
  }[midi.status]
  const label = (i: number) => barShort(score?.measures[i], String(i + 1))

  return (
    <div className="app">
      <header className="toolbar">
        <button className="icon-button studio-home" onClick={onHome} aria-label="Étude home" title="Étude home"><HomeIcon /></button>
        <button className="library-button" onClick={() => setLibraryOpen(true)} title="Library (/)">
          <span className="lib-icon"><LibraryIcon /></span>
          <span className="piece">
            <strong>{piece?.title ?? (session.loading ? 'Loading…' : 'Choose a piece')}</strong>
            {piece && <small>{piece.composer}{piece.collection ? ` · ${piece.collection}` : ''}</small>}
          </span>
        </button>

        <div className="transport">
          <button className="icon-button" onClick={() => session.restart()} title="Back to start (Enter)" aria-label="Back to start"><RestartIcon /></button>
          <button className="play" disabled={!engine || session.loading} onClick={() => session.toggle()} title="Play / pause (Space)" aria-label={session.startingPlayback ? 'Cancel playback' : engine?.running || session.countIn ? 'Pause' : 'Play'}>
            {engine?.running || session.countIn || session.startingPlayback ? <PauseIcon /> : <PlayIcon />}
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

        <div className="who">
          {score && score.parts.length > 1 && (
            <select className="part-select" aria-label="Part I play" title="The part you play; the others accompany you" value={session.partIndex} onChange={(e) => session.setPart(Number(e.target.value))}>
              {score.parts.map((p) => (
                <option key={p.index} value={p.index}>{p.name}</option>
              ))}
            </select>
          )}
          {twoHands && (
            <Segmented<Hands>
              label="Hands"
              value={prefs.hands}
              onChange={(hands) => set({ hands })}
              options={[['both', 'Both', 'Both hands (1)'], ['right', 'Right', 'Right hand (2)'], ['left', 'Left', 'Left hand (3)']]}
            />
          )}
        </div>

        <div className="spacer" />

        <TempoControl session={session} />
        <MetronomeToggle session={session} />
        <LoopChip session={session} />
        {midi.status === 'ready' && (
          <button className={`chip ${prefs.echo ? 'on' : ''}`} aria-pressed={prefs.echo}
            onClick={() => {
              const echo = !prefs.echo
              set({ echo })
              if (echo) void session.enableAudio()
            }}
            title="Play your MIDI keyboard through Étude">
            MIDI sound {prefs.echo ? 'on' : 'off'}
          </button>
        )}
        <Popover label="Settings" button={<SettingsIcon />} className="settings-popover">
          <SettingsPanel session={session} onCalibrate={() => setCalibrating(true)} />
        </Popover>
      </header>

      <BarStrip session={session} />
      <main className={`stage view-${prefs.view}`}>
        {prefs.view !== 'roll' && <StaffView session={session} />}
        {prefs.view !== 'staff' && <RollView session={session} keysOnly={prefs.view === 'keys'} />}
        <CountIn session={session} />
        {session.audioLoading && <span className="audio-prompt" role="status">Loading piano sound…</span>}
        {!session.audioLoading && !session.audioReady && engine && (
          <button className="audio-prompt" onClick={() => void session.enableAudio()} title={session.audioError ?? undefined}>
            {session.audioError ? 'Retry piano sound' : 'Enable sound'}
          </button>
        )}
        {!engine && !indexError && !session.error && <div className="banner hint" role="status">Opening the score…</div>}
        {(indexError || session.error) && <div className="banner error" role="alert">
          {indexError ?? session.error}
          {indexError && <button onClick={() => { setIndexError(null); retryIndex() }}>Retry</button>}
        </div>}
        {session.audioError && !indexError && !session.error && (
          <div className="banner audio-error" role="alert">Piano sound unavailable. {session.audioError}</div>
        )}
        {engine && !engine.running && !session.finishedStats && !session.loading && (
          <div className="banner hint">{MODE_HINT[prefs.mode]}</div>
        )}
        {session.summary?.loop && session.lastPass && engine?.running && (
          <div className={`banner done toast ${session.coachNote?.startsWith('Clean') ? 'clean' : ''}`} key={session.passes.length}>
            <b>Pass {session.passes.length}: {session.passes[session.passes.length - 1] ?? '–'}%</b>
            {session.passes.length > 1 && <span className="trail">{session.passes.slice(-4).join(' → ')}</span>}
            {session.coachNote && <span className="coach">{session.coachNote}</span>}
          </div>
        )}
      </main>

      <footer className="statusbar">
        <span className="bar">Bar {label(measure)} <small>/ {score?.measures.length ?? 0}</small></span>
        {engine?.waiting && <span className="waiting">Waiting for you</span>}
        {stats && prefs.mode !== 'listen' && (
          <span className="stats">
            <b className="good" title="On time">✓ {stats.good}</b>
            <b className="close" title="Early, late, second try or after a hint">~ {stats.early + stats.late + stats.retry + stats.hinted}</b>
            <b className="missed" title="Missed">✗ {stats.missed}</b>
            <b className="wrong" title="Wrong keys">wrong {stats.wrong}</b>
            {accuracy !== null && <b>{accuracy}%</b>}
          </span>
        )}
        {session.passes.length > 0 && <span className="passes">Passes {session.passes.slice(-6).join(' · ')}%</span>}
        <span className="spacer" />
        <span className={`midi ${midi.status}`} title="MIDI keyboard. Without one, computer keys A–; play C to E and Z/X change octave.">
          <i /> {midiText}
        </span>
        {piece?.composerUrl && <a className="credit" href={piece.composerUrl}>{piece.composer}</a>}
        {piece && (
          <a className="credit" href={piece.sourceUrl} target="_blank" rel="noreferrer" title={piece.credit ?? ''}>
            {piece.source} · {piece.licence}
          </a>
        )}
      </footer>

      {calibrating && <Calibration session={session} onClose={() => setCalibrating(false)} />}
      {shownSummary && <SummaryPanel session={session} data={shownSummary} onClose={() => setShownSummary(null)} />}
      {libraryOpen && (
        <Library
          session={session}
          pieces={pieces}
          currentId={piece?.id}
          onClose={() => setLibraryOpen(false)}
          onPick={(p, options) => {
            setLibraryOpen(false)
            if (options?.mode) session.setPrefs({ mode: options.mode })
            void session.load(p)
          }}
        />
      )}
    </div>
  )
}
