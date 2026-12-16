import { useEffect, useState } from 'react'
import type { StartLevel } from '../library/recommend'
import { readRecent, timeAgo, type RecentPiece } from '../recent'
import { keptFiles } from '../score/fileStore'
import { OpenFileButton } from './OpenFile'
import { Popover } from './Popover'

const LEVELS: Array<[StartLevel, string, string]> = [
  ['easy', 'Easy', 'Pick a piece at level 1 or 2'],
  ['intermediate', 'Intermediate', 'Pick a piece at level 3'],
  ['advanced', 'Advanced', 'Pick a piece at level 4 or 5, or try Chopin'],
]

const HistoryIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" /><path d="M3 4.5V9h4.5" /><path d="M12 7.5V12l3 2" />
  </svg>
)

/**
 * The piece played last, to carry on with it, and the rest of the history in a dropdown. A file of the player's
 * own opens from what this browser kept of it; one it no longer has asks for the file again.
 */
export function LastPlayed({ disabled, onPiece, onFile, onStart, starting, startError }: {
  disabled: boolean
  onPiece: (id: string) => void
  onFile: (file: File) => void
  /** With no history yet: open a random piece from the library at a level. */
  onStart: (level: StartLevel) => void
  /** The level being opened, while the catalogue loads. */
  starting: StartLevel | null
  startError: string
}) {
  const [recent] = useState(readRecent)
  const [now] = useState(() => Date.now())
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    let live = true
    void keptFiles().then((files) => live && setKept(new Set(files.keys())))
    return () => {
      live = false
    }
  }, [])
  /** A file this browser no longer has, which must be picked again. */
  const gone = (p: RecentPiece) => !!p.file && !kept.has(p.id)
  if (!recent.length) return (
    <section className="last-played start-playing" aria-labelledby="start-playing-title">
      <div className="last-played-text">
        <b className="last-played-piece" id="start-playing-title">Pick a piece by level</b>
        {startError && <span className="last-played-byline" role="alert">{startError}</span>}
      </div>
      <div className="last-played-actions start-levels" role="group" aria-labelledby="start-playing-title">
        {LEVELS.map(([level, label, title]) => (
          <button key={level} className={`start-level ${level}`} title={title} disabled={disabled || starting !== null} onClick={() => onStart(level)}>
            {starting === level ? 'Picking a score…' : label}
          </button>
        ))}
      </div>
    </section>
  )
  const [last, ...earlier] = recent
  const byline = (p: RecentPiece) => [p.file ? 'Your file' : p.composer, timeAgo(p.at, now)].filter(Boolean).join(' · ')

  const entry = (p: RecentPiece) => gone(p) ? (
    <OpenFileButton className="history-item" disabled={disabled} onFile={onFile}>
      <b>{p.title}</b><small>{byline(p)} · open {p.file} again</small>
    </OpenFileButton>
  ) : (
    <button className="history-item" disabled={disabled} onClick={() => onPiece(p.id)}>
      <b>{p.title}</b><small>{byline(p)}</small>
    </button>
  )

  return (
    <section className="last-played" aria-labelledby="last-played-title">
      <div className="last-played-text">
        <span className="last-played-label" id="last-played-title">Last played</span>
        <b className="last-played-piece">{last.title}</b>
        <span className="last-played-byline">{byline(last)}</span>
      </div>
      <div className="last-played-actions">
        {gone(last) ? (
          <OpenFileButton className="feature-primary" disabled={disabled} onFile={onFile}>Open {last.file} again</OpenFileButton>
        ) : (
          <button className="feature-primary" disabled={disabled} onClick={() => onPiece(last.id)}>Continue <span aria-hidden="true">→</span></button>
        )}
        {earlier.length > 0 && (
          <Popover label="Practice history" buttonClass="landing-library history-button" className="history-popover"
            button={<><HistoryIcon /> History</>}>
            <ul className="history-list">
              {earlier.map((p) => <li key={p.id}>{entry(p)}</li>)}
            </ul>
          </Popover>
        )}
      </div>
    </section>
  )
}
