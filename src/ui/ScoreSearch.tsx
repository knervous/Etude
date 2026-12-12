import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { dayKey, type PieceProgress } from '../progress/store'
import type { RecentPiece } from '../recent'
import type { PieceEntry } from '../session'
import {
  ERAS, FACETS, NO_FILTERS, SOLO, VOICE, hasFilters, indexCatalog, search,
  type CatalogEntry, type Facet, type Filters, type Indexed, type Sort,
} from '../library/catalog'
import { recommend } from '../library/recommend'
import { readSearch, withSearch, writeSearch } from '../library/searchStore'
import { CloseIcon } from './icons'
import './scoreSearch.css'

const PAGE = 120

const FACET_NAMES: Record<Facet, string> = {
  scoring: 'Played by', composer: 'Composer', era: 'Era', form: 'Form', level: 'Level', source: 'Source',
}

const SORT_NAMES: Record<Sort, string> = {
  relevance: 'Best match', composer: 'Composer', title: 'Title', level: 'Easiest first', period: 'Oldest first', recent: 'Recently played',
}

const levelName = (v: number) => (v ? `Level ${v}` : 'Not rated')
const dots = (n: number) => '●'.repeat(n) + '○'.repeat(5 - n)
const typing = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
}

/**
 * Finding a score: search across title, composer, set and form, filters with counts, sorting, suggestions
 * from what the player has opened, and remembered searches. Used as its own page and inside the studio.
 */
