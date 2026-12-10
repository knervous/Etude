import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SCORE_EXTENSIONS } from '../score/scoreFile'

// Opening a score from the player's own computer: a button with a file picker, and dropping a file on the page.
// The file is only read in the page; nothing is uploaded.

export function OpenFileButton({ onFile, className, disabled, children }: {
  onFile: (file: File) => void
  className?: string
  disabled?: boolean
  children: ReactNode
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <button className={className} disabled={disabled} onClick={() => input.current?.click()}
        title="Open a MusicXML, MXL, MEI, ABC or MIDI file from this device. The file is read here and not uploaded.">
        {children}
      </button>
      <input ref={input} type="file" accept={SCORE_EXTENSIONS.join(',')} hidden tabIndex={-1} aria-hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          // Cleared so choosing the same file again opens it again.
          e.currentTarget.value = ''
          if (file) onFile(file)
        }} />
    </>
  )
}

const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')

/**
 * A file dropped anywhere on the page opens. While not enabled a drop is ignored, but the browser still does not
 * leave the page to show the file.
 */
export function FileDrop({ onFile, enabled = true }: { onFile: (file: File) => void; enabled?: boolean }) {
  const [over, setOver] = useState(false)
  const handler = useRef(onFile)
  useEffect(() => {
    handler.current = onFile
  }, [onFile])
  useEffect(() => {
    // Enter and leave fire for every element the drag crosses: count them to know when it leaves the page.
    let depth = 0
    const enter = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      depth++
      setOver(true)
    }
    const leave = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (!depth) setOver(false)
    }
    const dragOver = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
    }
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      depth = 0
      setOver(false)
      const file = e.dataTransfer?.files[0]
      if (file && enabled) handler.current(file)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', dragOver)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', dragOver)
      window.removeEventListener('drop', drop)
    }
  }, [enabled])
  if (!over || !enabled) return null
  return (
    <div className="file-drop" aria-hidden>
      <div>
        <strong>Drop a score to open it</strong>
        <span>MusicXML, MXL, MEI, ABC or MIDI. The file is read here and not uploaded.</span>
      </div>
    </div>
  )
}
