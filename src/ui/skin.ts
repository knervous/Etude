import { Color } from 'three'
import type { Prefs } from '../session'

/**
 * Skin tones for the 3D hands. The default is a muted mid-tone that reads as a hand without standing for
 * anyone in particular; the others run from light to dark, roughly along the Fitzpatrick scale.
 */
export const SKIN_TONES: Array<[Prefs['skinTone'], string, string]> = [
  ['neutral', 'Neutral', '#b39a88'],
  ['light', 'Light', '#efd0bb'],
  ['medium-light', 'Medium light', '#d9ab8a'],
  ['medium', 'Medium', '#b98560'],
  ['medium-dark', 'Medium dark', '#8c5d3e'],
  ['dark', 'Dark', '#5a3b29'],
]

export const SKIN = Object.fromEntries(SKIN_TONES.map(([k, , c]) => [k, c])) as Record<Prefs['skinTone'], string>

// Relative tints preserve the local detail in the baked albedo. Neutral shows the original bake.
const reference = new Color('#ce9e8a')
const relative = new Color().setRGB(1 / reference.r, 1 / reference.g, 1 / reference.b)
export const BAKED_SKIN = Object.fromEntries(SKIN_TONES.map(([tone, , color]) => [
  tone,
  tone === 'neutral' ? new Color(0xffffff) : new Color(color).multiply(relative),
])) as Record<Prefs['skinTone'], Color>