export function ScoreSearch(props: {
  /** Library scores only: technique exercises live with practice. */
  pieces: readonly CatalogEntry[]
  progress: Record<string, PieceProgress>
  recent: readonly RecentPiece[]
  currentId?: string
  loading?: boolean
  error?: string
  variant: 'page' | 'panel'
  autoFocus?: boolean
  onPick: (piece: PieceEntry) => void
  /** Escape in an empty search box. */
  onClose?: () => void
}) {
  const { pieces, progress, recent, currentId, loading, error, variant, onPick, onClose } = props
  const [memory, setMemory] = useState(readSearch)
  const [query, setQuery] = useState('')
  const deferred = useDeferredValue(query)
  // How many rows are shown, for this search: a new search starts again at the top.
  const [page, setPage] = useState({ search: '', rows: PAGE })
  const [drawer, setDrawer] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const more = useRef<HTMLLIElement>(null)
  const { filters, sort, history } = memory

  useEffect(() => writeSearch(memory), [memory])

  const index = useMemo(() => indexCatalog(pieces), [pieces])
  const result = useMemo(
    () => search(index, deferred, filters, sort, (id) => progress[id]?.lastPlayed ?? 0),
    [index, deferred, filters, sort, progress],
  )
  const browsing = !deferred.trim() && !hasFilters(filters)
  const [today] = useState(() => dayKey(Date.now()))
  const shelves = useMemo(() => (browsing ? recommend(index, progress, recent, today) : []), [browsing, index, progress, recent, today])

  const searchKey = JSON.stringify([deferred, filters, sort])
  const shown = page.search === searchKey ? page.rows : PAGE
  const showMore = () => setPage({ search: searchKey, rows: shown + PAGE })

  // More rows as the end of the list scrolls into view.
  useEffect(() => {
    const end = more.current
    if (!end) return
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) showMore()
    }, { rootMargin: '600px' })
    seen.observe(end)
    return () => seen.disconnect()
  })

  // "/" finds a score from anywhere on the page.
  useEffect(() => {
    if (variant !== 'page') return
    const key = (e: KeyboardEvent) => {
      if (e.key === '/' && !typing(e) && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        input.current?.focus()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [variant])

  const setFilters = (next: Filters) => setMemory((m) => ({ ...m, filters: next }))
  const toggle = (facet: Facet, value: string | number) => {
    const list = filters[facet] as Array<string | number>
    setFilters({ ...filters, [facet]: list.includes(value) ? list.filter((v) => v !== value) : [...list, value] })
  }
  const only = (facet: Facet, value: string | number) => {
    setQuery('')
    setFilters({ ...NO_FILTERS, [facet]: [value] })
  }
  const remember = (q: string) => {
    if (q.trim()) setMemory((m) => ({ ...m, history: withSearch(m.history, q) }))
  }
  const pick = (item: Indexed) => {
    remember(query)
    onPick(item.piece)
  }
  const sortValue: Sort = sort === 'relevance' && !deferred.trim() ? 'composer' : sort
  const activeCount = FACETS.reduce((n, f) => n + filters[f].length, 0)

  return (
    <div className={`score-search ${variant}`}>
      <div className="score-search-bar">
        <input
          ref={input}
          type="search"
          autoFocus={props.autoFocus}
          aria-label="Search scores"
          placeholder="Search by title, composer, or work number"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && result.items[0]) pick(result.items[0])
            else if (e.key === 'Enter') remember(query)
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              list.current?.querySelector<HTMLButtonElement>('button.score-row')?.focus()
            } else if (e.key === 'Escape') {
              if (query) {
                e.stopPropagation()
                setQuery('')
              } else onClose?.()
            }
          }}
        />
        <button className={`chip filters-button ${activeCount ? 'on' : ''}`} onClick={() => setDrawer((d) => !d)} aria-expanded={drawer}>
          Filters{activeCount ? ` (${activeCount})` : ''}
        </button>
        <label className="score-sort">
          <span>Sort</span>
          <select value={sortValue} onChange={(e) => setMemory((m) => ({ ...m, sort: e.target.value as Sort }))}>
            {(Object.keys(SORT_NAMES) as Sort[]).filter((s) => s !== 'relevance' || deferred.trim()).map((s) => (
              <option key={s} value={s}>{SORT_NAMES[s]}</option>
            ))}
          </select>
        </label>
      </div>

      {!query && history.length > 0 && (
        <div className="search-history" aria-label="Recent searches">
          <span>Recent searches</span>
          {history.map((q) => (
            <span key={q} className="history-chip">
              <button onClick={() => { setQuery(q); remember(q); input.current?.focus() }}>{q}</button>
              <button className="forget" aria-label={`Remove "${q}" from recent searches`} onClick={() => setMemory((m) => ({ ...m, history: m.history.filter((h) => h !== q) }))}>
                <CloseIcon />
              </button>
            </span>
          ))}
          <button className="link" onClick={() => setMemory((m) => ({ ...m, history: [] }))}>Clear</button>
        </div>
      )}

      <div className="score-search-body">
        <aside className={`facets ${drawer ? 'open' : ''}`} aria-label="Filters">
          {FACETS.map((facet) => (
            <FacetList key={facet} facet={facet} counts={result.counts[facet]} chosen={filters[facet] as Array<string | number>}
              onToggle={(v) => toggle(facet, v)} />
          ))}
          {activeCount > 0 && <button className="chip clear-filters" onClick={() => setFilters({ ...NO_FILTERS })}>Clear all filters</button>}
        </aside>

        <main className="score-results">
          {activeCount > 0 && (
            <div className="active-filters" aria-label="Active filters">
              {FACETS.flatMap((facet) => (filters[facet] as Array<string | number>).map((v) => (
                <button key={`${facet}:${v}`} className="filter-chip" onClick={() => toggle(facet, v)} aria-label={`Remove ${facet === 'level' ? levelName(v as number) : v}`}>
                  {facet === 'level' ? levelName(v as number) : v} <CloseIcon />
                </button>
              )))}
              <button className="link" onClick={() => setFilters({ ...NO_FILTERS })}>Clear all</button>
            </div>
          )}

          {loading && <p className="score-count" role="status">Loading scores…</p>}
          {error && <p className="score-error" role="alert">{error}</p>}

          {browsing && !loading && !error && (
            <Browse index={index} shelves={shelves} progress={progress} currentId={currentId} onPick={pick} onOnly={only} />
          )}

          {!loading && !error && (
            <>
              <h2 className="score-count" role="status">
                {browsing ? 'All scores' : result.items.length ? 'Scores' : 'No matching scores'}
                <small>{result.items.length.toLocaleString()}</small>
              </h2>
              {!result.items.length && (
                <p className="no-results">
                  {result.suggestion && <>Did you mean <button className="link" onClick={() => setQuery(result.suggestion!)}>{result.suggestion}</button>? </>}
                  {activeCount > 0 && <button className="link" onClick={() => setFilters({ ...NO_FILTERS })}>Clear filters</button>}
                  {!result.suggestion && activeCount === 0 && 'Try a different title, composer, or work number.'}
                </p>
              )}
              <ul className="score-list" ref={list} aria-label="Scores">
                {result.items.slice(0, shown).map((item) => (
                  <ScoreRow key={item.piece.id} item={item} progress={progress[item.piece.id]} current={item.piece.id === currentId}
                    onPick={() => pick(item)}
                    onKeyDown={(e) => {
                      const row = e.currentTarget.closest('li')
                      if (e.key === 'ArrowDown') (row?.nextElementSibling?.querySelector('button') as HTMLElement | null)?.focus()
                      else if (e.key === 'ArrowUp') {
                        const prev = row?.previousElementSibling?.querySelector('button') as HTMLElement | null
                        if (prev) prev.focus()
                        else input.current?.focus()
                      } else return
                      e.preventDefault()
                    }} />
                ))}
                {shown < result.items.length && (
                  <li ref={more} className="more">
                    <button className="link" onClick={showMore}>
                      Show more ({(result.items.length - shown).toLocaleString()} left)
                    </button>
                  </li>
                )}
              </ul>
            </>
          )}
        </main>
      </div>
    </div>
  )
}

