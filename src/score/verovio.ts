import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'

let toolkit: Promise<VerovioToolkit> | null = null

/** One shared toolkit. Note ids are seeded so they stay the same each time a piece loads. */
export function getToolkit(): Promise<VerovioToolkit> {
  toolkit ??= createVerovioModule().then((module) => new VerovioToolkit(module))
  return toolkit
}

export const baseOptions = {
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
} as const

export function loadInto(tk: VerovioToolkit, data: ArrayBuffer, fileName: string): boolean {
  tk.setOptions({ ...baseOptions })
  if (/\.mxl$/i.test(fileName)) return tk.loadZipDataBuffer(data)
  return tk.loadData(new TextDecoder().decode(data))
}
