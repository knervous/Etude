import featured from './featured.json'

export const featuredId = featured.id
export const recordingUrl = '/media/recordings/grunewald.mp3'
export const accessExpired = 'etude:access-expired'

export async function fetchMedia(path: string, signal?: AbortSignal): Promise<Response> {
  const response = await fetch('/media/' + path, { signal })
  if (response.status === 401) {
    window.dispatchEvent(new Event(accessExpired))
    throw new Error('Verify access again to continue.')
  }
  if (!response.ok) throw new Error('Can’t load this score or audio file (' + response.status + ').')
  return response
}
