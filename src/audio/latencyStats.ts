/** Pure helpers for the latency trace, kept apart from the audio code so they can be tested. */

/**
 * Where a click first reaches the microphone in a recording that starts `pre` frames before the click was played:
 * frames after the click, or null if it never rises clearly above the noise. The front edge is the first sample
 * at a quarter of the loudest one, which is the direct sound rather than a later reflection.
 */
export function firstArrival(samples: Float32Array, pre: number): number | null {
  let noise = 0
  for (let i = 0; i < pre && i < samples.length; i++) noise = Math.max(noise, Math.abs(samples[i]))
  let peak = 0
  for (let i = pre; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]))
  if (peak < Math.max(4 * noise, 0.002)) return null
  const threshold = Math.max(0.25 * peak, 2 * noise)
  for (let i = pre; i < samples.length; i++) if (Math.abs(samples[i]) >= threshold) return i - pre
  return null
}

/** Median and worst of some timings, or null for none. */
export function spread(values: number[]): { median: number; worst: number } | null {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return { median: s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2, worst: s[s.length - 1] }
}
