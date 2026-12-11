import type { Prefs } from './session'

/** Prefs as saved by any version: views before the staff and the roll were the only two, and their hands switch. */
export type SavedPrefs = Omit<Partial<Prefs>, 'view'> & { view?: Prefs['view'] | 'keys' | 'both' | 'hands'; rollHands?: boolean }

/** A saved view in today's terms: the old staff-over-something views are the staff with switches on under it. */
export function viewOf(saved: SavedPrefs): Partial<Prefs> {
  const { view, rollHands } = saved
  if (view === 'keys' || view === 'both' || view === 'hands') {
    return { view: 'staff', keyboard: true, falling: view === 'both', showHands: view === 'hands' || (view === 'both' && !!rollHands) }
  }
  if (view === 'roll' && saved.showHands === undefined) return { showHands: !!rollHands }
  if (view === 'staff' && saved.keyboard === undefined) return { keyboard: false }
  return {}
}
