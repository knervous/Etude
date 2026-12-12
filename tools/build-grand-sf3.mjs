#!/usr/bin/env node
// Builds the concert grand, soundfonts/SalamanderGrand.sf3 (gitignored), from the FreePats SF2 of the
// Salamander Grand Piano V3 by Alexander Holm (CC-BY 3.0): https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html
// It keeps 7 of the 16 velocity layers in stereo, ends each sample once it has decayed below -60 dBFS (at most
// 8 s, with a fade), and compresses it to 32 kHz Ogg Vorbis with ffmpeg (libvorbis), which must be on the PATH.
// SpessaSynth then plays notes from the new file to check that every layer sounds and a loud chord does not clip.
// Usage: node tools/build-grand-sf3.mjs <SalamanderGrandPiano-V3+20200602.sf2>
//   [--layers=7] [--seconds=8] [--rate=32000] [--quality=3] [--velocity=360] [--attenuation=50]
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { BasicPreset, BasicSoundBank, Modulator, SoundBankLoader, SpessaSynthProcessor } from 'spessasynth_core'

const root = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const source = args.find((arg) => !arg.startsWith('--'))
if (!source) throw new Error('Usage: node tools/build-grand-sf3.mjs <SalamanderGrandPiano-V3+20200602.sf2> [--layers=7] [--seconds=8] [--rate=32000] [--quality=3] [--velocity=360] [--attenuation=50]')
const option = (name, fallback) => Number(args.find((arg) => arg.startsWith('--' + name + '='))?.split('=')[1] ?? fallback)
const layerCount = option('layers', 7)
const maxSeconds = option('seconds', 8)
const rate = option('rate', 32000)
const quality = option('quality', 3)
// The recorded layers already get louder, so the usual velocity attenuation (960 cB) would count the dynamics twice.
const velocityAmount = option('velocity', 360)
// Brings the piano to GeneralUser's level around velocity 80, which leaves headroom for loud pedalled chords (cB).
const attenuation = option('attenuation', 50)
const out = join(root, 'soundfonts', 'SalamanderGrand.sf3')
// Tails below this are inaudible under the velocity attenuation, and Vorbis spends bits on them all the same.
const floor = 10 ** (-60 / 20)

const file = readFileSync(source)
const bank = SoundBankLoader.fromArrayBuffer(file.byteOffset === 0 && file.buffer.byteLength === file.length ? file.buffer : new Uint8Array(file).buffer, { copySampleData: false })
const piano = bank.presets.find((preset) => preset.program === 0 && preset.bankMSB === 0 && !preset.isGMGSDrum)
const instrument = piano?.zones.length === 1 ? piano.zones[0].instrument : undefined
if (bank.presets.length !== 1 || !instrument) throw new Error('Expected the FreePats SF2: one piano preset with one instrument.')

// Keep the layers spread most evenly from the softest to the loudest, each taking the velocities nearest it.
const layers = [...new Map(instrument.zones.map((zone) => [zone.velRange.min, zone.velRange.max]))].sort((a, b) => a[0] - b[0])
if (layers.length < layerCount) throw new Error('The SF2 has only ' + layers.length + ' velocity layers.')
const centre = ([min, max]) => (min + max) / 2
const kept = []
for (let i = 0; i < layerCount; i++) {
  const target = centre(layers[0]) + (centre(layers.at(-1)) - centre(layers[0])) * i / (layerCount - 1)
  const nearest = layers.reduce((best, layer) => Math.abs(centre(layer) - target) < Math.abs(centre(best) - target) ? layer : best)
  if (!kept.includes(nearest)) kept.push(nearest)
}
const velocities = new Map(kept.map((layer, i) => [layer[0], {
  min: i === 0 ? 0 : Math.floor((centre(kept[i - 1]) + centre(layer)) / 2) + 1,
  max: i === kept.length - 1 ? 127 : Math.floor((centre(layer) + centre(kept[i + 1])) / 2),
}]))
for (let i = instrument.zones.length - 1; i >= 0; i--) {
  const zone = instrument.zones[i]
  const range = velocities.get(zone.velRange.min)
  if (range) zone.velRange = { ...range }
  else instrument.deleteZone(i, true)
}
bank.removeUnusedElements()
const covered = new Set(instrument.zones.flatMap((zone) => Array.from({ length: zone.keyRange.max - zone.keyRange.min + 1 }, (_, k) => zone.keyRange.min + k)))
for (let key = 21; key <= 108; key++) if (!covered.has(key)) throw new Error('Key ' + key + ' has no sample.')

