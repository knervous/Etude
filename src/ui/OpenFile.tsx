import { useEffect, useRef, useState, type ReactNode } from 'react'
import { droppedFiles, type Picked } from '../score/gather'
import { extensionOf, SCORE_EXTENSIONS } from '../score/scoreFile'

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
        title="Open a MusicXML, MXL, MEI, ABC, or MIDI file. It stays on this device.">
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
 * A file dropped anywhere on the page opens. Several files, a folder or a zip go to the player's files instead,
 * when `onMany` takes them. While not enabled a drop is ignored, but the browser still does not leave the page to
 * show the file.
 */
export function FileDrop({ onFile, onMany, enabled = true }: {
  onFile: (file: File) => void
  onMany?: (picked: Picked[]) => void
  enabled?: boolean
}) {
  const [over, setOver] = useState(false)
  const handler = useRef(onFile)
  const many = useRef(onMany)
  useEffect(() => {
    handler.current = onFile
    many.current = onMany
  }, [onFile, onMany])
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
      const data = e.dataTransfer
      if (!data || !enabled) return
      const files = [...data.files]
      // Entries are only readable during the drop itself, so the folder check and the reading start here.
      const folder = [...data.items].some((item) => item.webkitGetAsEntry?.()?.isDirectory)
      const take = many.current
      if (take && (folder || files.length > 1 || (files[0] && extensionOf(files[0].name) === '.zip'))) {
        void droppedFiles(data).then(take)
        return
      }
      if (files[0]) handler.current(files[0])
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
        <strong>{onMany ? 'Drop scores, a folder, or a zip' : 'Drop your score here'}</strong>
        <span>{onMany
          ? 'One score opens. More, a folder, or a zip go to your files. They stay on this device.'
          : 'MusicXML, MXL, MEI, ABC, or MIDI. Your file stays on this device.'}</span>
      </div>
    </div>
  )
}
