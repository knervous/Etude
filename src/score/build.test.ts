import { readFileSync, existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { buildScore, handOf } from './build'
import { readMei } from './mei'

const lib = (f: string) => new URL(`../../library/${f}`, import.meta.url)
const hasLibrary = existsSync(lib('index.json'))

async function load(file: string) {
  const tk = new VerovioToolkit(await createVerovioModule())
  tk.setOptions({ xmlIdSeed: 1 })
  const buf = readFileSync(lib(file))
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  if (file.endsWith('.mxl')) tk.loadZipDataBuffer(ab)
  else tk.loadData(buf.toString('utf8'))
  return buildScore(tk)
}

describe('readMei', () => {
  it('groups a braced pair of staves into one piano part and reads labels', () => {
    const info = readMei(`<mei><scoreDef><staffGrp xml:id="g"><staffDef xml:id="a" n="1"><label>Voice</label>
      <instrDef midi.instrnum="52"/></staffDef><staffGrp xml:id="p"><grpSym symbol="brace"/><label>Piano</label>
      <staffDef n="2"/><staffDef n="3"/></staffGrp></staffGrp></scoreDef>
      <section><measure xml:id="m1" n="1"><staff n="2"><layer n="1"><note xml:id="x" pname="c" oct="4"/></layer></staff>
      <tie startid="#x" endid="#y"/></measure></section></mei>`)
    expect(info.parts).toEqual([
      { name: 'Voice', staves: [1], program: 52 },
      { name: 'Piano', staves: [2, 3], program: 0 },
    ])
    expect(info.notes.get('x')).toEqual({ staff: 2, layer: 1, grace: false })
    expect(info.ties).toEqual([['x', 'y']])
    expect(info.measures).toEqual([{ id: 'm1', label: '1' }])
  })
})

describe.skipIf(!hasLibrary)('buildScore on library pieces', () => {
  it('reads a two-staff piano piece', async () => {
    const s = await load('opentiles/arabesque-burgmuller.musicxml')
    expect(s.parts).toHaveLength(1)
    expect(s.parts[0].staves).toEqual([1, 2])
    expect(handOf(s, 1)).toBe('right')
    expect(handOf(s, 2)).toBe('left')
    expect(s.notes.length).toBeGreaterThan(100)
    expect(s.measures[0].startMs).toBe(0)
    expect(s.notes.every((n, i) => i === 0 || n.onMs >= s.notes[i - 1].onMs)).toBe(true)
  })

  it('splits voice and piano in a Lied and folds ties into the first note', async () => {
    const s = await load('lieder/lc6583477.mxl')
    expect(s.parts.map((p) => p.name)).toEqual(['Voice', 'Piano'])
    expect(s.parts[1].staves).toEqual([2, 3])
    expect(s.tieHead.size).toBe(2)
    for (const [cont, head] of s.tieHead) {
      expect(s.notes.some((n) => n.id === cont)).toBe(false)
      const h = s.notes.find((n) => n.id === head)!
      expect(h.tied).toContain(cont)
    }
    const tiedHead = s.notes.find((n) => n.tied.length)!
    expect(tiedHead.durMs).toBeGreaterThan(1304)
  })

  it('names unlabelled parts from their shape (lyrics: voice, two staves: piano)', async () => {
    const s = await load('lieder/lc4976777.mxl')
    expect(s.parts.map((p) => p.name)).toEqual(['Voice', 'Piano'])
  })
})
