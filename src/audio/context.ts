let context: AudioContext | undefined

export function studioAudioContext(): AudioContext {
  context ??= new AudioContext({ latencyHint: 'interactive' })
  return context
}

/** Call from the landing-page click, before the studio chunk finishes loading. */
export async function unlockStudioAudio(): Promise<void> {
  const audio = studioAudioContext()
  if (audio.state !== 'running') await audio.resume()
}
