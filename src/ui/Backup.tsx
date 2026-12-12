import { useRef, useState } from 'react'
import { backupFileName, collect, mergeInto, readBackup, replaceWith, summarize, type Backup, type BackupSummary } from '../progress/backup'
import type { Session } from '../session'

const describe = (s: BackupSummary) =>
  `${s.pieces} ${s.pieces === 1 ? 'piece' : 'pieces'}, ${s.passes} ${s.passes === 1 ? 'run' : 'runs'}, ${s.days} practice ${s.days === 1 ? 'day' : 'days'}${s.hasSettings ? ', settings' : ''}`

/**
 * Settings → Your data: save everything Étude keeps in this browser to a file, and load it on another
 * computer, either merged with what is there or in its place.
 */
export function BackupSection({ session }: { session: Session }) {
  const file = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<{ backup: Backup; name: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const exportData = () => {
    session.flushPractice()
    const backup = collect(localStorage)
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 1)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = backupFileName()
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setError(null)
    setDone(`Downloaded ${a.download}`)
  }

  const choose = async (f: File | undefined) => {
    setError(null)
    setDone(null)
    setPending(null)
    if (!f) return
    const read = readBackup(await f.text())
    if ('error' in read) setError(read.error)
    else setPending({ backup: read.backup, name: f.name })
  }

  const apply = (how: 'merge' | 'replace') => {
    if (!pending) return
    // Stop this page saving anything on its way out, or it would write the old data back.
    session.freezeStorage()
    try {
      if (how === 'merge') mergeInto(localStorage, pending.backup)
      else replaceWith(localStorage, pending.backup)
    } catch (e) {
      setError(`Could not save the imported data: ${(e as Error).message}`)
      return
    }
    setDone('Reloading with your imported data…')
    setTimeout(() => location.reload(), 400)
  }

  const here = summarize(collect(localStorage).data)
  const incoming = pending && summarize(pending.backup.data, pending.backup.exportedAt)
  return (
    <section className="backup">
      <h4>Your data</h4>
      <p className="muted small">Export a backup to take your practice history and settings to another device. This browser has {describe(here)}.</p>
      <div className="backup-actions">
        <button type="button" className="small-button" onClick={exportData}>Export backup</button>
        <button type="button" className="small-button" onClick={() => file.current?.click()}>Import backup…</button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => {
          void choose(e.target.files?.[0])
          e.target.value = ''
        }} />
      </div>
      {pending && incoming && (
        <div className="backup-confirm" role="group" aria-label="Import backup">
          <p>
            <b>{pending.name}</b>
            {incoming.exportedAt && <> · saved {incoming.exportedAt.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</>}
            <br />
            <span className="muted small">{describe(incoming)}</span>
          </p>
          <div className="backup-actions">
            <button type="button" className="small-button primary" onClick={() => apply('merge')}>
              Merge progress
            </button>
            <button type="button" className="small-button" onClick={() => apply('replace')} title="Replace this browser's progress and settings with the backup">
              Replace data
            </button>
            <button type="button" className="link" onClick={() => setPending(null)}>Cancel</button>
          </div>
          <p className="muted small">Merge adds the backup’s practice history and keeps your current settings. Replace data overwrites both history and settings.</p>
        </div>
      )}
      {error && <p className="backup-error" role="alert">{error}</p>}
      {done && <p className="backup-done" role="status">{done}</p>}
    </section>
  )
}
