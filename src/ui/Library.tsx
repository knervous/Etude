import { useMemo, useState } from 'react'
import type { PieceEntry } from '../session'

type Sort = 'difficulty' | 'composer' | 'title'

export function Library(props: { pieces: PieceEntry[]; currentId?: string; onPick: (p: PieceEntry) => void; onClose: () => void }) {
  const { pieces, currentId, onPick, onClose } = props
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('all')
  const [sort, setSort] = useState<Sort>('difficulty')
  const sources = useMemo(() => [...new Set(pieces.map((p) => p.source))].sort(), [pieces])

  const shown = useMemo(() => {
    const words = query.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/\s+/).filter(Boolean)
    const list = pieces.filter((p) => {
      if (source !== 'all' && p.source !== source) return false
      if (!words.length) return true
      const hay = `${p.title} ${p.composer} ${p.collection ?? ''}`.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
      return words.every((w) => hay.includes(w))
    })
    const by = {
      difficulty: (a: PieceEntry, b: PieceEntry) => (a.difficulty ?? 9) - (b.difficulty ?? 9) || a.title.localeCompare(b.title),
      composer: (a: PieceEntry, b: PieceEntry) => a.composer.localeCompare(b.composer) || a.title.localeCompare(b.title),
      title: (a: PieceEntry, b: PieceEntry) => a.title.localeCompare(b.title),
    }[sort]
    return list.sort(by)
  }, [pieces, query, source, sort])

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="library" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Library">
        <header>
          <input
            autoFocus
            type="search"
            placeholder="Search title, composer or collection"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && shown[0]) onPick(shown[0])
              if (e.key === 'Escape') onClose()
            }}
          />
          <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
            <option value="all">All sources</option>
            {sources.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
            <option value="difficulty">Easiest first</option>
            <option value="composer">Composer</option>
            <option value="title">Title</option>
          </select>
          <span className="count">{shown.length.toLocaleString()} pieces</span>
          <button className="icon" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <ul>
          {shown.slice(0, 600).map((p) => (
            <li key={p.id} className={p.id === currentId ? 'current' : ''} onClick={() => onPick(p)}>
              <span className="title">{p.title}</span>
              <span className="composer">
                {p.composer}
                {p.collection ? <em> · {p.collection}</em> : null}
              </span>
              <span className="difficulty" title={p.difficulty ? `Difficulty ${p.difficulty} of 5` : 'Not rated'}>
                {p.difficulty ? '●'.repeat(p.difficulty) + '○'.repeat(5 - p.difficulty) : ''}
              </span>
              <span className="source">{p.source.replace(/ (catalogue|Corpus)$/, '')}</span>
            </li>
          ))}
          {shown.length > 600 && <li className="more">Showing 600 of {shown.length}. Search to narrow down.</li>}
        </ul>
      </div>
    </div>
  )
}
