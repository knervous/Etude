import { useEffect, useRef, useState } from 'react'
import eltaniaIcon from '../../public/eltania-icon.svg'
import cover from '../../public/grunewald.webp'
import featured from '../featured.json'
import { accessExpired, recordingUrl } from '../media'
import type { Mode } from '../practice/engine'
import { LibraryIcon, PauseIcon, PlayIcon } from './icons'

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
      else reject(new Error('Verification could not start.'))
    }
    script.onerror = () => reject(new Error('Verification could not load. Check your connection and try again.'))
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
  if (!response.ok) throw new Error(data.error ?? 'Verification is temporarily unavailable.')
  return data
}

const modes: { id: Mode; title: string; description: string; key: string }[] = [
  { id: 'wait', title: 'Find each note', description: 'The score waits while you work out what to play next.', key: 'Wait' },
  { id: 'play', title: 'Play in time', description: 'Play through the piece and see where your timing lands.', key: 'Play' },
  { id: 'listen', title: 'Follow the score', description: 'Read along as the studio plays the practice arrangement.', key: 'Listen' },
]

function clock(seconds: number) {
  const whole = Math.floor(seconds)
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0')
}

export function Landing({ onPractice, onLibrary }: { onPractice: (mode?: Mode) => void; onLibrary: () => void }) {
  const challenge = useRef<HTMLDivElement>(null)
  const player = useRef<HTMLAudioElement>(null)
  const [authorized, setAuthorized] = useState(false)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [audioError, setAudioError] = useState('')
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)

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
      if (!state.siteKey) throw new Error('Verification is temporarily unavailable.')
      const api = await turnstile()
      if (abort.signal.aborted || !challenge.current) return
      const id = api.render(challenge.current, {
        sitekey: state.siteKey,
        action: 'etude_media',
        appearance: 'interaction-only',
        theme: 'dark',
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
        'error-callback': () => fail('Verification could not complete. Please try again.'),
        'expired-callback': () => fail('Verification expired. Please try again.'),
      })
      dispose = () => api.remove(id)
    })().catch((error: Error) => fail(error.message))
    return () => {
      abort.abort()
      dispose?.()
    }
  }, [retry])

  function openPractice(mode?: Mode) {
    player.current?.pause()
    onPractice(mode)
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
      if (error.name !== 'AbortError') setAudioError('The recording could not play. Please try again.')
    })
  }

  function onRecordingError() {
    setAudioError('The recording could not load. Please try again.')
    void checkAccess().then((state) => {
      if (!state.authorized) window.dispatchEvent(new Event(accessExpired))
    }).catch(() => undefined)
  }

  return (
    <div className="landing">
      <header className="landing-nav landing-width">
        <div className="landing-brand"><span className="brand-mark" aria-hidden="true">𝄞</span> Étude</div>
        <nav className="landing-links" aria-label="Main">
          <button className="landing-library" disabled={!authorized} onClick={() => { player.current?.pause(); onLibrary() }}>
            <LibraryIcon /> Library
          </button>
          <a className="landing-game" href="https://eltania.com/" onClick={() => player.current?.pause()}>
            <img src={eltaniaIcon} alt="" width="17" height="17" /> Play the Game
          </a>
        </nav>
      </header>
      <main className="landing-width">
        <section className="feature" aria-labelledby="feature-title">
          <img src={cover} alt="" width="1800" height="1200" fetchPriority="high" />
          <div className="feature-content">
            <p className="feature-label">From the Eltania soundtrack</p>
            <h1 id="feature-title">Grunewald</h1>
            <p className="feature-composer">Composed by <a href={featured.composerUrl}>{featured.composer}</a></p>
            <p className="feature-description">Listen to the original recording, then make the piece your own at the keys.</p>
            <div className="feature-actions">
              <button className="feature-primary" disabled={!authorized} onClick={() => openPractice()}>Practice Grunewald <span aria-hidden="true">→</span></button>
              <button className="feature-secondary" disabled={!authorized} onClick={toggleRecording}>
                {playing ? <PauseIcon /> : <PlayIcon />} {playing ? 'Pause recording' : 'Play recording'}
              </button>
            </div>
            {authorized && <audio ref={player} src={recordingUrl} preload="none" hidden
              onDurationChange={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
              onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
              onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)} onError={onRecordingError} aria-label="Grunewald original recording" />}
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
                : <p className="feature-status" role="status">Verifying access to the music vault…</p>}
            </div>}
          </div>
        </section>
        <section className="practice-modes" aria-labelledby="practice-title">
          <div className="practice-heading"><h2 id="practice-title">Practice your way</h2><p>MIDI keyboard or computer keys</p></div>
          <div className="practice-grid">
            {modes.map((mode) => (
              <button className="practice-card" key={mode.id} disabled={!authorized} onClick={() => openPractice(mode.id)}>
                <span className="practice-card-key">{mode.key} <span aria-hidden="true">↗</span></span>
                <strong>{mode.title}</strong>
                <span>{mode.description}</span>
              </button>
            ))}
          </div>
        </section>
      </main>
      <footer className="landing-footer landing-width"><a href="https://eltania.com">Eltania</a><span>Étude · Piano practice</span></footer>
    </div>
  )
}
