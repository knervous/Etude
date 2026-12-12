import { useMemo, useState } from 'react'
import { dayKey, median, type PieceProgress } from '../progress/store'
import { learningPaths } from '../learningPaths'
import type { PieceEntry, PracticeSetup, Session } from '../session'
import { CloseIcon, OpenFileIcon } from './icons'
import { PathCards, PathDetail, PracticeRoutine } from './LearningPaths'
import { TechniquePanel } from './Technique'
import { isTechnique, techniqueFor } from '../practice/technique'
import { OpenFileButton } from './OpenFile'

type Sort = 'difficulty' | 'composer' | 'title' | 'recent'
export interface PickOptions extends PracticeSetup {
  pathId?: string
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')

function ago(t: number, now: number): string {
  const days = Math.round((new Date(dayKey(now)).getTime() - new Date(dayKey(t)).getTime()) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  if (days < 30) return `${Math.round(days / 7)} wk ago`
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** A stable per-day shuffle: the same pieces all day, new ones tomorrow. */
function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

/**
 * Three unseen pieces at the player's reading level: the median difficulty of pieces they have
 * scored 80%+ on (1 to start), and one level above.
 */
function dailySet(pieces: PieceEntry[], progress: Record<string, PieceProgress>, today: string): { level: number; pieces: PieceEntry[] } {
  const mastered = pieces.filter((p) => p.difficulty && (progress[p.id]?.best ?? 0) >= 80).map((p) => p.difficulty!)
  const level = mastered.length ? Math.round(median(mastered)!) : 1
  const unseen = pieces.filter((p) => !progress[p.id] && p.difficulty !== null)
  let pool = unseen.filter((p) => p.difficulty! >= level && p.difficulty! <= level + 1)
  if (pool.length < 3) pool = unseen
  return { level, pieces: pool.map((p) => [hash(today + p.id), p] as const).sort((a, b) => a[0] - b[0]).slice(0, 3).map(([, p]) => p) }
}

function PracticeChart({ session, now }: { session: Session; now: number }) {
  const log = session.progress.dayLog()
  const [hover, setHover] = useState<number | null>(null)
  const days = Array.from({ length: 14 }, (_, i) => {
    const t = now - (13 - i) * 86_400_000
    const entry = log[dayKey(t)]
    return { t, min: Math.round((entry?.ms ?? 0) / 60_000), notes: entry?.notes ?? 0 }
  })
  const max = Math.max(10, ...days.map((d) => d.min))
  const label = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
  const today = days[days.length - 1]
  return (
    <figure className="practice-chart">
      <figcaption>Practice time over the last 14 days</figcaption>
      <div className="cols" onPointerLeave={() => setHover(null)}>
        {days.map((d, i) => (
          <div key={d.t} className={`col ${i === days.length - 1 ? 'today' : ''}`} onPointerEnter={() => setHover(i)} tabIndex={0}
            onFocus={() => setHover(i)} onBlur={() => setHover(null)} aria-label={`${label(d.t)}: ${d.min} minutes, ${d.notes} notes`}>
            <span className="bar" style={{ height: `${(d.min / max) * 100}%` }}>
              {i === days.length - 1 && d.min > 0 && <span className="cap">{d.min}</span>}
            </span>
          </div>
        ))}
        {hover !== null && (
          <div className="tip" style={{ left: `${((hover + 0.5) / days.length) * 100}%` }} role="tooltip">
            <b>{label(days[hover].t)}</b>
            {days[hover].min} min · {days[hover].notes.toLocaleString()} notes
          </div>
        )}
      </div>
      <div className="axis" aria-hidden>
        <span>{new Date(days[0].t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
        <span>today{today.min ? '' : ': 0 min'}</span>
      </div>
      <table className="sr-only">
        <caption>Practice per day</caption>
        <tbody>
          {days.map((d) => (
            <tr key={d.t}><th>{label(d.t)}</th><td>{d.min} min</td><td>{d.notes} notes</td></tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}

export function Library(props: {
  session: Session
  pieces: PieceEntry[]
  currentId?: string
  pathId: string | null
  onPath: (id: string | null) => void
  loading: boolean
  onPick: (p: PieceEntry, options?: PickOptions) => void
  /** A score from the player's own computer. */
  onFile: (file: File) => void
  onClose: () => void
}) {
  const { session, pieces, currentId, onPick, onFile, onClose, pathId, onPath, loading } = props
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('all')
  const [sort, setSort] = useState<Sort>('difficulty')
  const sources = useMemo(() => [...new Set(pieces.map((p) => p.source))].sort(), [pieces])
  const progress = session.progress.all()
  const byId = useMemo(() => new Map(pieces.map((p) => [p.id, p])), [pieces])
  // The time the library opened: day boundaries and "3 days ago" stay put while it is open.
  const [now] = useState(() => Date.now())

  const shown = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean)
    const list = pieces.filter((p) => {
      if (source !== 'all' && p.source !== source) return false
      if (!words.length) return true
      const hay = fold(`${p.title} ${p.composer} ${p.collection ?? ''}`)
      return words.every((w) => hay.includes(w))
    })
    const last = (p: PieceEntry) => progress[p.id]?.lastPlayed ?? 0
    const by = {
      difficulty: (a: PieceEntry, b: PieceEntry) => (a.difficulty ?? 9) - (b.difficulty ?? 9) || a.title.localeCompare(b.title),
      composer: (a: PieceEntry, b: PieceEntry) => a.composer.localeCompare(b.composer) || a.title.localeCompare(b.title),
      title: (a: PieceEntry, b: PieceEntry) => a.title.localeCompare(b.title),
      recent: (a: PieceEntry, b: PieceEntry) => last(b) - last(a) || a.title.localeCompare(b.title),
    }[sort]
    return list.sort(by)
  }, [pieces, query, source, sort, progress])

  const today = dayKey(now)
  // Library pieces only: a file of the player's own cannot be opened again without the file.
  // Any exercise played counts, listed in the library or built.
  const entryOf = (id: string) => byId.get(id) ?? (isTechnique(id) ? techniqueFor(id) : undefined)
  const recent = Object.entries(progress)
    .filter(([id]) => entryOf(id))
    .sort((a, b) => b[1].lastPlayed - a[1].lastPlayed)
    .slice(0, 4)
  const daily = useMemo(() => dailySet(pieces, progress, today), [pieces, progress, today])
  const log = session.progress.dayLog()
  const streak = session.progress.streak(now)
  const todayMin = Math.round((log[today]?.ms ?? 0) / 60_000)
  const weekMin = Math.round(
    Array.from({ length: 7 }, (_, i) => log[dayKey(now - i * 86_400_000)]?.ms ?? 0).reduce((a, b) => a + b, 0) / 60_000,
  )
  const home = !query
  const activePath = learningPaths.find((path) => path.id === pathId)

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="library" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Library">
        <header>
          <input
            autoFocus={!activePath}
            type="search"
            aria-label="Search scores"
            placeholder="Search by title, composer, or collection"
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
            <option value="recent">Recently played</option>
            <option value="composer">Composer</option>
            <option value="title">Title</option>
          </select>
          <OpenFileButton className="chip open-file" onFile={onFile}><OpenFileIcon /> Open a score</OpenFileButton>
          <button className="icon-button" onClick={onClose} aria-label="Close"><CloseIcon /></button>
        </header>
        <div className="library-body">
          {loading && <p className="count" role="status">Loading the score catalog…</p>}
          {home && (
            <section className="home">
              {activePath ? (
                <PathDetail path={activePath} catalogue={byId} progress={progress} onBack={() => onPath(null)}
                  onPractice={(piece, step) => onPick(piece, { pathId: activePath.id, mode: step.mode, tempo: step.tempo, wholePiece: true })}
                  onListen={(piece) => onPick(piece, { pathId: activePath.id, mode: 'listen', wholePiece: true })} />
              ) : (
                <section className="library-paths" aria-labelledby="library-paths-title">
                  <h2 id="library-paths-title">Learning paths</h2>
                  <PathCards progress={progress} onChoose={onPath} />
                </section>
              )}
              {!activePath && <TechniquePanel progress={progress} now={now} onPick={onPick} />}
              <PracticeRoutine today={log[today]} />
              <div className="kpis">
                <div className="kpi">
                  <b>{streak}</b>
                  <span>day streak</span>
                </div>
                <div className="kpi">
                  <b>{todayMin}<small> min</small></b>
                  <span>today</span>
                </div>
                <div className="kpi">
                  <b>{weekMin}<small> min</small></b>
                  <span>last 7 days</span>
                </div>
                <PracticeChart session={session} now={now} />
              </div>

              {recent.length > 0 && (
                <>
                  <h3>Continue</h3>
                  <div className="cards">
                    {recent.map(([id, pr]) => {
                      const p = entryOf(id)!
                      return (
                        <button key={id} className={`card ${id === currentId ? 'current' : ''}`} onClick={() => onPick(p)}>
                          <strong>{p.title}</strong>
                          <small>{p.composer}</small>
                          <span className="meta">
                            {pr.best !== null ? <b>Best {pr.best}%</b> : <b>No completed run</b>}
                            <span>{pr.passes.length} {pr.passes.length === 1 ? 'run' : 'runs'} · {ago(pr.lastPlayed, now)}</span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </>
              )}

              {daily.pieces.length > 0 && (
                <>
                  <h3>
                    Today's sight-reading <small>Level {daily.level} · Read each piece once in Play mode and keep going if you miss a note.</small>
                  </h3>
                  <div className="cards">
                    {daily.pieces.map((p) => (
                      <button key={p.id} className="card daily" onClick={() => onPick(p, { mode: 'play' })}>
                        <strong>{p.title}</strong>
                        <small>{p.composer}</small>
                        <span className="meta">
                          <span className="difficulty" title={`Difficulty ${p.difficulty} of 5`}>{'●'.repeat(p.difficulty ?? 0)}{'○'.repeat(5 - (p.difficulty ?? 0))}</span>
                          <span>Sight-read ▸</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <h3>All pieces <small>{shown.length.toLocaleString()}</small></h3>
            </section>
          )}
          {!home && <p className="count">{shown.length.toLocaleString()} pieces</p>}
          <ul className="piece-list">
            {shown.slice(0, 600).map((p) => {
              const pr = progress[p.id]
              return (
                <li key={p.id} className={p.id === currentId ? 'current' : ''}>
                  <button className="piece-row" onClick={() => onPick(p)}>
                    <span className="title">{p.title}</span>
                    <span className="composer">
                      {p.composer}
                      {p.collection ? <em> · {p.collection}</em> : null}
                    </span>
                    <span className="best">{pr ? (pr.best !== null ? `${pr.best}%` : 'started') : ''}</span>
                    <span className="difficulty" title={p.difficulty ? `Difficulty ${p.difficulty} of 5` : 'Not rated'}>
                      {p.difficulty ? '●'.repeat(p.difficulty) + '○'.repeat(5 - p.difficulty) : ''}
                    </span>
                    <span className="source">{p.source.replace(/ (catalogue|Corpus)$/, '')}</span>
                  </button>
                </li>
              )
            })}
            {shown.length > 600 && <li className="more">Showing 600 of {shown.length} scores. Narrow your search to see more specific results.</li>}
          </ul>
        </div>
      </div>
    </div>
  )
}
