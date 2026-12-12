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
    description: 'Four familiar melodies for learning to follow the staff.',
    routine: ['Follow the staff through one listen.', 'Find the notes in Wait mode.', 'Play again from the first bar without hints.'],
    steps: [
      { id: 'opentiles/hot-cross-buns', title: 'Hot Cross Buns', focus: 'Find the opening note and follow the melody down by step.', mode: 'wait', tempo: 0.6 },
      { id: 'opentiles/mary-had-a-little-lamb', title: 'Mary Had a Little Lamb', focus: 'Look for the turn where the melody starts climbing.', mode: 'wait', tempo: 0.65 },
      { id: 'opentiles/ode-to-joy-melody', title: 'Ode to Joy', focus: 'Count the repeated notes before moving to the next pitch.', mode: 'wait', tempo: 0.7 },
      { id: 'opentiles/frere-jacques', title: 'Frère Jacques', focus: 'Spot each phrase as it comes back.', mode: 'wait', tempo: 0.75 },
    ],
  },
  {
    id: 'hands-together',
    title: 'Hands together',
    description: 'Practice reading the melody and accompaniment together.',
    routine: ['Try each hand on its own in Wait mode.', 'Loop a bar where the two hands have different rhythms.', 'Play the whole piece with both hands.'],
    steps: [
      { id: 'opentiles/ode-to-joy', title: 'Ode to Joy', focus: 'Line up the melody with its accompaniment.', mode: 'wait', tempo: 0.65 },
      { id: 'opentiles/largo-new-world', title: 'Largo from the New World Symphony', focus: 'Hold the longer notes while the other hand moves.', mode: 'wait', tempo: 0.7 },
      { id: 'opentiles/bach-minuet-in-g-complete', title: 'Minuet in G major', focus: 'Follow the bass line between melody notes.', mode: 'play', tempo: 0.65 },
      { id: 'opentiles/la-candeur', title: 'La Candeur', focus: 'Keep the accompaniment steady under the melody.', mode: 'play', tempo: 0.7 },
    ],
  },
  {
    id: 'steady-pulse',
    title: 'Steady pulse',
    description: 'Keep the beat through long notes, rests, and chord changes.',
    routine: ['Listen and count the beat before playing.', 'Loop one phrase with the metronome at a comfortable tempo.', 'Turn off the loop and play from the first bar.'],
    steps: [
      { id: 'opentiles/ode-to-joy-full', title: 'Ode to Joy', focus: 'Keep counting across longer notes.', mode: 'play', tempo: 0.75 },
      { id: 'opentiles/old-french-song', title: 'Old French Song', focus: 'Keep the pulse as phrases begin and end.', mode: 'play', tempo: 0.7 },
      { id: 'opentiles/prelude-in-c', title: 'Prelude in C', focus: 'Keep the broken chords even as the harmony changes.', mode: 'play', tempo: 0.65 },
      { id: 'eltania/grunewald', title: 'Grunewald', focus: 'Count the opening bass note through the melody’s entrance.', mode: 'play', tempo: 0.6 },
    ],
  },
  {
    id: 'warm-ups',
    title: 'Daily warm-ups',
    description: 'Short patterns for even notes and independent fingers.',
    routine: ['Start slowly in Wait mode.', 'Raise the tempo once the notes are even.', 'Finish with a pass in Play mode.'],
    steps: [
      { id: ex({ kind: 'five', rhythm: 'quarters' }), title: 'Five-finger pattern in C', focus: 'Keep one finger over each key.', mode: 'wait', tempo: 0.7 },
      { id: ex({ kind: 'trills', rhythm: 'sixteenths' }), title: 'Trills between adjacent fingers', focus: 'Match the fourth and fifth fingers for timing and volume.', mode: 'play', tempo: 0.5 },
      { id: ex({ kind: 'hanon', rhythm: 'sixteenths' }), title: 'Hanon No. 1', focus: 'Keep the rhythm even as the pattern moves up by step.', mode: 'play', tempo: 0.5 },
      { id: ex({ kind: 'chromatic', octaves: 2, rhythm: 'sixteenths' }), title: 'Chromatic scale', focus: 'Use your middle finger on the black keys.', mode: 'play', tempo: 0.5 },
    ],
  },
  {
    id: 'scales',
    title: 'Scales and key signatures',
    description: 'Eight two-octave major scales, from C through the first sharps and flats.',
    routine: ['Start with one hand at a time.', 'Mark where each hand changes position.', 'Play both hands in time with the metronome.'],
    steps: ['c', 'g', 'd', 'a', 'e', 'f', 'bb', 'eb'].map((key) => ({
      id: ex({ kind: 'scale', key, octaves: 2 }),
      title: `${key[0].toUpperCase()}${key[1] === 'b' ? '♭' : ''} major scale`,
      focus: key === 'c' ? 'Watch where each thumb passes under on the way up.' : 'Check the sharps or flats before you start.',
      mode: 'play' as const,
      tempo: 0.6,
    })),
  },
  {
    id: 'chords',
    title: 'Arpeggios and chords',
    description: 'Practice cadences, chord inversions, and arpeggios in C major and A minor.',
    routine: ['Play the cadence and listen to each chord.', 'Play the notes of each inversion one at a time.', 'Play the major and minor arpeggios across two octaves.'],
    steps: [
      { id: ex({ kind: 'cadence', rhythm: 'quarters' }), title: 'Cadence in C', focus: 'Look for notes you can keep when the chord changes.', mode: 'wait', tempo: 0.7 },
      { id: ex({ kind: 'broken' }), title: 'Broken chords in C', focus: 'Learn the hand shape for each inversion.', mode: 'wait', tempo: 0.7 },
      { id: ex({ kind: 'arpeggio', octaves: 2, rhythm: 'triplets' }), title: 'C major arpeggio', focus: 'Move your arm with your hand as the thumb passes under.', mode: 'play', tempo: 0.6 },
      { id: ex({ kind: 'arpeggio', key: 'a', variant: 'minor', octaves: 2, rhythm: 'triplets' }), title: 'A minor arpeggio', focus: 'Listen for the minor third from A to C.', mode: 'play', tempo: 0.6 },
    ],
  },
]

export function stepComplete(step: LearningStep, progress?: PieceProgress): boolean {
  return (progress?.wholeScoreBest?.[step.mode] ?? 0) >= PRACTICE_TARGET
}
