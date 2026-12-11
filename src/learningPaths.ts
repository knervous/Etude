import { techniqueId, type TechniqueSpec } from './practice/technique'
import type { PieceProgress } from './progress/store'

/** A technique exercise's id (practice/technique.ts), at the settings the library lists. */
const ex = (s: Partial<TechniqueSpec> & Pick<TechniqueSpec, 'kind'>) =>
  techniqueId({ key: 'c', variant: 'major', octaves: 1, motion: 'parallel', rhythm: 'eighths', ...s })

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
  {
    id: 'warm-ups',
    title: 'Daily warm-ups',
    description: 'Even, independent fingers: the short exercises pianists start every practice with.',
    routine: ['Play each exercise slowly in Wait mode, every finger curved.', 'Raise the tempo a step once it is clean.', 'Finish with a scored pass in Play mode.'],
    steps: [
      { id: ex({ kind: 'five', rhythm: 'quarters' }), title: 'Five-finger pattern in C', focus: 'One finger to a key, the hand still.', mode: 'wait', tempo: 0.7 },
      { id: ex({ kind: 'trills', rhythm: 'sixteenths' }), title: 'Trills between neighbouring fingers', focus: 'The weak fourth and fifth fingers as even as the rest.', mode: 'play', tempo: 0.5 },
      { id: ex({ kind: 'hanon', rhythm: 'sixteenths' }), title: 'Hanon No. 1', focus: 'The same figure a step higher each time, evenly.', mode: 'play', tempo: 0.5 },
      { id: ex({ kind: 'chromatic', octaves: 2, rhythm: 'sixteenths' }), title: 'Chromatic scale', focus: 'Third finger on the black keys.', mode: 'play', tempo: 0.5 },
    ],
  },
  {
    id: 'scales',
    title: 'Scales round the circle of fifths',
    description: 'Every major scale over two octaves, one more sharp or flat at a time.',
    routine: ['Practise each hand alone first.', 'Watch where the thumb passes under, and where the hands do it together.', 'Play both hands in time with the metronome.'],
    steps: ['c', 'g', 'd', 'a', 'e', 'f', 'bb', 'eb'].map((key) => ({
      id: ex({ kind: 'scale', key, octaves: 2 }),
      title: `${key[0].toUpperCase()}${key[1] === 'b' ? '♭' : ''} major scale`,
      focus: key === 'c' ? 'Thumb under after the third and the fourth finger.' : 'Notice the key signature before you start.',
      mode: 'play' as const,
      tempo: 0.6,
    })),
  },
  {
    id: 'chords',
    title: 'Arpeggios and chords',
    description: 'Know a key by its chords: cadences, broken chords and arpeggios.',
    routine: ['Play the cadence and listen to each chord.', 'Find the same chords broken up and through their inversions.', 'Spread them into arpeggios over two octaves.'],
    steps: [
      { id: ex({ kind: 'cadence', rhythm: 'quarters' }), title: 'Cadence in C', focus: 'Move to the nearest notes of each chord.', mode: 'wait', tempo: 0.7 },
      { id: ex({ kind: 'broken' }), title: 'Broken chords in C', focus: 'One hand shape per inversion.', mode: 'wait', tempo: 0.7 },
      { id: ex({ kind: 'arpeggio', octaves: 2, rhythm: 'triplets' }), title: 'C major arpeggio', focus: 'Let the arm carry the hand past the thumb.', mode: 'play', tempo: 0.6 },
      { id: ex({ kind: 'arpeggio', key: 'a', variant: 'minor', octaves: 2, rhythm: 'triplets' }), title: 'A minor arpeggio', focus: 'The same shape from A.', mode: 'play', tempo: 0.6 },
    ],
  },
]

export function stepComplete(step: LearningStep, progress?: PieceProgress): boolean {
  return (progress?.wholeScoreBest?.[step.mode] ?? 0) >= PRACTICE_TARGET
}