function FacetList({ facet, counts, chosen, onToggle }: {
  facet: Facet
  counts: Map<string | number, number>
  chosen: Array<string | number>
  onToggle: (value: string | number) => void
}) {
  const [all, setAll] = useState(false)
  const [filter, setFilter] = useState('')
  const values = useMemo(() => {
    const vs = [...new Set([...counts.keys(), ...chosen])]
    if (facet === 'era') return vs.sort((a, b) => ERAS.indexOf(a as never) - ERAS.indexOf(b as never))
    if (facet === 'level') return vs.sort((a, b) => ((a as number) || 9) - ((b as number) || 9))
    if (facet === 'scoring') return vs.sort((a, b) => [SOLO, VOICE].indexOf(a as string) - [SOLO, VOICE].indexOf(b as string))
    return vs.sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || String(a).localeCompare(String(b)))
  }, [counts, chosen, facet])
  if (values.length < 2 && !chosen.length) return null
  const long = values.length > 10
  const folded = filter.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  const matching = filter
    ? values.filter((v) => String(v).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').includes(folded))
    : values
  const visible = all || filter ? matching : [...chosen.filter((v) => !values.slice(0, 8).includes(v)), ...values.slice(0, 8)]
  return (
    <fieldset className="facet">
      <legend>{FACET_NAMES[facet]}</legend>
      {long && all && (
        <input className="facet-filter" type="search" placeholder={`Find a ${FACET_NAMES[facet].toLowerCase()}`} aria-label={`Find a ${FACET_NAMES[facet].toLowerCase()}`}
          value={filter} onChange={(e) => setFilter(e.target.value)} />
      )}
      <div className="facet-values">
        {visible.map((v) => (
          <label key={String(v)} className={chosen.includes(v) ? 'on' : ''}>
            <input type="checkbox" checked={chosen.includes(v)} onChange={() => onToggle(v)} />
            <span className="name">{facet === 'level' ? (v ? <span className="difficulty" aria-label={levelName(v as number)}>{dots(v as number)}</span> : 'Not rated') : v}</span>
            <span className="n">{(counts.get(v) ?? 0).toLocaleString()}</span>
          </label>
        ))}
      </div>
      {long && (
        <button className="link" onClick={() => { setAll((a) => !a); setFilter('') }}>
          {all ? 'Show fewer' : `Show all ${values.length.toLocaleString()}`}
        </button>
      )}
    </fieldset>
  )
}

