import { describe, expect, it } from 'vitest'
import { untar } from './tar'

/** A ustar archive of `files`, as pack-wclap.py writes them: 512-byte headers, octal sizes, padded data. */
function tar(files: Record<string, string>, prefix?: string): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = []
  const enc = new TextEncoder()
  for (const [name, text] of Object.entries(files)) {
    const data = enc.encode(text)
    const header = new Uint8Array(512)
    header.set(enc.encode(name), 0)
    header.set(enc.encode(data.length.toString(8).padStart(11, '0')), 124)
    header[156] = '0'.charCodeAt(0)
    header.set(enc.encode('ustar'), 257)
    if (prefix) header.set(enc.encode(prefix), 345)
    parts.push(header, data, new Uint8Array((512 - (data.length % 512)) % 512))
  }
  parts.push(new Uint8Array(1024))
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

describe('untar', () => {
  it('reads every file with its path and bytes, across padding', () => {
    const files = untar(tar({ 'wet.wclap/module.wasm': 'a'.repeat(700), 'wet.wclap/index.html': '<p>hi</p>' }))
    expect([...files.keys()]).toEqual(['wet.wclap/module.wasm', 'wet.wclap/index.html'])
    expect(files.get('wet.wclap/module.wasm')!.length).toBe(700)
    expect(new TextDecoder().decode(files.get('wet.wclap/index.html'))).toBe('<p>hi</p>')
  })

  it('joins the ustar prefix to the name', () => {
    expect([...untar(tar({ 'module.wasm': 'x' }, 'deep/folder.wclap')).keys()]).toEqual(['deep/folder.wclap/module.wasm'])
  })

  it('stops at the end-of-archive blocks', () => {
    expect(untar(new Uint8Array(1024)).size).toBe(0)
  })
})
