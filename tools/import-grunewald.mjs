import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import entry from '../src/featured.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '..')
const eltania = resolve(process.argv[2] ?? join(root, '..', 'eltania'))
const source = join(eltania, 'audio/music/projects/EltaniaTheme/Grunewald.rpp')
const recording = join(eltania, 'client/public/world/music/grunewald.mp3')
const library = join(root, 'library')
const project = readFileSync(source, 'utf8')
const [, tempo, beats, beatType] = project.match(/^\s*TEMPO (\d+) (\d+) (\d+)/m) ?? []
if (!tempo || beats !== '3' || beatType !== '4') throw new Error('Expected the Grunewald project in 3/4.')

// Transcribe the active piano MIDI clips. Quantize to sixteenths, and simplify
// performed releases to readable two-staff notation for sight-reading.
const divisions = 4
const bar = 3 * divisions
const notes = []
let length = 0
const clips = project.matchAll(/<ITEM\s+POSITION ([\d.]+)\s+LOOP 0\s+LENGTH ([\d.]+)\s+NAME "[^"]+"\s+SOFFS 0\.0+\s+IGUID [^\r\n]+\s+<SOURCE MIDI\s+HASDATA 1 (\d+) QN([\s\S]*?)\r?\n\s+GUID /g)
for (const [, position, duration, ppq, events] of clips) {
  const toUnits = (seconds) => Math.round(Number(seconds) * Number(tempo) / 60 * divisions)
  const offset = toUnits(position)
  const clipLength = toUnits(duration)
  length = Math.max(length, offset + clipLength)
  let tick = 0
  const held = new Map()
  for (const [, delay, status, key, value] of events.matchAll(/^\s*E (\d+) ([0-9a-f]{2}) ([0-9a-f]{2}) ([0-9a-f]{2})/gim)) {
    tick += Number(delay)
    const type = parseInt(status, 16) >> 4
    const pitch = parseInt(key, 16)
    const velocity = parseInt(value, 16)
    if (type === 9 && velocity) held.set(pitch, tick)
    else if ((type === 8 || type === 9) && held.has(pitch)) {
      const start = held.get(pitch)
      held.delete(pitch)
      const at = Math.round(start / Number(ppq) * divisions)
      const end = Math.min(clipLength, Math.round(tick / Number(ppq) * divisions))
      if (at < clipLength) notes.push({ at: offset + at, duration: Math.max(1, end - at), pitch })
    }
  }
}
if (!notes.length || !length || length % bar) throw new Error('Could not transcribe the Grunewald piano clips.')

const pitchNames = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
const values = [[12, 'half', true], [8, 'half'], [6, 'quarter', true], [4, 'quarter'], [3, 'eighth', true], [2, 'eighth'], [1, '16th']]

function notation(duration, staff, chord, at) {
  const output = []
  while (duration > 0) {
    // Rests off the beat finish that beat before crossing to the next.
    const limit = !chord.length && at % divisions ? Math.min(duration, divisions - at % divisions) : duration
    const [units, type, dotted] = values.find(([n]) => n <= limit)
    for (const [i, pitch] of (chord.length ? chord : [null]).entries()) {
      const name = pitch === null ? '' : pitchNames[pitch % 12]
      const alter = name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0
      const symbol = pitch === null ? '<rest/>' : '<pitch><step>' + name[0] + '</step>' +
        (alter ? '<alter>' + alter + '</alter>' : '') + '<octave>' + (Math.floor(pitch / 12) - 1) + '</octave></pitch>'
      output.push('<note>' + (i ? '<chord/>' : '') + symbol + '<duration>' + units + '</duration><voice>' + staff +
        '</voice><type>' + type + '</type>' + (dotted ? '<dot/>' : '') + '<staff>' + staff + '</staff></note>')
    }
    at += units
    duration -= units
  }
  return output.join('\n')
}

function writeStaff(staff, start) {
  const groups = new Map()
  for (const note of notes) {
    if ((note.pitch >= 60 ? 1 : 2) !== staff || note.at < start || note.at >= start + bar) continue
    if (!groups.has(note.at)) groups.set(note.at, [])
    groups.get(note.at).push(note)
  }
  const times = [...groups.keys()].sort((a, b) => a - b)
  let cursor = start
  const output = []
  for (const [i, at] of times.entries()) {
    if (cursor < at) output.push(notation(at - cursor, staff, [], cursor))
    const chord = groups.get(at)
    const gap = (times[i + 1] ?? start + bar) - at
    const goal = Math.max(...chord.map((n) => n.duration))
    const [duration] = values.find(([n]) => n <= Math.min(gap, goal))
    output.push(notation(duration, staff, chord.map((n) => n.pitch).sort((a, b) => a - b), at))
    cursor = at + duration
  }
  if (cursor < start + bar) output.push(notation(start + bar - cursor, staff, [], cursor))
  return output.join('\n')
}

const attributes = '<attributes><divisions>4</divisions><key><fifths>-1</fifths><mode>minor</mode></key>' +
  '<time><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves>' +
  '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>' +
  '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>' + tempo +
  '</per-minute></metronome></direction-type><staff>1</staff><sound tempo="' + tempo + '"/></direction>'
const measures = []
for (let start = 0; start < length; start += bar) {
  measures.push('<measure number="' + (measures.length + 1) + '">\n' + (start ? '' : attributes + '\n') +
    writeStaff(1, start) + '\n<backup><duration>' + bar + '</duration></backup>\n' +
    writeStaff(2, start) + '\n</measure>')
}

const composer = entry.composer.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const score = '<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0">\n' +
  '<work><work-title>Grunewald</work-title></work>\n' +
  '<identification><creator type="composer">' + composer + '</creator></identification>\n' +
  '<part-list><score-part id="P1"><part-name>Piano</part-name>' +
  '<score-instrument id="I1"><instrument-name>Piano</instrument-name></score-instrument>' +
  '<midi-instrument id="I1"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument>' +
  '</score-part></part-list>\n<part id="P1">\n' + measures.join('\n') + '\n</part>\n</score-partwise>\n'

const index = join(library, 'index.json')
const catalogue = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')).pieces : []
mkdirSync(join(library, 'eltania'), { recursive: true })
mkdirSync(join(root, 'recordings'), { recursive: true })
copyFileSync(recording, join(root, 'recordings', 'grunewald.mp3'))
writeFileSync(join(library, entry.file), score)
writeFileSync(index, JSON.stringify({ pieces: [entry, ...catalogue.filter((piece) => piece.id !== entry.id)] }, null, 2) + '\n')
console.log('Imported Grunewald (' + measures.length + ' bars) and the Eltania master.')
