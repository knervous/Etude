/**
 * The pieces opened most recently, newest first. Kept with the preferences, so it is there whether or not
 * practice is being tracked, and read by the home page without loading the studio.
 */
export interface RecentPiece {
  id: string
  title: string
  composer: string
  /** When it was last opened (ms since 1970). */
  at: number
  /** A file of the player's own: its name, so they know which file to open again if this browser no longer has it. */
  file?: string
}

export const RECENT_MAX = 20

/** The list with `entry` at the front, once, and no longer than RECENT_MAX. */
export function withRecent(list: readonly RecentPiece[], entry: RecentPiece): RecentPiece[] {
  return [entry, ...list.filter((p) => p.id !== entry.id)].slice(0, RECENT_MAX)
}

/** The history as saved in the preferences; anything malformed is left out. */
export function readRecent(storage: Pick<Storage, 'getItem'> = localStorage): RecentPiece[] {
  try {
    const list: unknown = JSON.parse(storage.getItem('etude.prefs') ?? '{}')?.recent
    if (!Array.isArray(list)) return []
    return list.filter((p): p is RecentPiece =>
      !!p && typeof p.id === 'string' && typeof p.title === 'string' && typeof p.at === 'number' && Number.isFinite(p.at),
    ).map((p) => ({ ...p, composer: typeof p.composer === 'string' ? p.composer : '' })).slice(0, RECENT_MAX)
  } catch {
    return []
  }
}

/** "just now", "5 minutes ago", "yesterday", "3 days ago", or the date. */
export function timeAgo(at: number, now = Date.now()): string {
  const minutes = Math.round((now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return hours === 1 ? 'an hour ago' : `${hours} hours ago`
  const days = Math.round(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(days > 300 ? { year: 'numeric' } : {}) })
}
