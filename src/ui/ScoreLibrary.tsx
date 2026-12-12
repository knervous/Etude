import { useEffect, useMemo, useState } from 'react'
import type { CatalogEntry } from '../library/catalog'
import { fetchMedia } from '../media'
import { ProgressStore } from '../progress/store'
import { readRecent } from '../recent'
import { HomeIcon } from './icons'
import { ScoreSearch } from './ScoreSearch'

/** The score library as its own page, from the home page: find a score, then open it in the studio. */
export function ScoreLibrary({ onBack, onPiece }: { onBack: () => void; onPiece: (id: string) => void }) {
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
          <span className="count">{pieces ? `${pieces.length.toLocaleString()} scores` : ''}</span>
        </header>
        <ScoreSearch variant="page" autoFocus pieces={pieces ?? []} loading={!pieces && !error} error={error}
          progress={progress} recent={recent} onPick={(p) => onPiece(p.id)} />
      </div>
    </div>
  )
}

export default ScoreLibrary
