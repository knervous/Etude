import { DAILY_PRACTICE_MINUTES, learningPaths, PRACTICE_TARGET, stepComplete, type LearningPath, type LearningStep } from '../learningPaths'
import type { DayLog, PieceProgress } from '../progress/store'
import type { PieceEntry } from '../session'

interface PathCardsProps {
  progress: Record<string, PieceProgress>
  onChoose: (id: string) => void
  disabled?: boolean
}

export function PathCards({ progress, onChoose, disabled }: PathCardsProps) {
  return (
    <div className="learning-grid">
      {learningPaths.map((path) => {
        const complete = path.steps.filter((step) => stepComplete(step, progress[step.id])).length
        return (
          <button key={path.id} className="learning-card" disabled={disabled} onClick={() => onChoose(path.id)}>
            <strong>{path.title}</strong>
            <span>{path.description}</span>
            <span className="learning-card-status">{complete} of {path.steps.length} complete <span aria-hidden="true">→</span></span>
            <progress aria-label={path.title + ' progress'} value={complete} max={path.steps.length} />
          </button>
        )
      })}
    </div>
  )
}

export function PracticeRoutine({ today }: { today?: DayLog[string] }) {
  const minutes = Math.floor((today?.ms ?? 0) / 60_000)
  const goals = [
    { title: 'Practice for five minutes', current: minutes, target: DAILY_PRACTICE_MINUTES, unit: ' min' },
    { title: 'Play a piece from start to finish', current: today?.fullPasses ?? 0, target: 1, unit: '' },
    { title: 'Reach ' + PRACTICE_TARGET + '% accuracy on a full piece', current: today?.targetPasses ?? 0, target: 1, unit: '' },
  ]
  return (
    <section className="learning-routine" aria-labelledby="routine-title">
      <h3 id="routine-title">Today’s practice</h3>
      <ul>
        {goals.map(({ title, current, target, unit }) => (
          <li key={title}>
            <span className={current >= target ? 'goal-mark met' : 'goal-mark'} aria-hidden="true">{current >= target ? '✓' : '○'}</span>
            <span>{title}</span>
            <strong>{current >= target ? 'Done' : Math.min(current, target) + '/' + target + unit}</strong>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function PathDetail({ path, catalogue, progress, onBack, onPractice, onListen }: {
  path: LearningPath
  catalogue: Map<string, PieceEntry>
  progress: Record<string, PieceProgress>
  onBack: () => void
  onPractice: (piece: PieceEntry, step: LearningStep) => void
  onListen: (piece: PieceEntry) => void
}) {
  const complete = path.steps.filter((step) => stepComplete(step, progress[step.id])).length
  const next = path.steps.find((step) => !stepComplete(step, progress[step.id]) && catalogue.has(step.id))
  const nextPiece = next && catalogue.get(next.id)
  return (
    <section className="learning-detail" aria-labelledby="path-title">
      <button className="learning-back" onClick={onBack}>‹ All learning paths</button>
      <div className="learning-detail-heading">
        <div>
          <h2 id="path-title">{path.title}</h2>
          <p>{path.description}</p>
        </div>
        <span>{complete} of {path.steps.length} complete</span>
      </div>
      <p className="path-target">To complete a step, play the whole piece in the listed mode and score at least {PRACTICE_TARGET}%. Use both hands for two-staff scores.</p>
      {next && nextPiece && (
        <div className="learning-next">
          <button className="chip on" onClick={() => onPractice(nextPiece, next)}>Practice {next.title}</button>
          <button className="chip" onClick={() => onListen(nextPiece)}>Listen first</button>
        </div>
      )}
      <ol className="learning-steps">
        {path.steps.map((step) => {
          const piece = catalogue.get(step.id)
          const best = progress[step.id]?.wholeScoreBest?.[step.mode]
          const done = stepComplete(step, progress[step.id])
          return (
            <li key={step.id} className={next?.id === step.id ? 'next-step' : undefined}>
              <button disabled={!piece} onClick={() => piece && onPractice(piece, step)}>
                <span><strong>{piece?.title ?? step.title}</strong><small>{step.focus}</small></span>
                <span className="learning-step-score">
                  <small>{step.mode === 'wait' ? 'Wait' : 'Play'} · {Math.round(step.tempo * 100)}% tempo</small>
                  <span>{!piece ? 'Unavailable' : done ? '✓ ' + best + '%' : best === undefined ? 'Start' : 'Best ' + best + '%'}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
      <div className="path-routine">
        <h3>Practice routine</h3>
        <ol>{path.routine.map((step) => <li key={step}>{step}</li>)}</ol>
      </div>
    </section>
  )
}
