import { useEffect, useMemo, useState } from 'react'
import type { CatalogEntry } from '../library/catalog'
import type { Picked } from '../score/gather'
import { fetchMedia } from '../media'
import { ProgressStore } from '../progress/store'
import { readRecent } from '../recent'
import { HomeIcon } from './icons'
import { LocalLibrary } from './LocalLibrary'
import { ScoreSearch } from './ScoreSearch'

/**
 * The score library as its own page, from the home page: find a score, then open it in the studio. Your files
 * lists the player's own scores, kept in this browser.
 */
export function ScoreLibrary({ onBack, onPiece, files = false, adding }: {
  onBack: () => void
  onPiece: (id: string) => void
  /** Open on Your files. */
  files?: boolean
  /** Files dropped on the home page, to add as Your files opens. */
  adding?: readonly Picked[] | null
}) {
  const [tab, setTab] = useState<'scores' | 'files'>(files ? 'files' : 'scores')
  const [pieces, setPieces] = useState<CatalogEntry[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    fetchMedia('library/index.json', abort.signal)
      .then((r) => r.json())
      .then((data: { pieces: CatalogEntry[] }) => setPieces(data.pieces))
      .catch((e: unknown) => {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'Can’t load the score library.')
      })
    return () => abort.abort()
  }, [])
  const progress = useMemo(() => new ProgressStore().all(), [])
  const recent = useMemo(() => readRecent(), [])
  useEffect(() => {
    const before = document.title
    document.title = 'Score library · Étude'
    return () => { document.title = before }
  }, [])

  return (
    <div className="landing score-page">
      <div className="landing-width">
        <header className="score-page-head">
          <button className="landing-library back" onClick={onBack}><HomeIcon /> Home</button>
          <h1>Score library</h1>
          <span className="count">{tab === 'scores' && pieces ? `${pieces.length.toLocaleString()} scores` : ''}</span>
          <div className="library-tabs score-page-tabs" role="tablist" aria-label="Score library">
            <button role="tab" aria-selected={tab === 'scores'} onClick={() => setTab('scores')}>Scores</button>
            <button role="tab" aria-selected={tab === 'files'} onClick={() => setTab('files')}>Your files</button>
          </div>
        </header>
        {tab === 'scores' ? (
          <ScoreSearch variant="page" autoFocus pieces={pieces ?? []} loading={!pieces && !error} error={error}
            progress={progress} recent={recent} onPick={(p) => onPiece(p.id)} />
        ) : (
          <LocalLibrary adding={adding} onPick={(p) => onPiece(p.id)} />
        )}
      </div>
    </div>
  )
}

export default ScoreLibrary
