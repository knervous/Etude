import { useEffect, useRef, useState } from 'react'
import eltaniaIcon from '../../public/eltania-icon.svg'
import cover from '../../public/grunewald.webp'
import { pickFeatured } from '../featuredPieces'
import type { CatalogEntry } from '../library/catalog'
import { starterPiece, type StartLevel } from '../library/recommend'
import { accessExpired, fetchMedia } from '../media'
import { ProgressStore, dayKey } from '../progress/store'
import type { Picked } from '../score/gather'
import { scoreFileProblem } from '../score/scoreFile'
import { GitHubIcon, LibraryIcon, OpenFileIcon, PauseIcon, PlayIcon } from './icons'
import { PathCards, PracticeRoutine } from './LearningPaths'
import { Credits } from './Credits'
import { FileDrop, OpenFileButton } from './OpenFile'
import { LastPlayed } from './LastPlayed'

interface AccessState {
  authorized: boolean
  siteKey?: string
}

interface Turnstile {
  render: (node: HTMLElement, options: {
    sitekey: string
    action: string
    appearance: 'interaction-only'
    theme: 'dark'
    size: 'normal' | 'compact'
    callback: (token: string) => void
    'error-callback': () => void
    'expired-callback': () => void
  }) => string
  remove: (id: string) => void
}

let turnstileScript: Promise<Turnstile> | undefined
function turnstile(): Promise<Turnstile> {
  turnstileScript ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    script.onload = () => {
      const widget = (window as Window & { turnstile?: Turnstile }).turnstile
      if (widget) resolve(widget)
      else reject(new Error('Can’t start verification.'))
    }
    script.onerror = () => reject(new Error('Can’t load verification. Check your connection and retry.'))
    document.head.append(script)
  }).catch((error: unknown) => {
    turnstileScript = undefined
    throw error
  })
  return turnstileScript
}

async function checkAccess(signal?: AbortSignal, token?: string): Promise<AccessState> {
  const response = await fetch('/api/access', token ? { method: 'POST', body: token, signal } : { signal })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error ?? 'Can’t verify access right now.')
  return data
}

function clock(seconds: number) {
  const whole = Math.floor(seconds)
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0')
}

/** Grunewald or the Eltania Theme: picked once each time the page loads, so it stays put during a visit. */
const featured = pickFeatured()

