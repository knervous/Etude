import { accuracyOf } from '../practice/engine'
import { barShort } from '../score/types'
import type { PedalReport } from '../practice/pedal'
import type { Session, Summary as SummaryData } from '../session'

const BIN = 25
const RANGE = 250

function TimingChart({ offsets, median }: { offsets: number[]; median: number | null }) {
  const bins = new Array((2 * RANGE) / BIN).fill(0)
  for (const o of offsets) {
    const i = Math.floor((Math.max(-RANGE, Math.min(RANGE - 1, o)) + RANGE) / BIN)
    bins[i]++
  }
  const max = Math.max(1, ...bins)
  const tendency =
    median === null ? '' : Math.abs(median) < 20 ? 'Right on the beat.' : `You tend to play ${Math.abs(median)} ms ${median < 0 ? 'early' : 'late'}.`
  return (
    <figure className="timing">
      <div className="bins" aria-hidden>
        {bins.map((n, i) => {
          const mid = -RANGE + i * BIN + BIN / 2
          const cls = Math.abs(mid) <= 90 ? 'good' : 'close'
          return <span key={i} className={cls} style={{ height: `${(100 * n) / max}%` }} />
        })}
        <i className="zero" />
      </div>
      <figcaption>
        <span>early</span>
        <b>{tendency}</b>
        <span>late</span>
      </figcaption>
    </figure>
  )
}

const MARK_NAME = { press: 'press', release: 'release', change: 'change' } as const

/** How the pedalling matched the marks: counts, how much of the marked pedal was held, and the marks to work on. */
function PedalSummary({ report, bar, label, onBar }: {
  report: PedalReport
  bar: (ms: number) => number
  label: (m: number) => string
  onBar: (m: number) => void
}) {
  const off = report.marks.filter((m) => m.result !== 'on-time')
  return (
    <div className="pedal-report">
      <h3>Pedal <small>not scored</small></h3>
      <p>
        <b>{report.onTime}</b> of {report.marks.length} marks on time
        {report.early > 0 && <> · {report.early} early</>}
        {report.late > 0 && <> · {report.late} late</>}
        {report.missed > 0 && <> · {report.missed} missed</>}
        {' · '}held through {Math.round(report.held * 100)}% of the marked pedal
        {report.blurred !== null && report.blurred > 0.05 && <> · down for {Math.round(report.blurred * 100)}% of the unpedalled passages</>}
      </p>
      {off.length > 0 && (
        <div className="cells">
          {off.slice(0, 12).map((m) => {
            const b = bar(m.ms)
            return (
              <button key={`${m.ms}-${m.kind}`} className={m.result === 'missed' ? 'bad' : 'close'} title={`Bar ${label(b)}: ${MARK_NAME[m.kind]} ${m.result}. Click to loop the bar.`}
                onClick={() => onBar(b)}>
                {label(b)} <small>{m.kind === 'change' ? 'change' : m.kind === 'press' ? 'Ped.' : '✱'} {m.result}</small>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function SummaryPanel({ session, data, onClose, onPath }: { session: Session; data: SummaryData; onClose: () => void; onPath?: () => void }) {
  const score = session.score
  const { stats, accuracy, previousBest } = data
  const close = stats.early + stats.late + stats.retry + stats.hinted
  const isBest = !data.loop && !data.partial && accuracy !== null && (previousBest === null || accuracy > previousBest)
  // Only bars this run reached: a partial run leaves the rest unplayed, not perfect.
  const bars = [...data.bars.entries()].filter(([, b]) => b.good + b.close + b.missed > 0).sort((a, b) => a[0] - b[0])
  const scored = bars.map(([m, b]) => [m, accuracyOf(b) ?? 100] as const)
  const worst = [...scored].sort((a, b) => a[1] - b[1])[0]
  const label = (m: number) => barShort(score?.measures[m], String(m + 1))
  const tempo = Math.round(data.tempo * 100)

  const again = () => {
    onClose()
    session.restart()
    session.play()
  }
  const loopWorst = () => {
    if (!worst || !score) return
    const last = score.measures.length - 1
    session.setLoop(Math.max(0, worst[0] - 1), Math.min(last, worst[0] + 1))
    onClose()
  }
  const changeTempo = (delta: number) => {
    session.setPrefs({ tempo: Math.max(0.2, Math.min(1.5, Math.round((session.prefs.tempo + delta) * 100) / 100)) })
    again()
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <section className="summary" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Results">
        <header>
          <div className="ring" style={{ ['--p' as string]: `${accuracy ?? 0}` }}>
            <b>{accuracy ?? '–'}<small>%</small></b>
          </div>
          <div className="headline">
            <h2>{isBest ? 'New personal best' : data.loop ? `Bars ${label(data.loop.from)}–${label(data.loop.to)}` : data.partial ? 'Your run so far' : 'Run-through complete'}</h2>
            <p>
              {data.part} · {data.mode === 'wait' ? 'Wait' : data.mode === 'play' ? 'Play along' : 'Listen'} · {tempo}% tempo
              {previousBest !== null && !data.loop && <> · best before {previousBest}%</>}
            </p>
            <ul className="counts">
              <li className="good">{stats.good} good</li>
              <li className="close">{close} close</li>
              <li className="missed">{stats.missed} missed</li>
              <li className="wrong">{stats.wrong} wrong</li>
            </ul>
          </div>
          <button className="icon close-x" onClick={onClose} aria-label="Close">✕</button>
        </header>

        {data.mode === 'play' && data.offsets.length > 3 && <TimingChart offsets={data.offsets} median={data.medianOffset} />}

        {data.pedal && data.pedal.marks.length > 0 && (
          <PedalSummary report={data.pedal} bar={(ms) => session.engine?.measureAt(ms) ?? 0} label={label} onBar={(m) => {
            session.setLoop(m, m)
            onClose()
          }} />
        )}

        {scored.length > 1 && (
          <div className="heat">
            <h3>By bar <small>click a bar to loop it</small></h3>
            <div className="cells">
              {scored.map(([m, acc]) => (
                <button
                  key={m}
                  className={acc >= 90 ? 'good' : acc >= 70 ? 'close' : 'bad'}
                  title={`Bar ${label(m)}: ${acc}%`}
                  onClick={() => {
                    session.setLoop(m, m)
                    onClose()
                  }}
                >
                  {label(m)}
                </button>
              ))}
            </div>
          </div>
        )}

        <footer>
          {onPath && <button className="primary" onClick={onPath} autoFocus>View learning path</button>}
          <button className={onPath ? undefined : 'primary'} onClick={again} autoFocus={!onPath}>Play again</button>
          {worst && worst[1] < 90 && <button onClick={loopWorst}>Loop bars {label(Math.max(0, worst[0] - 1))}–{label(Math.min((score?.measures.length ?? 1) - 1, worst[0] + 1))} (weakest)</button>}
          {accuracy !== null && accuracy >= 90 && tempo < 150 && <button onClick={() => changeTempo(0.05)}>Faster: {tempo + 5}%</button>}
          {accuracy !== null && accuracy < 70 && tempo > 20 && <button onClick={() => changeTempo(-0.1)}>Slower: {tempo - 10}%</button>}
        </footer>
      </section>
    </div>
  )
}
