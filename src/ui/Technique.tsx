import { useState } from 'react'
import { dayKey, type PieceProgress } from '../progress/store'
import {
  KINDS, MAJOR_KEYS, MINOR_KEYS, RHYTHMS, keyName, scaleOfTheDay, techniqueEntry, techniqueId,
  type Kind, type Motion, type Rhythm, type TechniqueSpec, type Variant,
} from '../practice/technique'
import type { PieceEntry } from '../session'
import type { PickOptions } from './Library'

/**
 * Technique in the library: today's scale (round the circle of fifths), quick warm-ups, and a builder for any
 * exercise in any key with its variations (practice/technique.ts). Every variation keeps its own progress.
 */
export function TechniquePanel({ progress, now, onPick }: {
  progress: Record<string, PieceProgress>
  now: number
  onPick: (p: PieceEntry, options?: PickOptions) => void
}) {
  const [spec, setSpec] = useState<TechniqueSpec>({ kind: 'scale', key: 'c', variant: 'major', octaves: 2, motion: 'parallel', rhythm: 'eighths' })
  const set = (patch: Partial<TechniqueSpec>) => setSpec((s) => fit({ ...s, ...patch }))
  const today = scaleOfTheDay(Math.floor(Date.parse(dayKey(now)) / 86_400_000))
  const warmUps: TechniqueSpec[] = [
    { kind: 'five', key: 'c', variant: 'major', octaves: 1, motion: 'parallel', rhythm: 'quarters' },
    { kind: 'trills', key: 'c', variant: 'major', octaves: 1, motion: 'parallel', rhythm: 'sixteenths' },
    { kind: 'hanon', key: 'c', variant: 'major', octaves: 1, motion: 'parallel', rhythm: 'sixteenths' },
    { kind: 'chromatic', key: 'c', variant: 'major', octaves: 2, motion: 'parallel', rhythm: 'sixteenths' },
  ]
  const best = (s: TechniqueSpec) => progress[techniqueId(s)]?.best ?? null
  const card = (s: TechniqueSpec, label?: string) => {
    const entry = techniqueEntry(s)
    const b = best(s)
    return (
      <button key={entry.id} className="card technique-card" onClick={() => onPick(entry, { mode: 'wait' })}>
        {label && <small>{label}</small>}
        <strong>{entry.title}</strong>
        <span className="meta">{b !== null ? <b>Best {b}%</b> : <span>Not played yet</span>}<span>Practice ▸</span></span>
      </button>
    )
  }
  const minor = spec.variant !== 'major'
  const keys = minor ? MINOR_KEYS : MAJOR_KEYS
  const entry = techniqueEntry(spec)
  const b = best(spec)
  return (
    <section className="technique" aria-labelledby="technique-title">
      <h2 id="technique-title">Technique</h2>
      <div className="cards">
        {card(today, "Today's scale")}
        {warmUps.map((s) => card(s, 'Warm-up'))}
      </div>
      <div className="technique-builder" role="group" aria-label="Build an exercise">
        <label>Exercise
          <select value={spec.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
            {KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.title}</option>)}
          </select>
        </label>
        {has(spec.kind, 'key') && (
          <label>Key
            <select value={spec.key} onChange={(e) => set({ key: e.target.value })}>
              {keys.map((k) => <option key={k} value={k}>{minor ? keyName(k).toLowerCase() : keyName(k)}</option>)}
            </select>
          </label>
        )}
        {has(spec.kind, 'variant') && (
          <label>{spec.kind === 'scale' ? 'Scale' : 'Mode'}
            <select value={spec.variant} onChange={(e) => set({ variant: e.target.value as Variant })}>
              {(spec.kind === 'scale' ? ['major', 'natural', 'harmonic', 'melodic'] : ['major', 'minor']).map((v) => (
                <option key={v} value={v}>{v === 'natural' || v === 'harmonic' || v === 'melodic' ? `${v} minor` : v}</option>
              ))}
            </select>
          </label>
        )}
        {has(spec.kind, 'octaves') && (
          <label>Octaves
            <select value={spec.octaves} onChange={(e) => set({ octaves: Number(e.target.value) as 1 | 2 })}>
              <option value={1}>One</option>
              <option value={2}>Two</option>
            </select>
          </label>
        )}
        {has(spec.kind, 'motion') && (
          <label>Hands
            <select value={spec.motion} onChange={(e) => set({ motion: e.target.value as Motion })}>
              <option value="parallel">In octaves</option>
              <option value="contrary">Contrary motion</option>
              <option value="thirds">A third apart</option>
              <option value="sixths">A sixth apart</option>
            </select>
          </label>
        )}
        {has(spec.kind, 'rhythm') && (
          <label>Rhythm
            <select value={spec.rhythm} onChange={(e) => set({ rhythm: e.target.value as Rhythm })}>
              {RHYTHMS.map((r) => <option key={r.rhythm} value={r.rhythm}>{r.title}</option>)}
            </select>
          </label>
        )}
        <div className="technique-go">
          <span className="technique-name">{entry.title}{b !== null ? ` · best ${b}%` : ''}</span>
          <button className="chip" onClick={() => onPick(entry, { mode: 'listen' })}>Listen</button>
          <button className="chip primary" onClick={() => onPick(entry, { mode: 'wait' })}>Practice</button>
        </div>
      </div>
      <p className="technique-note">{HOW[spec.kind]}</p>
    </section>
  )
}