export function Landing({ onPractice, onLibrary, onPath, onFile, onPiece }: {
  /** Opens the featured piece to practise. */
  onPractice: (id: string) => void
  /** Opens the score library, on Your files with files dropped on the page to add. */
  onLibrary: (adding?: Picked[]) => void
  onPath: (pathId: string) => void
  onFile: (file: File) => void
  /** Opens a piece from the history. */
  onPiece: (id: string) => void
}) {
  const challenge = useRef<HTMLDivElement>(null)
  const player = useRef<HTMLAudioElement>(null)
  const [authorized, setAuthorized] = useState(false)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [audioError, setAudioError] = useState('')
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [progress] = useState(() => new ProgressStore())
  const [today] = useState(() => dayKey(Date.now()))
  const [fileError, setFileError] = useState('')

  // A score of the player's own opens in the studio; one Étude cannot read is turned away here.
  function openFile(file: File) {
    const problem = scoreFileProblem(file.name, file.size)
    setFileError(problem ?? '')
    if (problem) return
    player.current?.pause()
    onFile(file)
  }

  useEffect(() => {
    const abort = new AbortController()
    let dispose: (() => void) | undefined
    const fail = (message: string) => {
      if (!abort.signal.aborted) setError(message)
    }
    void (async () => {
      const state = await checkAccess(abort.signal)
      if (abort.signal.aborted) return
      if (state.authorized) {
        setAuthorized(true)
        return
      }
      if (!state.siteKey) throw new Error('Can’t verify access right now.')
      const api = await turnstile()
      if (abort.signal.aborted || !challenge.current) return
      const id = api.render(challenge.current, {
        sitekey: state.siteKey,
        action: 'etude_media',
        appearance: 'interaction-only',
        theme: 'dark',
        size: challenge.current.clientWidth < 300 ? 'compact' : 'normal',
        callback: (token) => {
          void checkAccess(abort.signal, token).then((session) => {
            if (!abort.signal.aborted && session.authorized) {
              api.remove(id)
              dispose = undefined
              setAuthorized(true)
              setError('')
            }
          }).catch((error: Error) => fail(error.message))
        },
        'error-callback': () => fail('Verification failed. Try again.'),
        'expired-callback': () => fail('Verification expired. Try again.'),
      })
      dispose = () => api.remove(id)
    })().catch((error: Error) => fail(error.message))
    return () => {
      abort.abort()
      dispose?.()
    }
  }, [retry])

  // No history yet: a random piece from the library at the level chosen, in Wait mode.
  const [starting, setStarting] = useState<StartLevel | null>(null)
  const [startError, setStartError] = useState('')
  async function startPlaying(level: StartLevel) {
    setStarting(level)
    setStartError('')
    try {
      const { pieces } = await (await fetchMedia('library/index.json')).json() as { pieces: CatalogEntry[] }
      const piece = starterPiece(pieces, level)
      if (!piece) throw new Error('No scores in the library.')
      player.current?.pause()
      onPractice(piece.id)
    } catch (e) {
      setStartError(e instanceof Error ? e.message : 'Can’t open the score library.')
      setStarting(null)
    }
  }

  function openPractice() {
    player.current?.pause()
    onPractice(featured.id)
  }

  function toggleRecording() {
    const audio = player.current
    if (!audio) return
    if (!audio.paused) {
      audio.pause()
      return
    }
    setAudioError('')
    if (audio.error) audio.load()
    void audio.play().catch((error: DOMException) => {
      if (error.name !== 'AbortError') setAudioError('Can’t play this recording. Try again.')
    })
  }

  function onRecordingError() {
    setAudioError('Can’t load this recording. Try again.')
    void checkAccess().then((state) => {
      if (!state.authorized) window.dispatchEvent(new Event(accessExpired))
    }).catch(() => undefined)
  }

  return (
    <div className="landing">
      <header className="landing-nav landing-width">
        <div className="landing-brand">
          <span className="brand-mark" aria-hidden="true">𝄞</span>
          <span className="brand-name">
            Étude
            <a className="brand-note" href="https://github.com/knervous/Etude" title="View the MIT-0 source on GitHub">Free and open source</a>
          </span>
        </div>
        <nav aria-label="Main navigation">
          <OpenFileButton className="landing-library" disabled={!authorized} onFile={openFile}>
            <OpenFileIcon /> Open a score
          </OpenFileButton>
          <button className="landing-library" disabled={!authorized} onClick={() => { player.current?.pause(); onLibrary() }}>
            <LibraryIcon /> Score library
          </button>
        </nav>
      </header>
      <FileDrop enabled={authorized} onFile={openFile} onMany={(picked) => {
        player.current?.pause()
        onLibrary(picked)
      }} />
      {fileError && <p className="landing-file-error landing-width" role="alert">
        {fileError} <button onClick={() => setFileError('')}>Dismiss</button>
      </p>}
      <main className="landing-width">
        <LastPlayed disabled={!authorized} onFile={openFile} onPiece={(id) => {
          player.current?.pause()
          onPiece(id)
        }} onStart={startPlaying} starting={starting} startError={startError} />
        <section className="feature" aria-labelledby="feature-title">
          <img src={cover} alt="" width="1800" height="1200" fetchPriority="high" />
          <div className="feature-content">
            <p className="feature-label">From the Eltania soundtrack</p>
            <h1 id="feature-title">{featured.title}</h1>
            <p className="feature-composer">By <a href={featured.composerUrl}>{featured.composer}</a></p>
            <p className="feature-description">{featured.description}</p>
            <div className="feature-actions">
              <button className="feature-primary" disabled={!authorized} onClick={openPractice}>Practice {featured.title} <span aria-hidden="true">→</span></button>
              <button className="feature-secondary" disabled={!authorized} onClick={toggleRecording}>
                {playing ? <PauseIcon /> : <PlayIcon />} {playing ? 'Pause recording' : 'Play recording'}
              </button>
            </div>
            {authorized && <audio ref={player} src={featured.recording} preload="none" hidden
              onDurationChange={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
              onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
              onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)} onError={onRecordingError} aria-label={`${featured.title} original recording`} />}
            {duration > 0 && <div className="recording-position">
              <span aria-hidden="true">{clock(time)}</span>
              <input aria-label="Recording position" aria-valuetext={clock(time) + ' of ' + clock(duration)}
                type="range" min={0} max={duration} step={0.1} value={time} onChange={(event) => {
                  if (player.current) player.current.currentTime = event.currentTarget.valueAsNumber
                  setTime(event.currentTarget.valueAsNumber)
                }} />
              <span aria-hidden="true">{clock(duration)}</span>
            </div>}
            {audioError && <p className="feature-status" role="alert">{audioError}</p>}
            {!authorized && <div className="feature-verification">
              <div ref={challenge} />
              {error
                ? <p className="feature-status" role="alert">{error} <button onClick={() => { setError(''); setRetry(retry + 1) }}>Retry</button></p>
                : <p className="feature-status" role="status">Checking access to the score library and audio…</p>}
            </div>}
          </div>
        </section>
        <section className="landing-learning" aria-labelledby="landing-paths-title">
          <h2 id="landing-paths-title">Learning paths</h2>
          <PathCards progress={progress.all()} disabled={!authorized} onChoose={(id) => {
            player.current?.pause()
            onPath(id)
          }} />
          <PracticeRoutine today={progress.dayLog()[today]} />
        </section>
      </main>
      <footer className="landing-footer landing-width">
        <nav className="footer-links" aria-label="More from Étude">
          <a href="https://eltania.com/" onClick={() => player.current?.pause()}>
            <img src={eltaniaIcon} alt="" width="17" height="17" /> Play the Game
          </a>
          <a href="https://discord.gg/ptJxyejwXt">Discord</a>
          <a href="https://github.com/knervous/Etude">
            <GitHubIcon /> Source on GitHub
          </a>
        </nav>
        <Credits />
      </footer>
    </div>
  )
}
