import { lazy, Suspense, useEffect, useReducer, useState } from 'react'
import { unlockStudioAudio } from './audio/context'
import { accessExpired } from './media'
import type { Mode } from './practice/engine'
import type { Picked } from './score/gather'
import { Landing } from './ui/Landing'

const Studio = lazy(() => import('./Studio'))
const ScoreLibrary = lazy(() => import('./ui/ScoreLibrary'))

export default function App() {
  const [studio, setStudio] = useState<{ browse: boolean; mode?: Mode; initialPath?: string; file?: File; pieceId?: string } | null>(null)
  /** The score library page: on Your files, maybe with files dropped on the home page to add. */
  const [scores, setScores] = useState<{ files: boolean; adding?: Picked[] } | null>(null)
  const [landingKey, renewAccess] = useReducer((generation: number) => generation + 1, 0)
  useEffect(() => {
    const expired = () => {
      setStudio(null)
      setScores(null)
      renewAccess()
    }
    window.addEventListener(accessExpired, expired)
    return () => window.removeEventListener(accessExpired, expired)
  }, [])

  function openStudio(browse: boolean, mode?: Mode, initialPath?: string, file?: File, pieceId?: string) {
    void unlockStudioAudio().catch(() => undefined)
    setStudio({ browse, mode, initialPath, file, pieceId })
  }

  if (!studio && scores) return (
    <Suspense fallback={<div className="studio-loading" role="status">Opening the score library…</div>}>
      <ScoreLibrary files={scores.files} adding={scores.adding} onBack={() => setScores(null)} onPiece={(id) => {
        setScores(null)
        openStudio(false, undefined, undefined, undefined, id)
      }} />
    </Suspense>
  )

  if (!studio) return <Landing key={landingKey}
    onPractice={(id) => openStudio(false, 'wait', undefined, undefined, id)}
    onPath={(pathId) => openStudio(true, undefined, pathId)}
    onLibrary={(adding) => setScores(adding ? { files: true, adding } : { files: false })}
    onFile={(file) => openStudio(false, undefined, undefined, file)}
    onPiece={(id) => openStudio(false, undefined, undefined, undefined, id)} />

  return (
    <Suspense fallback={<div className="studio-loading" role="status">Opening the studio…</div>}>
      <Studio {...studio} onHome={() => setStudio(null)} />
    </Suspense>
  )
}
