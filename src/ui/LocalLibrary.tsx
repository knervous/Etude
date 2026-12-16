import { useEffect, useMemo, useRef, useState } from 'react'
import { readRecent, timeAgo } from '../recent'
import { fileEvents, forgetFiles, keptFiles, nameAs, placeOf, type KeptFile, type Place } from '../score/fileStore'
import { addToLibrary, pickedFolder, type Picked } from '../score/gather'
import { fileTitle, localPiece, SCORE_EXTENSIONS } from '../score/scoreFile'
import type { PieceEntry } from '../session'

/** Rows shown before Show all: a big zip can bring hundreds. */
const SHOWN = 300
const plural = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`

/**
 * The player's own scores: everything they opened and everything they added, kept in this browser. Add files, a
 * folder or a zip; search; open one; remove what they no longer want.
 */
export function LocalLibrary({ currentId, onPick, adding }: {
  currentId?: string
  onPick: (piece: PieceEntry) => void
  /** Files dropped on the page to add as the list opens. */
  adding?: readonly Picked[] | null
}) {
  const [files, setFiles] = useState<KeptFile[] | null>(null)
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('')
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const folderPicker = useRef<HTMLInputElement>(null)
  const [recent] = useState(readRecent)
  const [now] = useState(() => Date.now())

  useEffect(() => {
    let live = true
    const load = () => void keptFiles().then((kept) => live && setFiles([...kept.values()]))
    load()
    fileEvents.addEventListener('change', load)
    return () => {
      live = false
      fileEvents.removeEventListener('change', load)
    }
  }, [])

  const add = async (picked: readonly Picked[]) => {
    if (!picked.length) return
    setNotice(null)
    setBusy('Looking for scores…')
    try {
      setNotice(await addToLibrary(picked, setBusy))
    } catch {
      setNotice('This browser’s storage refused the files. Free up some space and try again.')
    }
    setBusy(null)
  }
  const started = useRef(false)
  useEffect(() => {
    if (!adding?.length || started.current) return
    started.current = true
    void add(adding)
  }, [adding])

  const titles = useMemo(() => new Map(recent.map((r) => [r.id, r.title])), [recent])
  const titleOf = (f: KeptFile) => titles.get(f.id) || fileTitle(f.name)
  const sources = useMemo(() => [...new Set((files ?? []).map((f) => f.from).filter((f): f is string => !!f))].sort(), [files])
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return (files ?? [])
      .filter((f) => (source === '' ? true : source === '\u0001opened' ? f.opened !== null : f.from === source))
      .filter((f) => {
        if (!words.length) return true
        const text = `${titles.get(f.id) ?? ''} ${f.name} ${f.path} ${f.from ?? ''} ${f.also.map(placeOf).join(' ')}`.toLowerCase()
        return words.every((w) => text.includes(w))
      })
      // The ones opened lately first, the rest by where they are.
      .sort((a, b) => (b.opened ?? 0) - (a.opened ?? 0) || `${a.from ?? ''}/${a.path}`.localeCompare(`${b.from ?? ''}/${b.path}`, undefined, { numeric: true }))
  }, [files, query, source, titles])

  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  /**
   * A row's title and the line under it. A file found under several names shows the one the search matched (or
   * its first), its folder, and the other names: the first two, then how many more.
   */
  const label = (f: KeptFile): { title: string; where: string; place: Place } => {
    const names = [f, ...f.also].map((p) => ({ at: { from: p.from, path: p.path }, place: placeOf(p), title: fileTitle(p.path.split('/').pop() ?? p.path) }))
    const shown = (words.length && names.find((n) => words.every((w) => n.title.toLowerCase().includes(w)))) || names[0]
    const title = shown === names[0] ? titleOf(f) : shown.title
    const folder = shown.place.includes('/') ? shown.place.slice(0, shown.place.lastIndexOf('/')) : ''
    const others = names.filter((n) => n !== shown).map((n) => n.title)
    const also = others.length ? `also ${others.slice(0, 2).join(', ')}${others.length > 2 ? ` and ${others.length - 2} more` : ''}` : ''
    return { title, where: [folder, also].filter(Boolean).join(' · '), place: shown.at }
  }
  const open = async (f: KeptFile) => {
    const { title, place } = label(f)
    await nameAs(f.id, place)
    onPick({ ...localPiece(f.id, place.path.split('/').pop() ?? f.name), title })
  }
  const remove = (ids: string[]) => {
    setNotice(null)
    void forgetFiles(ids).catch(() => setNotice('Couldn’t remove that from this browser’s storage.'))
  }

  return (
    <div className="local-library">
      <div className="local-tools">
        <input type="search" value={query} placeholder="Search your files" aria-label="Search your files" onChange={(e) => setQuery(e.target.value)} />
        <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Show files from">
          <option value="">All files</option>
          <option value={'\u0001opened'}>Opened</option>
          {sources.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button type="button" className="chip" disabled={busy !== null} onClick={() => filePicker.current?.click()}
          title="Add score files, or zips of them. They stay on this device.">
          Add files…
        </button>
        <button type="button" className="chip" disabled={busy !== null} onClick={() => folderPicker.current?.click()}
          title="Add every score in a folder and the folders inside it. They stay on this device.">
          Add folder…
        </button>
        <input ref={filePicker} type="file" multiple hidden accept={[...SCORE_EXTENSIONS, '.zip'].join(',')} aria-label="Score files or zips"
          onChange={(e) => {
            const picked = [...(e.currentTarget.files ?? [])].map((file) => ({ file }))
            e.currentTarget.value = ''
            void add(picked)
          }} />
        <input ref={folderPicker} type="file" hidden aria-label="Folder of scores" {...{ webkitdirectory: '' }}
          onChange={(e) => {
            const picked = pickedFolder(e.currentTarget.files ?? [])
            e.currentTarget.value = ''
            void add(picked)
          }} />
      </div>
      {(busy || notice) && <p className="count" role="status">{busy ?? notice}</p>}
      {files && !files.length && !busy && (
        <p className="local-empty">
          Scores you open from your computer show up here, kept in this browser. Add files, a folder, or a zip, or drop them on the page.
        </p>
      )}
      {files && files.length > 0 && (
        <p className="count">
          {shown.length === files.length ? plural(files.length, 'score') : `${shown.length.toLocaleString()} of ${plural(files.length, 'score')}`}
          {source && source !== '\u0001opened' && (
            <button type="button" className="link" onClick={() => {
              remove((files ?? []).filter((f) => f.from === source).map((f) => f.id))
              setSource('')
            }}>Remove all from {source}</button>
          )}
        </p>
      )}
      <ul className="score-list local-list">
        {(all ? shown : shown.slice(0, SHOWN)).map((f) => {
          const { title, where } = label(f)
          return (
            <li key={f.id} className={f.id === currentId ? 'current' : ''}>
              <button className="score-row local-row" onClick={() => void open(f)} title={[f, ...f.also].map(placeOf).join('\n')}>
                <span className="title">{title}</span>
                <span className="composer">{where || 'Opened from your computer'}</span>
                <span className="when">{f.opened !== null ? `Opened ${timeAgo(f.opened, now)}` : `Added ${timeAgo(f.added, now)}`}</span>
              </button>
              <button type="button" className="icon-button local-remove" aria-label={`Remove ${title} from your files`} title="Remove from your files"
                onClick={() => remove([f.id])}>×</button>
            </li>
          )
        })}
      </ul>
      {!all && shown.length > SHOWN && (
        <button type="button" className="chip local-more" onClick={() => setAll(true)}>Show all {shown.length.toLocaleString()}</button>
      )}
    </div>
  )
}
