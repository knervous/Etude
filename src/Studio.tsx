import { lazy, startTransition, Suspense, useEffect, useReducer, useRef, useState } from 'react'
import { featuredId, fetchMedia } from './media'
import { learningPaths } from './learningPaths'
import type { Mode } from './practice/engine'
import { Session, type Hands, type PieceEntry, type Prefs, type Summary } from './session'
import { isLocalId, scoreFileProblem } from './score/scoreFile'
import { barShort } from './score/types'
import { BarStrip } from './ui/BarStrip'
import { PedalLight } from './ui/PedalLight'
import { Scrubber } from './ui/Scrubber'
import { Calibration } from './ui/Calibration'
import { LatencyTraceDialog } from './ui/LatencyTrace'
import { KeyboardToggle, LoopChip, MetronomeToggle, Segmented, SettingsPanel, TempoControl } from './ui/Controls'
import { HomeIcon, LibraryIcon, PauseIcon, PlayIcon, RestartIcon, SettingsIcon, StudioIcon } from './ui/icons'
import { Popover } from './ui/Popover'
import { Library, type LibraryTab } from './ui/Library'
import type { Picked } from './score/gather'
import { RollPane } from './ui/RollView'
import { PaneDivider, PipWindow, StaffPane } from './ui/Layout'
import { lowerPaneOf, PANE_NAMES, zoomBy } from './ui/layoutPrefs'
import { SummaryPanel } from './ui/Summary'
import { FileDrop } from './ui/OpenFile'
import { techniqueCatalogue, techniqueFor } from './practice/technique'

// The Studio dialog opens in local development only: loaded when it opens, not with the page.
const StudioDialog = lazy(() => import('./ui/StudioDialog').then((m) => ({ default: m.StudioDialog })))

// three.js and the hand model load only when the hands view is first opened.
const HandsView = lazy(() => import('./ui/HandsView'))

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
  wait: 'Play the first note whenever you’re ready.',
  play: 'Press Space to start playing in time.',
  listen: 'Press Space to hear the score.',
}

/** Opens a file of the player's own: read in the page and never uploaded. */
function readScoreFile(session: Session, file: File, failed: (message: string) => void) {
  void file.arrayBuffer().then((data) => session.loadFile(data, file.name), () => failed(`Could not read ${file.name}.`))
}