function ScoreRow({ item, progress, current, onPick, onKeyDown }: {
  item: Indexed
  progress?: PieceProgress
  current: boolean
  onPick: () => void
  onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => void
}) {
  const p = item.piece
  return (
    <li className={current ? 'current' : ''}>
      <button className="score-row" onClick={onPick} onKeyDown={onKeyDown}>
        <span className="title">{p.title}</span>
        <span className="composer">
          {item.composer}
          {p.collection ? <em> · {p.collection}</em> : null}
        </span>
        <span className="tags">
          {item.form && <span className="tag">{item.form}</span>}
          {item.scoring === VOICE && <span className="tag voice">Voice</span>}
          {item.era && item.era !== 'Traditional' && <span className="tag era">{item.era}</span>}
        </span>
        <span className="best">{progress ? (progress.best !== null ? `${progress.best}%` : 'started') : ''}</span>
        <span className="difficulty" title={item.level ? `Difficulty ${item.level} of 5` : 'Not rated'}>{item.level ? dots(item.level) : ''}</span>
      </button>
    </li>
  )
}

function tally(index: readonly Indexed[], key: (item: Indexed) => string | null): Map<string, number> {
  const m = new Map<string, number>()
  for (const item of index) {
    const k = key(item)
    if (k) m.set(k, (m.get(k) ?? 0) + 1)
  }
  return m
}

/** The front page: suggestions, then ways in by composer, form and era. */
function Browse({ index, shelves, progress, currentId, onPick, onOnly }: {
  index: readonly Indexed[]
  shelves: ReturnType<typeof recommend>
  progress: Record<string, PieceProgress>
  currentId?: string
  onPick: (item: Indexed) => void
  onOnly: (facet: Facet, value: string | number) => void
}) {
  const composers = useMemo(() => {
    const solo = tally(index, (item) => (item.scoring === SOLO && item.era !== 'Traditional' ? item.composer : null))
    const eras = new Map(index.map((item) => [item.composer, item.era]))
    return [...solo].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([name, n]) => ({ name, n, era: eras.get(name) }))
  }, [index])
  const forms = useMemo(() => [...tally(index, (item) => item.form)].sort((a, b) => b[1] - a[1]).slice(0, 16), [index])
  const eras = useMemo(() => {
    const m = tally(index, (item) => item.era)
    return ERAS.filter((e) => m.has(e)).map((e) => [e, m.get(e)!] as const)
  }, [index])

  return (
    <div className="browse">
      {shelves.map((shelf) => (
        <section key={shelf.id} className="shelf" aria-labelledby={`shelf-${shelf.id}`}>
          <h3 id={`shelf-${shelf.id}`}>{shelf.title}{shelf.note && <small>{shelf.note}</small>}</h3>
          <div className="shelf-cards">
            {shelf.items.map((item) => {
              const pr = progress[item.piece.id]
              return (
                <button key={item.piece.id} className={`score-card ${item.piece.id === currentId ? 'current' : ''}`} onClick={() => onPick(item)}>
                  <strong>{item.piece.title}</strong>
                  <small>{item.composer}</small>
                  <span className="meta">
                    {item.form && <span className="tag">{item.form}</span>}
                    {item.level ? <span className="difficulty" title={`Difficulty ${item.level} of 5`}>{dots(item.level)}</span> : null}
                    {pr?.best != null && <b>{pr.best}%</b>}
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      ))}

      {composers.length > 0 && (
        <section className="shelf" aria-labelledby="browse-composers">
          <h3 id="browse-composers">Composers <small>solo piano</small></h3>
          <div className="composer-tiles">
            {composers.map((c) => (
              <button key={c.name} className="composer-tile" onClick={() => onOnly('composer', c.name)}>
                <strong>{c.name}</strong>
                <small>{c.era ?? ''}{c.era ? ' · ' : ''}{c.n.toLocaleString()} {c.n === 1 ? 'piece' : 'pieces'}</small>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="shelf ways-in">
        {forms.length > 0 && (
          <div>
            <h3>Forms</h3>
            <div className="way-chips">
              {forms.map(([form, n]) => <button key={form} className="chip" onClick={() => onOnly('form', form)}>{form} <small>{n.toLocaleString()}</small></button>)}
            </div>
          </div>
        )}
        {eras.length > 0 && (
          <div>
            <h3>Eras</h3>
            <div className="way-chips">
              {eras.map(([era, n]) => <button key={era} className="chip" onClick={() => onOnly('era', era)}>{era} <small>{n.toLocaleString()}</small></button>)}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
