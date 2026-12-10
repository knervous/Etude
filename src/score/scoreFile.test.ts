import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { VerovioToolkit } from 'verovio/esm'
import createVerovioModule from 'verovio/wasm'
import { decodeText, extensionOf, fileTitle, fromFirstTune, isLocalId, isZip, localPiece, localPieceId, readHeader, scoreFileProblem } from './scoreFile'
import { loadInto } from './verovio'

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer
const raw = (...b: number[]) => new Uint8Array(b).buffer as ArrayBuffer

const musicXml = (head: string) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">${head}
<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes>
<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part>
</score-partwise>`

async function headerOf(data: ArrayBuffer, name: string) {
  const tk = new VerovioToolkit(await createVerovioModule())
  if (!loadInto(tk, data, name)) return null
  return readHeader(tk.getMEI())
}

describe('scoreFileProblem', () => {
  it('accepts MusicXML, MXL, MEI and ABC whatever the case of the extension', () => {
    for (const name of ['a.musicxml', 'b.XML', 'c.mxl', 'd.mei', 'e.abc', 'f.Abc', 'folder.v2/g.MusicXML']) expect(scoreFileProblem(name, 10)).toBeNull()
  })

  it('accepts MIDI files, which are converted to notation, and marks them as converted', () => {
    expect(scoreFileProblem('song.mid', 10)).toBeNull()
    expect(scoreFileProblem('song.MIDI', 10)).toBeNull()
    expect(localPiece('local/1', 'song.mid').credit).toMatch(/^Converted from MIDI/)
    expect(localPiece('local/2', 'song.musicxml').credit).toBeNull()
  })

  it('turns away other files, empty files and huge ones', () => {
    expect(scoreFileProblem('notes.pdf')).toBe('notes.pdf is not a score Étude can open. Étude reads MusicXML, MXL, MEI, ABC and MIDI files.')
    expect(scoreFileProblem('README')).toMatch(/not a score/)
    expect(scoreFileProblem('a.musicxml', 0)).toBe('a.musicxml is empty.')
    expect(scoreFileProblem('a.mxl', 51 * 1024 * 1024)).toMatch(/too large/)
  })

  it('reads extensions and titles from names', () => {
    expect(extensionOf('Sonata.Op.2.MXL')).toBe('.mxl')
    expect(extensionOf('noext')).toBe('')
    expect(extensionOf('dir.d/noext')).toBe('')
    expect(fileTitle('C:\\scores\\Für Elise.musicxml')).toBe('Für Elise')
    expect(fileTitle('minuet.in.g.mxl')).toBe('minuet.in.g')
    expect(fileTitle('.abc')).toBe('.abc')
  })
})

describe('localPieceId', () => {
  it('is the start of the SHA-256 of the bytes, the same each time', async () => {
    // SHA-256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
    expect(await localPieceId(bytes('abc'))).toBe('local/ba7816bf8f01cfea')
    expect(await localPieceId(bytes('abc'))).toBe(await localPieceId(bytes('abc')))
    expect(await localPieceId(bytes('abd'))).not.toBe(await localPieceId(bytes('abc')))
    expect(isLocalId('local/ba7816bf8f01cfea')).toBe(true)
    expect(isLocalId('opentiles/ode-to-joy')).toBe(false)
  })
})

describe('file bytes', () => {
  it('knows a zip by its signature', () => {
    expect(isZip(raw(0x50, 0x4b, 3, 4, 0))).toBe(true)
    expect(isZip(bytes('<?xml'))).toBe(false)
    expect(isZip(raw(0x50))).toBe(false)
  })

  it('decodes UTF-8 and UTF-16 with a byte-order mark', () => {
    expect(decodeText(bytes('<a>é</a>'))).toBe('<a>é</a>')
    expect(decodeText(raw(0xef, 0xbb, 0xbf, 0x3c, 0x61, 0x3e))).toBe('<a>')
    expect(decodeText(raw(0xff, 0xfe, 0x3c, 0, 0xe9, 0, 0x3e, 0))).toBe('<é>')
    expect(decodeText(raw(0xfe, 0xff, 0, 0x3c, 0, 0xe9, 0, 0x3e))).toBe('<é>')
  })

  it('starts ABC at its first tune', () => {
    expect(fromFirstTune('X:1\nT:A\n')).toBe('X:1\nT:A\n')
    expect(fromFirstTune('%abc-2.1\n\nX:1\n')).toBe('%abc-2.1\n\nX:1\n')
    expect(fromFirstTune('\n% my tunes\n\nX:1\nT:A\n')).toBe('X:1\nT:A\n')
    expect(fromFirstTune('T:no tune number')).toBe('T:no tune number')
  })
})

describe('readHeader', () => {
  it('prefers the work title and the main title, and finds the composer', () => {
    expect(readHeader(`<mei><meiHead><fileDesc><titleStmt><title>Encoding of a sonata</title>
      <respStmt><persName role="encoder">E</persName></respStmt></titleStmt></fileDesc>
      <workList><work><title type="subtitle">in C</title><title type="main">Sonate</title>
      <composer><persName>W. A. Mozart</persName></composer></work></workList></meiHead><music/></mei>`))
      .toEqual({ title: 'Sonate', composer: 'W. A. Mozart' })
  })

  it('falls back to the file description, decodes entities and skips empty or placeholder text', () => {
    expect(readHeader(`<meiHead><fileDesc><titleStmt><title /><title type="subordinate">Op. 2</title>
      <respStmt><persName role="composer">Clara &amp; Robert</persName></respStmt></titleStmt></fileDesc></meiHead>`))
      .toEqual({ title: 'Op. 2', composer: 'Clara & Robert' })
    expect(readHeader(`<meiHead><fileDesc><titleStmt><title>Untitled score</title>
      <respStmt><persName role="composer">Composer / arranger</persName></respStmt></titleStmt></fileDesc></meiHead>`))
      .toEqual({ title: '', composer: '' })
    expect(readHeader('<meiHead><fileDesc><titleStmt><title>Ch&#xe8;re &#233;toile</title></titleStmt></fileDesc></meiHead>').title).toBe('Chère étoile')
    expect(readHeader('')).toEqual({ title: '', composer: '' })
  })

  it('gives a file without a title its file name', () => {
    expect(localPiece('local/0', 'my-piece.abc', '<meiHead><fileDesc><titleStmt><title /></titleStmt></fileDesc></meiHead>')).toMatchObject({
      id: 'local/0', title: 'my-piece', composer: '', source: 'Your file', sourceUrl: '', file: 'my-piece.abc', difficulty: null,
    })
  })
})

describe('opening files with Verovio', () => {
  it('reads the titles and composer of MusicXML, ABC and MEI files', async () => {
    expect(await headerOf(bytes(musicXml(`<work><work-title>Sonata</work-title></work><movement-title>I. Allegro</movement-title>
      <identification><creator type="composer">J. Haydn</creator><creator type="lyricist">L</creator></identification>`)), 'a.musicxml'))
      .toEqual({ title: 'I. Allegro', composer: 'J. Haydn' })
    expect(await headerOf(bytes(musicXml('<work><work-title>Only a work title</work-title></work>')), 'a.xml'))
      .toEqual({ title: 'Only a work title', composer: '' })
    expect(await headerOf(bytes(musicXml('')), 'a.xml')).toEqual({ title: '', composer: '' })
    expect(await headerOf(bytes('% from my tune book\n\nX:1\nT:Speed the Plough\nT:Second title\nC:Trad.\nM:4/4\nL:1/8\nK:G\nGABc dedB|\n'), 'tune.abc'))
      .toEqual({ title: 'Speed the Plough', composer: 'Trad.' })
    expect(await headerOf(bytes(`<?xml version="1.0" encoding="UTF-8"?><mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.0">
      <meiHead><fileDesc><titleStmt><title>Lied</title><composer>F. Schubert</composer></titleStmt><pubStmt/></fileDesc></meiHead>
      <music><body><mdiv><score><scoreDef><staffGrp><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/></staffGrp></scoreDef>
      <section><measure n="1"><staff n="1"><layer n="1"><note pname="c" oct="4" dur="1"/></layer></staff></measure></section></score></mdiv></body></music></mei>`), 'lied.mei'))
      .toEqual({ title: 'Lied', composer: 'F. Schubert' })
  })

  it('opens compressed MusicXML by its contents and UTF-16 text, and refuses what is not a score', async () => {
    const mxl = zipSync({
      'META-INF/container.xml': strToU8('<?xml version="1.0"?><container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>'),
      'score.xml': strToU8(musicXml('<movement-title>Zipped</movement-title>')),
    })
    expect(await headerOf(mxl.buffer as ArrayBuffer, 'misnamed.musicxml')).toEqual({ title: 'Zipped', composer: '' })
    const utf16 = new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([...musicXml('<movement-title>Grüße</movement-title>')].map((c) => c.charCodeAt(0))).buffer)])
    expect(await headerOf(utf16.buffer, 'utf16.musicxml')).toEqual({ title: 'Grüße', composer: '' })
    // Verovio's zip reader throws on bytes that are not a zip: an .mxl that is not one is refused before it gets there.
    expect(await headerOf(bytes('not a zip'), 'broken.mxl')).toBeNull()
    expect(await headerOf(bytes('just some words'), 'words.abc')).toBeNull()
    expect(await headerOf(bytes('<?xml version="1.0"?><html><body/></html>'), 'page.xml')).toBeNull()
  })
})
