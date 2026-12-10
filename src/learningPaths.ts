import type { PieceProgress } from './progress/store'

export const PRACTICE_TARGET = 80
export const DAILY_PRACTICE_MINUTES = 5

export interface LearningStep {
  id: string
  title: string
  focus: string
  mode: 'wait' | 'play'
  tempo: number
}

export interface LearningPath {
  id: string
  title: string
  description: string
  routine: [string, string, string]
  steps: LearningStep[]
}

export const learningPaths: LearningPath[] = [
  {
    id: 'first-notes',
    title: 'First notes',
    description: 'Read one melody at a time and get comfortable finding your place on the staff.',
    routine: ['Listen once and follow the notes on the staff.', 'Use Wait mode to find each note at your own pace.', 'Start again from the first bar and aim for a clean pass.'],
    steps: [
      { id: 'opentiles/hot-cross-buns', title: 'Hot Cross Buns', focus: 'Find the starting note and read the stepwise descent.', mode: 'wait', tempo: 0.6 },
      { id: 'opentiles/mary-had-a-little-lamb', title: 'Mary Had a Little Lamb', focus: 'Look ahead when the melody changes direction.', mode: 'wait', tempo: 0.65 },
      { id: 'opentiles/ode-to-joy-melody', title: 'Ode to Joy', focus: 'Read repeated notes without losing your place.', mode: 'wait', tempo: 0.7 },
      { id: 'opentiles/frere-jacques', title: 'Frère Jacques', focus: 'Recognize each phrase when it repeats.', mode: 'wait', tempo: 0.75 },
    ],
  },
  {
    id: 'hands-together',
    title: 'Hands together',
    description: 'Match notes across the two staves, then keep both hands moving through a phrase.',
    routine: ['Read one hand at a time in Wait mode.', 'Loop the bar where the hands come apart.', 'Return to both hands for a full pass.'],
    steps: [
      { id: 'opentiles/ode-to-joy', title: 'Ode to Joy', focus: 'Line up the melody with its accompaniment.', mode: 'wait', tempo: 0.65 },
      { id: 'opentiles/largo-new-world', title: 'Largo from the New World Symphony', focus: 'Notice when a hand holds while the other moves.', mode: 'wait', tempo: 0.7 },
      { id: 'opentiles/bach-minuet-in-g-complete', title: 'Minuet in G major', focus: 'Follow the bass line between melody notes.', mode: 'play', tempo: 0.65 },
      { id: 'opentiles/la-candeur', title: 'La Candeur', focus: 'Maintain an even accompaniment through each phrase.', mode: 'play', tempo: 0.7 },
    ],
  },
  {
    id: 'steady-pulse',
    title: 'Keep a steady pulse',
    description: 'Build confidence playing through a score in time, one phrase at a time.',
    routine: ['Listen and count the beat before playing.', 'Loop one phrase with the metronome at a comfortable tempo.', 'Turn off the loop and play a scored pass from the beginning.'],
    steps: [
      { id: 'opentiles/ode-to-joy-full', title: 'Ode to Joy', focus: 'Keep counting across longer notes.', mode: 'play', tempo: 0.75 },
      { id: 'opentiles/old-french-song', title: 'Old French Song', focus: 'Keep the pulse as phrases begin and end.', mode: 'play', tempo: 0.7 },
      { id: 'opentiles/prelude-in-c', title: 'Prelude in C', focus: 'Maintain the pattern through chord changes.', mode: 'play', tempo: 0.65 },
      { id: 'eltania/grunewald', title: 'Grunewald', focus: 'Keep your place in the longer arrangement.', mode: 'play', tempo: 0.6 },
    ],
  },
]

export function stepComplete(step: LearningStep, progress?: PieceProgress): boolean {
  return (progress?.wholeScoreBest?.[step.mode] ?? 0) >= PRACTICE_TARGET
}
