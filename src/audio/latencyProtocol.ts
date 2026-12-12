/** Messages between the latency trace (latencyTrace.ts) and its audio-thread probe (latencyProbe.worklet.ts). */

export const PROBE_NAME = 'etude-latency-probe'

export type ProbeIn =
  | { type: 'note'; id: number }
  /** Clicks at these frames, recording the second input around each; `play: false` records without playing them. */
  | { type: 'clicks'; frames: number[]; play: boolean }
  | { type: 'stop' }

export type ProbeOut =
  /**
   * `start`: first frame of the quantum after the note's message; `wall`: Date.now() once the synth had rendered it; `onset`: first
   * audible frame, or null if none within the wait (`masked` when notes already sounding, or the next note, may have hidden it).
   */
  | { type: 'note'; id: number; start: number; wall: number; onset: number | null; masked: boolean }
  /** `samples` (the microphone) runs from `pre` frames before the click's first frame; `wall`: Date.now() in its quantum, 0 if missed. */
  | { type: 'click'; index: number; frame: number; wall: number; pre: number; samples: Float32Array }
