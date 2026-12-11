import { expect, test } from 'vitest'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { techniqueMei } from '../practice/technique'
import { buildScore } from './build'
import { loadInto } from './verovio'

test('a transposed score keeps its notes and rhythm, every pitch moved by the semitones asked', async () => {
  const tk = new VerovioToolkit(await createVerovioModule())
  const mei = techniqueMei({ kind: 'cadence', key: 'eb', variant: 'major', octaves: 1, motion: 'parallel', rhythm: 'quarters' })
  const bytes = new TextEncoder().encode(mei).buffer as ArrayBuffer
  const notes = (shift: number) => {
    expect(loadInto(tk, bytes, 'x.mei', shift)).toBeTruthy()
    return buildScore(tk).notes.map((n) => ({ pitch: n.pitch, on: n.onMs, staff: n.staff })).sort((a, b) => a.on - b.on || a.pitch - b.pitch)
  }
  const written = notes(0)
  for (const shift of [-12, -5, -1, 1, 2, 6, 12]) {
    const moved = notes(shift)
    expect(moved.map((n) => n.pitch)).toEqual(written.map((n) => n.pitch + shift))
    expect(moved.map((n) => n.on)).toEqual(written.map((n) => n.on))
  }
  // Back to the written key once the option is cleared.
  expect(notes(0)).toEqual(written)
})
