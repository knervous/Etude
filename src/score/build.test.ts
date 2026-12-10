import { readFileSync, existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { beatGrid, buildScore, handOf } from './build'
import { readMei } from './mei'

const lib = (f: string) => new URL(`../../library/${f}`, import.meta.url)
const hasLibrary = existsSync(lib('index.json'))

async function fromXml(xml: string) {
  const tk = new VerovioToolkit(await createVerovioModule())
  tk.setOptions({ xmlIdSeed: 1 })
  tk.loadData(xml)
  return buildScore(tk)
}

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
    expect(info.notes.get('x')).toEqual({ staff: 2, layer: 1, grace: false, pname: 'c' })
    expect(info.ties).toEqual([['x', 'y']])
    expect(info.measures).toEqual([{ id: 'm1', label: '1', meter: { count: 4, unit: 4 } }])
  })
})

describe('beatGrid', () => {
  const tempo = [{ q: 0, ms: 0 }, { q: 100, ms: 50_000 }] // 120 bpm: 500 ms a quarter
  const m = (index: number, startQ: number, count: number, unit: number) =>
    ({ id: `m${index}`, index, label: String(index + 1), startMs: startQ * 500, startQ, meter: { count, unit } })

  it('clicks quarters in 3/4 and marks downbeats', () => {
    const beats = beatGrid([m(0, 0, 3, 4), m(1, 3, 3, 4)], tempo, 3000)
    expect(beats.map((b) => [b.ms, b.number, b.downbeat])).toEqual([
      [0, 1, true], [500, 2, false], [1000, 3, false], [1500, 1, true], [2000, 2, false], [2500, 3, false],
    ])
  })

  it('clicks dotted quarters in 6/8', () => {
    const beats = beatGrid([m(0, 0, 6, 8)], [{ q: 0, ms: 0 }, { q: 3, ms: 1500 }], 1500)
    expect(beats.map((b) => b.ms)).toEqual([0, 750])
  })

  it('aligns a pickup bar to its end', () => {
    // 4/4 with a one-beat pickup: the pickup is beat 4
    const beats = beatGrid([m(0, 0, 4, 4), m(1, 1, 4, 4)], tempo, 2500)
    expect(beats[0]).toMatchObject({ ms: 0, number: 4, downbeat: false })
    expect(beats[1]).toMatchObject({ ms: 500, number: 1, downbeat: true })
  })
})

describe('readMei part grouping', () => {
  it('splits a bracketed choir into one part per staff', () => {
    const info = readMei(`<scoreDef><staffGrp><staffGrp bar.thru="true"><grpSym symbol="bracket"/>
      <staffDef n="1"><label>Soprano</label></staffDef><staffDef n="2"><label>Alto</label></staffDef>
      <staffDef n="3"><label>Tenor</label></staffDef><staffDef n="4"><label>Bass</label></staffDef>
      </staffGrp></staffGrp></scoreDef>`)
    expect(info.parts.map((p) => `${p.name}:${p.staves.join('+')}`)).toEqual(['Soprano:1', 'Alto:2', 'Tenor:3', 'Bass:4'])
  })

  it('numbers parts that would share a name', () => {
    const info = readMei(`<scoreDef><staffGrp><staffDef n="1"/><staffDef n="2"/><staffDef n="3"/></staffGrp></scoreDef>
      <measure xml:id="m"><staff n="1"><layer><note xml:id="a"><verse><syl>la</syl></verse></note></layer></staff>
      <staff n="2"><layer><note xml:id="b"><verse><syl>la</syl></verse></note></layer></staff></measure>`)
    expect(info.parts.map((p) => p.name)).toEqual(['Voice 1', 'Voice 2', 'Part 3'])
  })

  it('keeps line breaks in labels as spaces', () => {
    const info = readMei(`<scoreDef><staffGrp><staffDef n="1"><label>Chant<lb/>Voice</label></staffDef>
      <staffGrp><grpSym symbol="brace"/><label>Piano</label><staffDef n="2"/><staffDef n="3"/></staffGrp></staffGrp></scoreDef>`)
    expect(info.parts.map((p) => p.name)).toEqual(['Chant Voice', 'Piano'])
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

  it('builds a beat grid from the score meter', async () => {
    const s = await load('opentiles/ode-to-joy.musicxml')
    expect(s.measures[0].meter).toEqual({ count: 4, unit: 4 })
    expect(s.beats.filter((b) => b.downbeat)).toHaveLength(s.measures.length)
    expect(s.beats.length).toBe(s.measures.length * 4)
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

  it('plays both passes of a repeat and maps the second back to the engraved note', async () => {
    const s = await fromXml(`<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>P</part-name></score-part></part-list><part id="P1">
      <measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <barline location="left"><repeat direction="forward"/></barline>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
      <barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline></measure>
      <measure number="2"><note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note></measure></part></score-partwise>`)
    expect(s.measures.map((m) => [m.label, m.pass, m.notated, m.index])).toEqual([['1', 1, 0, 0], ['1', 2, 0, 1], ['2', 1, 1, 2]])
    expect(s.notes.map((n) => [n.pitch, n.onMs, n.measure])).toEqual([[60, 0, 0], [60, 1000, 1], [64, 2000, 2]])
    const [first, second] = s.notes
    expect(second.id).not.toBe(first.id)
    expect(second.glyph).toBe(first.glyph)
    expect(s.byGlyph.get(first.glyph)).toEqual([first, second])
    expect(s.beats.filter((b) => b.downbeat).map((b) => b.ms)).toEqual([0, 1000, 2000])
  })

  it.skipIf(!hasLibrary)('follows repeats and endings in a real score without gaps', async () => {
    const s = await load('lieder/lc5001880.mxl')
    expect(s.measures.length).toBe(17)
    expect(s.measures.filter((m) => m.pass === 2).length).toBe(7)
    expect(s.notes.some((n) => n.id !== n.glyph)).toBe(true)
    const starts = [...new Set(s.notes.map((n) => n.onMs))]
    const gaps = starts.slice(1).map((t, i) => t - starts[i])
    expect(Math.max(...gaps)).toBeLessThan(3000)
    expect(s.endMs - starts[starts.length - 1]).toBeLessThan(5000)
  })
})