export default function Studio({ browse, mode, initialPath, file, pieceId, onHome }: {
  browse: boolean
  mode?: Mode
  initialPath?: string
  file?: File
  /** A piece to open instead of the featured one (from the home page's history). */
  pieceId?: string
  onHome: () => void
}) {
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
  /** The library's tab and files dropped to add, and a key that opens it afresh for each drop. */
  const [libraryAt, setLibraryAt] = useState<{ tab?: LibraryTab; adding?: Picked[]; key: number }>({ key: 0 })
  const [pathId, setPathId] = useState<string | null>(initialPath ?? null)
  const [indexError, setIndexError] = useState<string | null>(null)
  const [attempt, retryIndex] = useReducer((n: number) => n + 1, 0)
  const [shownSummary, setShownSummary] = useState<Summary | null>(null)
  /** The open dialog of the settings. While one is open, the computer keyboard only plays notes. */
  const [calibrating, setCalibrating] = useState<'tap' | 'trace' | 'studio' | null>(null)
  const [fileNotice, setFileNotice] = useState<string | null>(null)
  // Once the player opens a file of their own, the featured piece no longer loads over it.
  const ownFile = useRef(!!file || (!!pieceId && isLocalId(pieceId)))
  const stageRef = useRef<HTMLElement>(null)

  // A score from the player's computer, dropped or picked in the studio.
  const openFile = (f: File) => {
    const problem = scoreFileProblem(f.name, f.size)
    // The newest file's message replaces an older one.
    if (session.error) session.dismissError()
    setFileNotice(problem)
    if (problem) return
    ownFile.current = true
    setLibraryOpen(false)
    setPathId(null)
    readScoreFile(session, f, setFileNotice)
  }
  // One chosen on the home page opens with the studio (the home page has already checked it).
  useEffect(() => {
    if (file) readScoreFile(session, file, setFileNotice)
  }, [session, file])
  // A file of the player's own from the home page's history, as this browser kept it; the featured piece if it's gone.
  useEffect(() => {
    if (file || !pieceId || !isLocalId(pieceId)) return
    void session.openKept(pieceId).then((opened) => {
      if (opened) return
      setFileNotice('This browser no longer has that file. Open it again.')
      ownFile.current = false
      retryIndex()
    })
  }, [session, pieceId, file])
  // Results never pop up at the end of a piece: the player decides when they are done (Finish).
  // A learning-path lesson tracks practice while it is open.
  useEffect(() => session.setLesson(pathId !== null), [session, pathId])

  useEffect(() => session.on('change', refresh), [session])
  useEffect(() => {
    // Played keys and the running clock redraw the page at the next frame as an interruptible update, so a
    // MIDI note arriving meanwhile (on this same thread) is handled at once rather than after the redraw.
    let frame = 0
    const later = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0
        startTransition(refresh)
      })
    }
    const off = session.on('played', later)
    const t = setInterval(() => session.engine?.running && later(), 150)
    return () => {
      off()
      clearInterval(t)
      cancelAnimationFrame(frame)
    }
  }, [session])

  useEffect(() => {
    const abort = new AbortController()
    fetchMedia('library/index.json', abort.signal)
      .then((r) => r.json())
      .then((data: { pieces: PieceEntry[] }) => {
        if (abort.signal.aborted) return
        // The library's pieces and Étude's own technique exercises (practice/technique.ts).
        const all = [...data.pieces, ...techniqueCatalogue()]
        setPieces(all)
        // The piece asked for (any exercise, listed or not), or Grunewald when there is none (or it has left the library).
        const asked = pieceId ? all.find((p) => p.id === pieceId) ?? techniqueFor(pieceId) : undefined
        const start = asked ?? data.pieces.find((p) => p.id === featuredId)
        if (!start) throw new Error('Can’t find Grunewald in the score library.')
        if (!ownFile.current && (session.piece?.id !== start.id || session.loading)) void session.load(start)
      })
      .catch((e: Error) => { if (!abort.signal.aborted) setIndexError(e.message) })
    return () => abort.abort()
  }, [session, attempt, pieceId])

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
          case '-': case '_': zoomBy(session, -1); return true
          case '=': case '+': zoomBy(session, 1); return true
          case '0': session.setPrefs({ zoom: 50 }); return true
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
  // The staff, with the keyboard under it (falling notes and hands are switches in that pane), which can float
  // over the staff; or the piano roll alone.
  const lower = lowerPaneOf(prefs)
  const floating = !!lower && prefs.pip
  const roll = prefs.view === 'roll'
  const staffPane = !roll ? <StaffPane key="staff" session={session} /> : null
  // The keyboard, the falling notes and the hands are one 3D view (three.js loads when it is first opened); the
  // keyboard and the falling notes can be drawn flat in 2D instead.
  const lowerPane = !roll && !lower ? null : prefs.drawing === '3d'
    ? (
      <Suspense key="lower" fallback={<div className="hands-view"><div className="view3d-busy" role="status"><span><i aria-hidden />Loading the 3D keyboard…</span></div></div>}>
        <HandsView session={session} roll={roll} />
      </Suspense>
    )
    : <RollPane key="lower" session={session} roll={roll} />

  return (
    <div className="app">
      <header className="toolbar">
        <button className="icon-button studio-home" onClick={onHome} aria-label="Étude home" title="Étude home"><HomeIcon /></button>
        <button className="library-button" onClick={() => setLibraryOpen(true)} title="Library (/)">
          <span className="lib-icon"><LibraryIcon /></span>
          <span className="piece">
            <strong>{piece?.title ?? (session.loading ? 'Loading…' : 'Choose a piece')}</strong>
            {piece && <small>{piece.composer || (isLocalId(piece.id) ? piece.source : '')}{piece.collection ? ` · ${piece.collection}` : ''}</small>}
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
            ['wait', 'Wait', 'Move on when you play the right notes'],
            ['play', 'Play', 'Get feedback on your notes and timing'],
            ['listen', 'Listen', 'Hear the score while you read'],
          ]}
        />

        {/* The part to practice is picked by clicking its row in the notation. */}
        <div className="who">
          {part && (
            <Segmented<Hands>
              label="Hands"
              value={prefs.hands}
              onChange={(hands) => set({ hands })}
              options={twoHands
                ? [['both', 'Both', 'Both hands (1)'], ['right', 'Right', 'Right hand (2)'], ['left', 'Left', 'Left hand (3)']]
                : [['both', 'Auto', 'The hand its range suits (1)'], ['right', 'Right', 'Play it with your right hand (2)'], ['left', 'Left', 'Play it with your left hand (3)']]}
            />
          )}
        </div>

        <div className="spacer" />

        <TempoControl session={session} />
        <MetronomeToggle session={session} />
        <LoopChip session={session} />
        {prefs.view === 'staff' && <KeyboardToggle session={session} />}
        {session.tracking && (
          <button className="chip finish" onClick={() => {
            const s = session.finishRun()
            if (s) setShownSummary(s)
          }} title="Save this run and view your results">
            Finish
          </button>
        )}
        {midi.status === 'ready' && (
          <button className={`chip ${prefs.echo ? 'on' : ''}`} aria-pressed={prefs.echo}
            onClick={() => {
              const echo = !prefs.echo
              set({ echo })
              if (echo) void session.enableAudio()
            }}
            title="Use Étude’s piano sound with your MIDI keyboard">
            MIDI sound {prefs.echo ? 'on' : 'off'}
          </button>
        )}
        {import.meta.env.DEV && (
          <button className="icon-button" onClick={() => setCalibrating('studio')} aria-label="Studio"
            title="Studio: the mixer and effects for everything Étude plays (local development only)">
            <StudioIcon />
          </button>
        )}
        <Popover label="Settings" button={<SettingsIcon />} className="settings-popover">
          <SettingsPanel session={session} onCalibrate={setCalibrating} />
        </Popover>
      </header>

      <div className="bars">
        <BarStrip session={session} />
        <Scrubber session={session} />
      </div>
      <main ref={stageRef} className={`stage view-${prefs.view} ${lower ? (floating ? 'floating' : 'split') : 'single'}`}
        style={lower && !floating ? { '--lower': `${prefs.panes[lower] * 100}%` } as React.CSSProperties : undefined}>
        {floating && prefs.pipSwap ? lowerPane : staffPane}
        {lower && !floating && <PaneDivider session={session} stage={stageRef} pane={lower} />}
        {!floating && lowerPane}
        {floating && (
          <PipWindow session={session} stage={stageRef} title={prefs.pipSwap ? 'Staff' : PANE_NAMES[lower!]}>
            {prefs.pipSwap ? staffPane : lowerPane}
          </PipWindow>
        )}
        <CountIn session={session} />
        {session.audioLoading && <span className="audio-prompt" role="status">Loading piano sound…</span>}
        {!session.audioLoading && !session.audioReady && engine && (
          <button className="audio-prompt" onClick={() => void session.enableAudio()} title={session.audioError ?? undefined}>
            {session.audioError ? 'Retry piano sound' : 'Enable sound'}
          </button>
        )}
        {!engine && !indexError && !session.error && !fileNotice && <div className="banner hint" role="status">Opening the score…</div>}
        {(indexError || session.error) && <div className="banner error" role="alert">
          {indexError ?? session.error}
          {indexError && <button onClick={() => { setIndexError(null); retryIndex() }}>Retry</button>}
          {/* When a piece fails to load, the one before it stays open and the message can be put away. */}
          {!indexError && engine && <button onClick={() => session.dismissError()}>Dismiss</button>}
        </div>}
        {fileNotice && !indexError && !session.error && <div className="banner error" role="alert">
          {fileNotice} <button onClick={() => setFileNotice(null)}>Dismiss</button>
        </div>}
        {session.audioError && !indexError && !session.error && (
          <div className="banner audio-error" role="alert">{session.audioError}</div>
        )}
        {engine && !engine.running && !session.finishedStats && !session.loading && (
          <div className="banner hint">{MODE_HINT[prefs.mode]}</div>
        )}
        {session.loopOn && session.lastPass && engine?.running && (session.tracking || session.coachNote) && (
          <div className={`banner done toast ${session.coachNote?.startsWith('Clean') ? 'clean' : ''}`} key={session.passes.length}>
            {session.tracking && <b>Pass {session.passes.length}: {session.passes[session.passes.length - 1] ?? '–'}%</b>}
            {session.tracking && session.passes.length > 1 && <span className="trail">{session.passes.slice(-4).join(' → ')}</span>}
            {session.coachNote && <span className="coach">{session.coachNote}</span>}
          </div>
        )}
      </main>

      <footer className="statusbar">
        <span className="bar">Bar {label(measure)} <small>/ {score?.measures.length ?? 0}</small></span>
        {engine?.waiting && <span className="waiting">Waiting for you</span>}
        <PedalLight session={session} />
        {session.tracking && <span className="tracking" title={session.lesson ? 'Étude tracks practice for this lesson' : 'Track runs and practice time in Settings → Practice'}>● Tracking</span>}
        {stats && session.tracking && prefs.mode !== 'listen' && (
          <span className="stats">
            <b className="good" title="On time">✓ {stats.good}</b>
            <b className="close" title="Early, late, second try or after a hint">~ {stats.early + stats.late + stats.retry + stats.hinted}</b>
            <b className="missed" title="Missed">✗ {stats.missed}</b>
            <b className="wrong" title="Wrong keys">wrong {stats.wrong}</b>
            {accuracy !== null && <b>{accuracy}%</b>}
          </span>
        )}
        {session.tracking && session.passes.length > 0 && <span className="passes">Passes {session.passes.slice(-6).join(' · ')}%</span>}
        <span className="spacer" />
        <span className={`midi ${midi.status}`} title="Play with a MIDI keyboard or use the A–; keys. Z and X change the octave.">
          <i /> {midiText}
        </span>
        {piece?.composerUrl && <a className="credit" href={piece.composerUrl}>{piece.composer}</a>}
        {piece && <details className="score-credit">
          <summary>Score credits</summary>
          <div>
            <strong>{piece.title}</strong>
            <span>{piece.composer || 'Composer unknown'}</span>
            {piece.credit && <span>{[...new Set(piece.credit.split('; '))].join('; ')}</span>}
            {isLocalId(piece.id)
              ? <span>{piece.source} · {piece.file}</span>
              : <a className="credit" href={piece.sourceUrl} target="_blank" rel="noreferrer">{piece.source} · {piece.licence}</a>}
          </div>
        </details>}
      </footer>

      {calibrating === 'tap' && <Calibration session={session} onClose={() => setCalibrating(null)} />}
      {calibrating === 'trace' && <LatencyTraceDialog session={session} onClose={() => setCalibrating(null)} />}
      {calibrating === 'studio' && <Suspense fallback={null}><StudioDialog session={session} onClose={() => setCalibrating(null)} /></Suspense>}
      {shownSummary && <SummaryPanel session={session} data={shownSummary} onClose={() => setShownSummary(null)}
        onPath={learningPaths.find((path) => path.id === pathId)?.steps.some((step) => step.id === shownSummary.pieceId)
          ? () => { setShownSummary(null); setLibraryOpen(true) }
          : undefined} />}
      {libraryOpen && (
        <Library
          session={session}
          pieces={pieces}
          currentId={piece?.id}
          pathId={pathId}
          onPath={setPathId}
          loading={!pieces.length && !indexError}
          key={libraryAt.key}
          tab={libraryAt.tab}
          adding={libraryAt.adding}
          onClose={() => {
            setLibraryOpen(false)
            setLibraryAt((at) => ({ key: at.key }))
          }}
          onPick={(p, options) => {
            setLibraryOpen(false)
            setLibraryAt((at) => ({ key: at.key }))
            setFileNotice(null)
            setPathId(options?.pathId ?? null)
            void session.load(p, options)
          }}
          onFile={openFile}
        />
      )}
      <FileDrop onFile={openFile} onMany={(adding) => {
        setLibraryAt((at) => ({ tab: 'files', adding, key: at.key + 1 }))
        setLibraryOpen(true)
      }} />
    </div>
  )
}
