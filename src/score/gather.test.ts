import { describe, expect, it } from 'vitest'
import { gatherScores, pickedFolder } from './gather'

/** A stored (uncompressed) ZIP of `files`, as the reader expects one (CRCs left at zero). */
function zip(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const parts: Uint8Array[] = []
  const directory: Uint8Array[] = []
  let offset = 0
  for (const file of files) {
    const name = new TextEncoder().encode(file.name)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint32(18, file.data.length, true)
    local.setUint32(22, file.data.length, true)
    local.setUint16(26, name.length, true)
    const entry = new DataView(new ArrayBuffer(46))
    entry.setUint32(0, 0x02014b50, true)
    entry.setUint32(20, file.data.length, true)
    entry.setUint32(24, file.data.length, true)
    entry.setUint16(28, name.length, true)
    entry.setUint32(42, offset, true)
    parts.push(new Uint8Array(local.buffer), name, file.data)
    directory.push(new Uint8Array(entry.buffer), name)
    offset += 30 + name.length + file.data.length
  }
  const size = directory.reduce((n, d) => n + d.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  const out = new Uint8Array(offset + size + 22)
  let at = 0
  for (const p of [...parts, ...directory, new Uint8Array(end.buffer)]) {
    out.set(p, at)
    at += p.length
  }
  return out
}
const bytes = (text: string) => new TextEncoder().encode(text)
const text = (data: ArrayBuffer) => new TextDecoder().decode(data)

describe('gatherScores', () => {
  it('finds the scores in a zip, in its folders and in a zip inside it, and passes over the rest', async () => {
    const inner = zip([{ name: 'deep.mid', data: bytes('MThd deep') }])
    const outer = zip([
      { name: 'EQ/qeynos.mid', data: bytes('MThd qeynos') },
      { name: 'EQ/readme.txt', data: bytes('hello') },
      { name: '__MACOSX/EQ/._qeynos.mid', data: bytes('fork') },
      { name: 'EQ/more.zip', data: inner },
      { name: 'EQ/empty.mid', data: new Uint8Array(0) },
      { name: 'Song.musicxml', data: bytes('<score-partwise/>') },
    ])
    const { scores, skipped } = await gatherScores([{ file: new File([outer], 'Ultimate EQ MIDI.zip') }])
    expect(scores.map((s) => [s.name, s.from, s.path, text(s.data)])).toEqual([
      ['qeynos.mid', 'Ultimate EQ MIDI.zip', 'EQ/qeynos.mid', 'MThd qeynos'],
      ['deep.mid', 'Ultimate EQ MIDI.zip', 'EQ/more.zip/deep.mid', 'MThd deep'],
      ['Song.musicxml', 'Ultimate EQ MIDI.zip', 'Song.musicxml', '<score-partwise/>'],
    ])
    expect(skipped).toBe(2)
  })

  it('takes score files as they are and counts the others', async () => {
    const { scores, skipped } = await gatherScores([
      { file: new File([bytes('X:1')], 'tune.abc') },
      { file: new File([bytes('nope')], 'photo.jpg') },
      { file: new File([zip([{ name: 'a.mei', data: bytes('<mei/>') }])], 'pack.zip'), from: 'Scores', path: 'sub/pack.zip' },
    ])
    expect(scores.map((s) => [s.name, s.from, s.path])).toEqual([['tune.abc', null, 'tune.abc'], ['a.mei', 'Scores', 'sub/pack.zip/a.mei']])
    expect(skipped).toBe(1)
  })
})

describe('pickedFolder', () => {
  it('names each file by its folder and its path inside it', () => {
    const file = new File(['x'], 'b.mid')
    Object.defineProperty(file, 'webkitRelativePath', { value: 'EQ MIDI/zone/b.mid' })
    expect(pickedFolder([file]).map((p) => [p.from, p.path])).toEqual([['EQ MIDI', 'zone/b.mid']])
  })
})
