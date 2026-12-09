import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import type { VerovioOptions } from 'verovio'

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

export function loadInto(tk: VerovioToolkit, data: ArrayBuffer, fileName: string): boolean {
  tk.setOptions({ ...baseOptions })
  if (/\.mxl$/i.test(fileName)) return tk.loadZipDataBuffer(data)
  return tk.loadData(new TextDecoder().decode(data))
}
