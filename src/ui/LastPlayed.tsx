import { useState } from 'react'
import { readRecent, timeAgo, type RecentPiece } from '../recent'
import { OpenFileButton } from './OpenFile'
import { Popover } from './Popover'

const HistoryIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" /><path d="M3 4.5V9h4.5" /><path d="M12 7.5V12l3 2" />
  </svg>
)

/**
 * The piece played last, to carry on with it, and the rest of the history in a dropdown. A file of the player's
 * own is not kept, so its entry asks for the file again.
 */
export function LastPlayed({ disabled, onPiece, onFile }: {
  disabled: boolean
  onPiece: (id: string) => void
  onFile: (file: File) => void
}) {
  const [recent] = useState(readRecent)
  const [now] = useState(() => Date.now())
  if (!recent.length) return null
  const [last, ...earlier] = recent
  const byline = (p: RecentPiece) => [p.file ? 'Your file' : p.composer, timeAgo(p.at, now)].filter(Boolean).join(' · ')

  const entry = (p: RecentPiece) => p.file ? (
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
        {last.file ? (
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