// Each note's left and right samples, with the zone that plays them and the level of their first second.
const notes = []
for (const zone of instrument.zones) {
  const { sample } = zone
  if (notes.some((note) => note.samples.includes(sample))) continue
  const samples = sample.linkedSample ? [sample, sample.linkedSample] : [sample]
  const audio = samples.map((s) => s.getAudioData())
  const span = Math.min(sample.sampleRate, audio[0].length)
  let sum = 0
  for (const points of audio) for (let i = 0; i < span; i++) sum += points[i] * points[i]
  notes.push({ samples, audio, zone, level: 10 * Math.log10(sum / (span * audio.length)), gain: 0 })
}
// A recording far softer than the same layer on the keys either side (A7 in the softest layer is 15 dB down)
// would leave a hole in the keyboard: raise it to their level.
for (const note of notes) {
  const row = notes.filter((other) => other.zone.velRange.min === note.zone.velRange.min).sort((a, b) => a.zone.keyRange.min - b.zone.keyRange.min)
  const at = row.indexOf(note)
  const sides = [row[at - 1], row[at + 1]].filter(Boolean)
  const expected = sides.reduce((sum, side) => sum + side.level, 0) / sides.length
  if (note.level < expected - 9) {
    note.gain = expected - note.level
    console.log('Raised ' + note.samples[0].name + ' by ' + note.gain.toFixed(1) + ' dB to match its neighbours')
  }
}

function encode(points, sampleRate) {
  return new Promise((done, fail) => {
    const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-f', 'f32le', '-ar', String(sampleRate), '-ac', '1', '-i', 'pipe:0',
      '-ar', String(rate), '-c:a', 'libvorbis', '-q:a', String(quality), '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:a', '+bitexact', '-f', 'ogg', 'pipe:1'])
    const output = []
    const errors = []
    ffmpeg.stdout.on('data', (chunk) => output.push(chunk))
    ffmpeg.stderr.on('data', (chunk) => errors.push(chunk))
    ffmpeg.stdin.on('error', () => {})
    ffmpeg.on('error', (error) => fail(error.code === 'ENOENT' ? new Error('ffmpeg with libvorbis must be on the PATH.') : error))
    ffmpeg.on('close', (code) => code === 0 ? done(new Uint8Array(Buffer.concat(output))) : fail(new Error('ffmpeg failed: ' + Buffer.concat(errors))))
    ffmpeg.stdin.end(Buffer.from(points.buffer, points.byteOffset, points.byteLength))
  })
}

// A note's samples end together, after the last 50 ms above the floor.
async function compress({ samples, audio, gain }) {
  const sampleRate = samples[0].sampleRate
  const scale = 10 ** (gain / 20)
  const window = Math.round(sampleRate / 20)
  let end = 0
  for (let start = 0; start < audio[0].length; start += window) {
    let sum = 0
    let count = 0
    for (const points of audio) {
      for (let i = start; i < Math.min(start + window, points.length); i++) sum += points[i] * points[i]
      count += Math.min(window, points.length - start)
    }
    if (scale * Math.sqrt(sum / count) > floor) end = Math.min(start + window, audio[0].length)
  }
  end = Math.min(end, Math.round(maxSeconds * sampleRate))
  const fade = Math.min(Math.round(2 * sampleRate), Math.round(end / 4))
  const length = Math.round(end * rate / sampleRate)
  await Promise.all(samples.map(async (sample, c) => {
    const points = audio[c].slice(0, end)
    for (let i = 0; i < end; i++) points[i] *= scale
    for (let i = 0; i < fade; i++) points[end - fade + i] *= 0.5 + 0.5 * Math.cos(Math.PI * i / fade)
    sample.setRawData(await encode(points, sampleRate), length)
    sample.sampleRate = rate
    sample.loopStart = 0
    sample.loopEnd = length
  }))
  return end / sampleRate * samples.length
}

let seconds = 0
let next = 0
await Promise.all(Array.from({ length: Math.max(1, Math.floor(availableParallelism() / 2)) }, async () => {
  while (next < notes.length) {
    const note = notes[next++]
    const kept = await compress(note)
    seconds += kept
    note.audio = null
  }
}))

// Program 1 (bright acoustic piano) plays the same grand, so scores that ask for it get it too.
piano.name = 'Concert Grand'
instrument.name = 'Salamander Grand Piano'
const bright = new BasicPreset(bank)
bright.name = 'Concert Grand'
bright.program = 1
bright.createZone(instrument)
bank.addPresets(bright)
bank.flush()
if (attenuation) instrument.globalZone.setGenerator(48, attenuation)
const velocity = Modulator.copyFrom(bank.defaultModulators.find((mod) => mod.destination === 48 && mod.primarySource.toString().includes('noteOnVelocity')))
velocity.transformAmount = velocityAmount
instrument.globalZone.addModulators(velocity)
Object.assign(bank.soundBankInfo, {
  name: 'Salamander Grand Piano for Etude',
  engineer: 'Alexander Holm',
  copyright: 'Salamander Grand Piano V3 by Alexander Holm, CC-BY 3.0, http://creativecommons.org/licenses/by/3.0/',
  comment: 'Reduced and compressed for Etude from the FreePats SF2 (V3+20200602): ' + kept.length + ' of ' + layers.length +
    ' velocity layers, samples ended below -60 dBFS (at most ' + maxSeconds + ' s), ' + rate + ' Hz Ogg Vorbis q' + quality + '.',
})
mkdirSync(join(root, 'soundfonts'), { recursive: true })
writeFileSync(out, new Uint8Array(bank.writeSF3()))

