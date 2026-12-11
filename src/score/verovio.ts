import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import type { VerovioOptions } from 'verovio'
import { decodeText, fromFirstTune, isZip } from './scoreFile'

let toolkit: Promise<VerovioToolkit> | null = null

/** One shared toolkit. Note ids are seeded so they stay the same each time a piece loads. */
export function getToolkit(): Promise<VerovioToolkit> {
  toolkit ??= createVerovioModule().then((module) => new VerovioToolkit(module))
  return toolkit
}

export const baseOptions: VerovioOptions = {
  xmlIdSeed: 1,
  header: 'none',
  footer: 'none',
  adjustPageHeight: true,
  pageHeight: 60000,
  pageMarginTop: 40,
  pageMarginBottom: 40,
  pageMarginLeft: 40,
  pageMarginRight: 40,
  justifyVertically: false,
  mnumInterval: 1,
  // Written letter and octave on each note, for placing wrong-note ghosts and naming notes.
  svgAdditionalAttribute: ['note@pname', 'note@oct'],
  // Options persist between loads on one toolkit: reset the ones a piece may change.
  transpose: '',
}

/** Loads a score file into the toolkit, transposed by `transpose` semitones (Verovio spells the new key). */
export function loadInto(tk: VerovioToolkit, data: ArrayBuffer, fileName: string, transpose = 0): boolean {
  tk.setOptions({ ...baseOptions, transpose: transpose ? `${transpose > 0 ? '+' : ''}${transpose}` : '' })
  // Verovio's zip reader throws on bytes that are not a zip, so look first: a compressed file is read as one
  // whatever its name, and an .mxl that is not compressed is not a score.
  if (isZip(data)) return tk.loadZipDataBuffer(data)
  if (/\.mxl$/i.test(fileName)) return false
  const text = decodeText(data)
  return tk.loadData(/\.abc$/i.test(fileName) ? fromFirstTune(text) : text)
}
