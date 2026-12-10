import type { Session } from '../session'

/**
 * Click, tap or slide over the keys (or the falling notes) to play them. Each pointer holds one note while it
 * is down, so several fingers play a chord, and sliding along the keys plays each key it crosses. The notes
 * go in as if played, like the computer keys: they sound and the practice counts them.
 *
 * The listeners sit on `host` in the capture phase, so a press that lands on a key never reaches anything
 * else on `surface` (the 3D view's camera controls); a press that lands on nothing is left alone.
 */
export function attachNotePointer(
  host: HTMLElement,
  surface: HTMLElement,
  session: Session,
  pick: (clientX: number, clientY: number) => number | null,
): () => void {
  const held = new Map<number, number>()
  const send = (pitch: number, on: boolean) =>
    session.input.emit({ pitch, velocity: on ? 88 : 0, on, time: performance.now(), source: 'mouse' })
  const sounding = (pitch: number) => [...held.values()].includes(pitch)
  const press = (id: number, pitch: number) => {
    const already = sounding(pitch)
    held.set(id, pitch)
    if (!already) send(pitch, true)
  }
  const release = (id: number) => {
    const pitch = held.get(id)
    if (pitch === undefined) return
    held.delete(id)
    if (!sounding(pitch)) send(pitch, false)
  }

  const down = (e: PointerEvent) => {
    if (e.button !== 0 || e.target !== surface) return
    const pitch = pick(e.clientX, e.clientY)
    if (pitch === null) return
    e.stopPropagation()
    e.preventDefault()
    try {
      host.setPointerCapture(e.pointerId)
    } catch {
      // The pointer is already gone (a cancelled touch): the note still plays until it lifts.
    }
    press(e.pointerId, pitch)
  }
  const move = (e: PointerEvent) => {
    if (!held.has(e.pointerId)) return
    e.stopPropagation()
    const pitch = pick(e.clientX, e.clientY)
    if (pitch !== null && pitch !== held.get(e.pointerId)) {
      release(e.pointerId)
      press(e.pointerId, pitch)
    }
  }
  const up = (e: PointerEvent) => {
    if (!held.has(e.pointerId)) return
    e.stopPropagation()
    release(e.pointerId)
  }

  host.addEventListener('pointerdown', down, true)
  host.addEventListener('pointermove', move, true)
  host.addEventListener('pointerup', up, true)
  host.addEventListener('pointercancel', up, true)
  return () => {
    host.removeEventListener('pointerdown', down, true)
    host.removeEventListener('pointermove', move, true)
    host.removeEventListener('pointerup', up, true)
    host.removeEventListener('pointercancel', up, true)
    for (const id of [...held.keys()]) release(id)
  }
}