// Check the written file: every layer of every tested key sounds and is louder than the one below, and a loud
// pedalled chord does not clip. GeneralUser's piano is measured alongside for the balance with the other parts.
await BasicSoundBank.ready
const load = (path) => SoundBankLoader.fromArrayBuffer(new Uint8Array(readFileSync(path)).buffer)
const grand = load(out)
const generalUser = load(join(root, 'soundfonts', 'GeneralUserGS.sf3'))
const dB = (x) => 20 * Math.log10(Math.max(x, 1e-10))

function render(banks, chord, { pedal = false, hold = 1, release = 0.5 } = {}) {
  const synth = new SpessaSynthProcessor(48000)
  for (const [id, soundBank] of banks) synth.soundBankManager.addSoundBank(soundBank, id)
  if (pedal) synth.controllerChange(0, 64, 127)
  const left = new Float32Array(Math.round((hold + release) * 48000))
  const right = new Float32Array(left.length)
  const started = performance.now()
  for (const [key, v] of chord) synth.noteOn(0, key, v)
  synth.process(left, right, 0, 128)
  const firstBlockMs = performance.now() - started
  for (let at = 128; at < left.length; at += 128) {
    if (at === Math.round(hold * 48000 / 128) * 128) for (const [key] of chord) synth.noteOff(0, key)
    synth.process(left, right, at, Math.min(128, left.length - at))
  }
  let peak = 0
  let sum = 0
  const span = Math.round(hold * 48000)
  for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
  for (let i = 0; i < span; i++) sum += left[i] * left[i] + right[i] * right[i]
  return { peak, rms: Math.sqrt(sum / (2 * span)), firstBlockMs }
}

const keys = [21, 33, 45, 57, 60, 69, 81, 93, 105, 108]
const tested = [...velocities.values()].map((range) => range.max)
const failures = []
let slowest = 0
console.log('RMS of the first second in dBFS, by key, at the top velocity of each layer: ' + tested.join(' ') + ' | GeneralUser at 62 80 127')
for (const key of keys) {
  const row = tested.map((v) => {
    const result = render([['grand', grand]], [[key, v]])
    slowest = Math.max(slowest, result.firstBlockMs)
    if (result.rms < 10 ** (-80 / 20)) failures.push('key ' + key + ' at velocity ' + v + ' is silent')
    if (result.peak >= 1) failures.push('key ' + key + ' at velocity ' + v + ' clips')
    return result.rms
  })
  for (let i = 1; i < row.length; i++) if (row[i] < row[i - 1]) failures.push('key ' + key + ' is softer at velocity ' + tested[i] + ' than ' + tested[i - 1])
  const reference = [62, 80, 127].map((v) => render([['main', generalUser]], [[key, v]]).rms)
  console.log(String(key).padStart(3) + ': ' + row.map((x) => dB(x).toFixed(1)).join(' ') + ' | ' + reference.map((x) => dB(x).toFixed(1)).join(' '))
}
const chord = [36, 48, 55, 60, 64, 67, 72, 76, 79, 84].map((key) => [key, 127])
const loud = render([['grand', grand]], chord, { pedal: true, hold: 3 })
const reference = render([['main', generalUser]], chord, { pedal: true, hold: 3 })
console.log('Pedalled ten-note chord at velocity 127: peak ' + dB(loud.peak).toFixed(1) + ' dBFS, RMS ' + dB(loud.rms).toFixed(1) + ' dBFS' +
  ' (GeneralUser: peak ' + dB(reference.peak).toFixed(1) + ', RMS ' + dB(reference.rms).toFixed(1) + ')')
if (loud.peak >= 1) failures.push('the loud chord clips')
console.log('Kept layers ' + kept.map((layer) => layer.join('-')).join(', ') + ' as velocities ' + tested.map((max, i) => (i ? tested[i - 1] + 1 : 0) + '-' + max).join(', '))
console.log(bank.samples.length + ' samples, ' + (seconds / 60).toFixed(1) + ' min of mono audio, ' + (seconds * rate * 4 / 2 ** 20).toFixed(0) +
  ' MiB once all decoded. Slowest first block (decoding included): ' + slowest.toFixed(1) + ' ms')
console.log('Wrote ' + out + ' (' + (readFileSync(out).length / 2 ** 20).toFixed(1) + ' MiB)')
if (failures.length) throw new Error('The concert grand failed its check:\n' + failures.join('\n'))
