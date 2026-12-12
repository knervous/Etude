/// <reference lib="webworker" />

/**
 * The latency trace's test keyboard (latencyTrace.ts): sends each note to the page at its time from a thread of its
 * own, as the browser hands MIDI messages to the page, stamped with the shared high-resolution clock. A worker's
 * timers are not slowed in a background tab, as the page's own are, and keep no step with the audio thread's blocks.
 */

export type KeyboardIn = { type: 'play'; events: { at: number; index: number }[] } | { type: 'stop' }
/** `sent`: performance.timeOrigin + performance.now() as the note was sent. */
export type KeyboardOut = { index: number; sent: number }

const scope = self as unknown as DedicatedWorkerGlobalScope
let timers: number[] = []

scope.onmessage = (e: MessageEvent<KeyboardIn>) => {
  for (const timer of timers) clearTimeout(timer)
  timers = []
  if (e.data.type !== 'play') return
  for (const { at, index } of e.data.events) {
    const send = () => scope.postMessage({ index, sent: performance.timeOrigin + performance.now() } satisfies KeyboardOut)
    timers.push(setTimeout(send, Math.max(0, at - performance.timeOrigin - performance.now())))
  }
}