/** Which settings an exercise has. */
function has(kind: Kind, what: 'key' | 'variant' | 'octaves' | 'motion' | 'rhythm'): boolean {
  if (what === 'key') return kind !== 'hanon'
  if (what === 'variant') return kind !== 'hanon' && kind !== 'chromatic'
  if (what === 'octaves') return kind === 'scale' || kind === 'arpeggio' || kind === 'chromatic'
  if (what === 'motion') return kind === 'scale'
  return kind !== 'cadence' && kind !== 'hanon' && kind !== 'trills'
}

/** Keeps a spec to what its exercise allows (a minor key for minor variants, settings it does not use at their defaults). */
function fit(s: TechniqueSpec): TechniqueSpec {
  const out = { ...s }
  if (out.kind !== 'scale' && out.variant !== 'major' && out.variant !== 'minor') out.variant = 'minor'
  if (out.kind === 'scale' && out.variant === 'minor') out.variant = 'harmonic'
  if (!has(out.kind, 'variant')) out.variant = 'major'
  const keys = out.variant === 'major' ? MAJOR_KEYS : MINOR_KEYS
  if (!keys.includes(out.key)) out.key = keys[0]
  if (!has(out.kind, 'key')) out.key = 'c'
  if (!has(out.kind, 'octaves')) out.octaves = 1
  if (!has(out.kind, 'motion')) out.motion = 'parallel'
  if (!has(out.kind, 'rhythm')) out.rhythm = out.kind === 'cadence' ? 'quarters' : 'sixteenths'
  return out
}

const HOW: Record<Kind, string> = {
  five: 'Start each hand on the tonic and keep one finger over each key as you play up and back.',
  trills: 'Alternate two adjacent fingers for one bar before switching pairs. Keep the notes even.',
  hanon: 'Play the eight-note pattern from each new starting note and keep the rhythm even.',
  scale: 'Check the thumb crossings for your key and let your wrist follow the hand.',
  chromatic: 'Use your middle finger on black keys and your thumb on white keys. Use fingers 1 and 2 for adjacent white keys.',
  arpeggio: 'Let your arm follow your hand when the fingering calls for a thumb crossing.',
  broken: 'Play each triad and its inversions one note at a time. Shift the whole hand between shapes.',
  cadence: 'Look for common tones as you move through I–IV–I–V–I.',
}
