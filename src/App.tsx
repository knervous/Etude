import { lazy, Suspense, useEffect, useReducer, useState } from 'react'
import { unlockStudioAudio } from './audio/context'
import { accessExpired } from './media'
import type { Mode } from './practice/engine'
import { Landing } from './ui/Landing'

const Studio = lazy(() => import('./Studio'))

export default function App() {
  const [studio, setStudio] = useState<{ browse: boolean; mode?: Mode; initialPath?: string } | null>(null)
  const [landingKey, renewAccess] = useReducer((generation: number) => generation + 1, 0)
  useEffect(() => {
    const expired = () => {
      setStudio(null)
      renewAccess()
    }
    window.addEventListener(accessExpired, expired)
    return () => window.removeEventListener(accessExpired, expired)
  }, [])

  function openStudio(browse: boolean, mode?: Mode, initialPath?: string) {
    void unlockStudioAudio().catch(() => undefined)
    setStudio({ browse, mode, initialPath })
  }

  if (!studio) return <Landing key={landingKey}
    onPractice={() => openStudio(false, 'wait')}
    onPath={(pathId) => openStudio(true, undefined, pathId)}
    onLibrary={() => openStudio(true)} />

  return (
    <Suspense fallback={<div className="studio-loading" role="status">Opening the studio…</div>}>
      <Studio {...studio} onHome={() => setStudio(null)} />
    </Suspense>
  )
}
