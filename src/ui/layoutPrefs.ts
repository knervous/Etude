import type { Prefs, Session } from '../session'

export type LowerPane = keyof Prefs['panes']
export const DEFAULT_PANES: Prefs['panes'] = { keys: 0.15, both: 0.38, hands: 0.42 }

/** The pane under the staff, if it shows: named (and sized) by what it shows. */
export function lowerPaneOf(prefs: Prefs): LowerPane | null {
  if (prefs.view !== 'staff' || !prefs.keyboard) return null
  return prefs.falling ? 'both' : prefs.showHands && prefs.drawing === '3d' ? 'hands' : 'keys'
}

export const PANE_NAMES: Record<LowerPane, string> = { keys: 'Keyboard', both: 'Falling notes', hands: 'Hands' }

export const ZOOM_MIN = 25
export const ZOOM_MAX = 90
const ZOOM_STEP = 5

/** Notation size as a percentage of the default (zoom 50). */
export const zoomPercent = (zoom: number) => Math.round((zoom / 50) * 100)

export function zoomBy(session: Session, steps: number): void {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, session.prefs.zoom + steps * ZOOM_STEP))
  if (zoom !== session.prefs.zoom) session.setPrefs({ zoom })
}
