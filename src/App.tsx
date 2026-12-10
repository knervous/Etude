import { lazy, Suspense, useEffect, useReducer, useState } from 'react'
import { unlockStudioAudio } from './audio/context'
import { accessExpired } from './media'
import type { Mode } from './practice/engine'
import { Landing } from './ui/Landing'

const Studio = lazy(() => import('./Studio'))

export default function App() {
  const [studio, setStudio] = useState<{ browse: boolean; mode?: Mode; initialPath?: string; file?: File; pieceId?: string } | null>(null)
  const [landingKey, renewAccess] = useReducer((generation: number) => generation + 1, 0)
  useEffect(() => {
    const expired = () => {
      setStudio(null)
      renewAccess()
    }
    window.addEventListener(accessExpired, expired)
    return () => window.removeEventListener(accessExpired, expired)
  }, [])

  function openStudio(browse: boolean, mode?: Mode, initialPath?: string, file?: File, pieceId?: string) {
    void unlockStudioAudio().catch(() => undefined)
    setStudio({ browse, mode, initialPath, file, pieceId })
  }

  if (!studio) return <Landing key={landingKey}
    onPractice={() => openStudio(false, 'wait')}
    onPath={(pathId) => openStudio(true, undefined, pathId)}
    onLibrary={() => openStudio(true)}
    onFile={(file) => openStudio(false, undefined, undefined, file)}
    onPiece={(id) => openStudio(false, undefined, undefined, undefined, id)} />

  return (
    <Suspense fallback={<div className="studio-loading" role="status">Opening the studio…</div>}>
      <Studio {...studio} onHome={() => setStudio(null)} />
    </Suspense>
  )
}
