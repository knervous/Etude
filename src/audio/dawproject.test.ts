import { describe, expect, it } from 'vitest'
import { parseProject, readDawProject } from './dawproject'
import { EFFECTS } from './effectsCatalog'
import { planPartStrips, planStudio, ROOM_BUS } from './studioPlan'
import { WEB_EFFECTS } from './webDevices'
import { parseXml } from './xml'
import { readZip } from '../zip'

const EFFECT_TYPES = [...WEB_EFFECTS, ...EFFECTS]

/** The mixer part of the example project in DAWproject's README (MIT, Bitwig), saved by Bitwig Studio 5.0. */
const BITWIG = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project version="1.0">
  <Application name="Bitwig Studio" version="5.0"/>
  <Transport>
    <Tempo max="666.000000" min="20.000000" unit="bpm" value="149.000000" id="id0" name="Tempo"/>
  </Transport>
  <Structure>
    <Track contentType="notes" loaded="true" id="id2" name="Bass" color="#a2eabf">
      <Channel audioChannels="2" destination="id15" role="regular" solo="false" id="id3">
        <Devices>
          <ClapPlugin deviceID="org.surge-synth-team.surge-xt" deviceName="Surge XT" deviceRole="instrument" loaded="true" id="id7" name="Surge XT">
            <Parameters/>
            <Enabled value="true" id="id8" name="On/Off"/>
            <State path="plugins/d19b1f6e-bbb6-42fe-a6c9-54b41d97a05d.clap-preset"/>
          </ClapPlugin>
        </Devices>
        <Mute value="false" id="id6" name="Mute"/>
        <Pan max="1.000000" min="0.000000" unit="normalized" value="0.500000" id="id5" name="Pan"/>
        <Volume max="2.000000" min="0.000000" unit="linear" value="0.659140" id="id4" name="Volume"/>
      </Channel>
    </Track>
    <Track contentType="audio" loaded="true" id="id9" name="Drumloop" color="#b53bba">
      <Channel audioChannels="2" destination="id15" role="regular" solo="false" id="id10">
        <Volume max="2.000000" min="0.000000" unit="linear" value="0.177125" id="id11" name="Volume"/>
      </Channel>
    </Track>
    <Track contentType="audio notes" loaded="true" id="id14" name="Master">
      <Channel audioChannels="2" role="master" solo="false" id="id15">
        <Volume max="2.000000" min="0.000000" unit="linear" value="1.000000" id="id16" name="Volume"/>
      </Channel>
    </Track>
  </Structure>
  <Arrangement id="id19"/>
</Project>`

/** A fuller mixer: generic devices, plug-ins, an effect return, a submix and sends. */
const STUDIO = `<?xml version="1.0" encoding="UTF-8"?>
<!-- written by hand for the tests -->
<Project version="1.0">
  <Application name="Studio One" version="6.5"/>
  <Transport><Tempo unit="bpm" value="100"/></Transport>
  <Structure>
    <Track contentType="notes" id="t1" name="Piano &amp; Keys">
      <Channel id="c1" role="regular" destination="c4">
        <Devices>
          <Vst3Plugin deviceName="Pianoteq 8" deviceVendor="Modartt" deviceRole="instrument" deviceID="ABCD"/>
          <Equalizer deviceName="Pro EQ" deviceRole="audioFX">
            <Band type="highPass" order="4"><Freq unit="hertz" value="40"/><Q unit="linear" value="0.7"/></Band>
            <Band type="bell"><Freq unit="hertz" value="2500"/><Gain unit="decibel" value="-3"/><Q unit="linear" value="1.4"/><Enabled value="false"/></Band>
          </Equalizer>
          <Compressor deviceName="Compressor" deviceRole="audioFX">
            <Threshold unit="decibel" value="-20"/><Ratio unit="linear" value="4"/>
            <Attack unit="seconds" value="0.005"/><Release unit="seconds" value="0.2"/><AutoMakeup value="true"/>
          </Compressor>
          <Vst3Plugin deviceName="SPAN" deviceRole="analyzer"/>
          <Vst3Plugin deviceName="Melodyne" deviceVendor="Celemony" deviceRole="audioFX"/>
        </Devices>
        <Pan unit="normalized" min="0" max="1" value="0.25"/>
        <Volume unit="decibel" value="-6"/>
        <Sends>
          <Send destination="c3" type="post"><Volume unit="linear" value="0.5"/></Send>
          <Send destination="c9" type="pre"><Volume unit="decibel" value="-12"/></Send>
        </Sends>
      </Channel>
    </Track>
    <Track contentType="notes" id="t2" name="Strings">
      <Channel id="c2" role="regular" destination="c4">
        <Devices>
          <ClapPlugin deviceName="Surge XT" deviceRole="instrument" deviceID="org.surge-synth-team.surge-xt"/>
          <ClapPlugin deviceName="Reverb" deviceRole="audioFX" deviceID="uk.co.signalsmith.basics.reverb"><State path="plugins/reverb.clap-preset"/></ClapPlugin>
          <Vst2Plugin deviceName="Galactic3" deviceRole="audioFX"/>
        </Devices>
        <Mute value="true"/>
      </Channel>
    </Track>
    <Track contentType="audio" id="t3" name="Hall">
      <Channel id="c3" role="effect" destination="c5">
        <Devices><Vst3Plugin deviceName="ValhallaRoom" deviceVendor="Valhalla DSP" deviceRole="audioFX"/></Devices>
        <Sends><Send destination="c1"><Volume unit="decibel" value="-10"/></Send></Sends>
      </Channel>
    </Track>
    <Track contentType="tracks" id="t4" name="Keys group">
      <Channel id="c4" role="submix" destination="c5"/>
    </Track>
    <Track contentType="audio notes" id="t5" name="Master">
      <Channel id="c5" role="master">
        <Devices><Limiter deviceName="Limiter" deviceRole="audioFX"><Threshold unit="decibel" value="-0.3"/></Limiter></Devices>
        <Volume unit="linear" value="0.5"/>
      </Channel>
    </Track>
  </Structure>
</Project>`

const METADATA = '<?xml version="1.0"?><MetaData><Title>Evening &lt;Mix&gt;</Title><Artist>Someone</Artist></MetaData>'

/** A ZIP of `files`, stored or deflated, as a DAW would write it (CRCs left at zero; the reader ignores them). */
async function makeZip(files: { name: string; text: string; deflate?: boolean }[]): Promise<Blob> {
  const parts: Uint8Array[] = []
  const directory: Uint8Array[] = []
  let offset = 0
  for (const file of files) {
    const raw = new TextEncoder().encode(file.text)
    const data = file.deflate
      ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
      : raw
    const name = new TextEncoder().encode(file.name)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(8, file.deflate ? 8 : 0, true)
    local.setUint32(18, data.length, true)
    local.setUint32(22, raw.length, true)
    local.setUint16(26, name.length, true)
    const entry = new DataView(new ArrayBuffer(46))
    entry.setUint32(0, 0x02014b50, true)
    entry.setUint16(10, file.deflate ? 8 : 0, true)
    entry.setUint32(20, data.length, true)
    entry.setUint32(24, raw.length, true)
    entry.setUint16(28, name.length, true)
    entry.setUint32(42, offset, true)
    parts.push(new Uint8Array(local.buffer), name, data)
    directory.push(new Uint8Array(entry.buffer), name)
    offset += 30 + name.length + data.length
  }
  const size = directory.reduce((n, d) => n + d.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, ...directory, new Uint8Array(end.buffer)] as BlobPart[])
}

describe('parseXml', () => {
  it('reads elements, attributes, entities and text, and skips comments', () => {
    const doc = parseXml('<?xml version="1.0"?><!-- note --><a x="1 &amp; 2" y=\'&#65;\'><b/><c>hi &lt;there&gt;</c><![CDATA[<raw>]]></a>')
    expect(doc.name).toBe('a')
    expect(doc.attrs).toEqual({ x: '1 & 2', y: 'A' })
    expect(doc.children.map((c) => c.name)).toEqual(['b', 'c'])
    expect(doc.children[1].text).toBe('hi <there>')
    expect(doc.text).toBe('<raw>')
  })

  it('keeps a > inside a quoted value', () => {
    expect(parseXml('<a title="x > y"/>').attrs.title).toBe('x > y')
  })
})

describe('parseProject', () => {
  it('reads Bitwig’s example mixer', () => {
    const project = parseProject(BITWIG)
    expect(project.application).toBe('Bitwig Studio 5.0')
    expect(project.tempo).toBe(149)
    const [bass, loop, master] = project.tracks
    expect(bass.name).toBe('Bass')
    expect(bass.content).toEqual(['notes'])
    expect(bass.channel?.volumeDb).toBeCloseTo(-3.62, 2)
    expect(bass.channel?.pan).toBe(0)
    expect(bass.channel?.destination).toBe('id15')
    expect(bass.channel?.devices[0]).toMatchObject({
      format: 'CLAP', kind: 'plugin', role: 'instrument', name: 'Surge XT', id: 'org.surge-synth-team.surge-xt',
      state: 'plugins/d19b1f6e-bbb6-42fe-a6c9-54b41d97a05d.clap-preset', on: true,
    })
    expect(loop.channel?.volumeDb).toBeCloseTo(-15.03, 2)
    expect(master.channel?.role).toBe('master')
  })

  it('reads generic devices, sends, roles and the title', () => {
    const project = parseProject(STUDIO, METADATA)
    expect(project.title).toBe('Evening <Mix>')
    const piano = project.tracks[0].channel
    expect(project.tracks[0].name).toBe('Piano & Keys')
    expect(piano?.pan).toBe(-0.5)
    expect(piano?.volumeDb).toBe(-6)
    expect(piano?.sends).toEqual([
      { to: 'c3', levelDb: expect.closeTo(-6.02, 2) as number, pre: false, on: true },
      { to: 'c9', levelDb: -12, pre: true, on: true },
    ])
    const [, eq, comp] = piano?.devices ?? []
    expect(eq.kind).toBe('equalizer')
    expect(eq.bands).toEqual([
      { type: 'highPass', freq: 40, gain: 0, q: 0.7, order: 4, on: true },
      { type: 'bell', freq: 2500, gain: -3, q: 1.4, order: 2, on: false },
    ])
    expect(comp.settings).toEqual({ threshold: -20, ratio: 4, attack: 0.005, release: 0.2, autoMakeup: 1 })
    expect(project.tracks.map((t) => t.channel?.role)).toEqual(['regular', 'regular', 'effect', 'submix', 'master'])
  })

  it('refuses XML that isn’t a project', () => {
    expect(() => parseProject('<Other/>')).toThrow('not a DAWproject')
  })
})

describe('readDawProject', () => {
  it('reads project.xml, metadata.xml and plug-in states from the archive, stored or deflated', async () => {
    const zip = await makeZip([
      { name: 'metadata.xml', text: METADATA },
      { name: 'project.xml', text: STUDIO, deflate: true },
      { name: 'plugins/reverb.clap-preset', text: 'STATE' },
      { name: 'audio/', text: '' },
    ])
    const entries = await readZip(zip)
    expect([...entries.keys()]).toEqual(['metadata.xml', 'project.xml', 'plugins/reverb.clap-preset'])
    const opened = await readDawProject(zip)
    expect(opened.project.title).toBe('Evening <Mix>')
    expect(opened.project.tracks).toHaveLength(5)
    expect(new TextDecoder().decode((await opened.readFile('plugins/reverb.clap-preset')) ?? undefined)).toBe('STATE')
    expect(await opened.readFile('plugins/missing')).toBeNull()
  })

  it('says so when the file is not an archive or has no project', async () => {
    await expect(readDawProject(new Blob(['hello']))).rejects.toThrow('Choose a .dawproject file')
    await expect(readDawProject(await makeZip([{ name: 'song.xml', text: '<x/>' }]))).rejects.toThrow('no project.xml')
  })
})

describe('planStudio', () => {
  it('makes a strip for the instrument track and leaves out the audio track', async () => {
    const plan = await planStudio(parseProject(BITWIG), 'Song.dawproject', EFFECT_TYPES)
    expect(plan.name).toBe('Song')
    expect(plan.from).toBe('Bitwig Studio 5.0')
    expect(plan.strips).toHaveLength(1)
    expect(plan.strips[0]).toMatchObject({
      id: 'id2', name: 'Bass', bus: false, output: null, pan: 0,
      instrument: { from: 'Surge XT (CLAP)', sound: 'Bass', program: 33 },
      useSound: true,
    })
    expect(plan.ignored).toEqual(['Drumloop (audio track)'])
    expect(plan.master.volumeDb).toBe(0)
  })

  it('maps devices: generic ones with settings, same plug-ins, stand-ins, and what it skips', async () => {
    const files: Record<string, string> = { 'plugins/reverb.clap-preset': 'STATE' }
    const plan = await planStudio(parseProject(STUDIO, METADATA), 'x.dawproject', EFFECT_TYPES,
      async (path) => (files[path] ? new TextEncoder().encode(files[path]) : null))
    const [piano, strings, hall, group] = plan.strips
    expect(plan.name).toBe('Evening <Mix>')

    expect(piano.instrument).toEqual({ from: 'Pianoteq 8 (VST3)', sound: 'Piano', program: 0 })
    expect(piano.chain.map((e) => [e.key, e.note])).toEqual([
      ['web.eq', 'Pro EQ, with its settings'],
      ['web.compressor', 'Compressor, with its settings'],
    ])
    expect(JSON.parse(atob(piano.chain[0].state ?? '')).bands[0]).toMatchObject({ type: 'highPass', freq: 40, order: 4 })
    expect(JSON.parse(atob(piano.chain[1].state ?? ''))).toMatchObject({ threshold: -20, ratio: 4, autoMakeup: 1 })
    expect(piano.skipped).toEqual(['SPAN (VST3) (meter)', 'Melodyne (VST3) (no web match)'])
    // Its pre-fader send to c9 names no channel in the project, so it goes.
    expect(piano.sends).toEqual([{ to: 't3', levelDb: expect.closeTo(-6.02, 2) as number, pre: false }])
    expect(piano.output).toBe('t4')

    expect(strings.mute).toBe(true)
    expect(strings.instrument).toEqual({ from: 'Surge XT (CLAP)', sound: 'Strings', program: 48 })
    expect(strings.chain.map((e) => [e.key, e.note, e.state])).toEqual([
      ['signalsmith.reverb', 'Reverb (CLAP), same plug-in', btoa('STATE')],
      ['airwindows.Galactic3', 'Galactic3 (VST2), same effect, default settings', null],
    ])

    expect(hall).toMatchObject({ bus: true, output: null })
    expect(hall.chain.map((e) => e.key)).toEqual(['airwindows.kWoodRoom'])
    // Sends feed buses only, so Hall's send back to the piano goes.
    expect(hall.sends).toEqual([])
    expect(group).toMatchObject({ bus: true, name: 'Keys group', output: null })

    expect(plan.master.volumeDb).toBeCloseTo(-6.02, 2)
    expect(plan.master.chain.map((e) => [e.key, JSON.parse(atob(e.state ?? '')).threshold])).toEqual([['web.limiter', -0.3]])
  })
})

describe('planStudio routing', () => {
  it('drops a send that would close a loop between buses, and says so', async () => {
    const xml = `<Project version="1.0"><Structure>
      <Track contentType="notes" id="k" name="Keys"><Channel id="ck"><Devices><ClapPlugin deviceName="Keys" deviceRole="instrument"/></Devices>
        <Sends><Send destination="ca"><Volume unit="decibel" value="-6"/></Send></Sends></Channel></Track>
      <Track contentType="audio" id="a" name="Echo"><Channel id="ca" role="effect">
        <Sends><Send destination="cb"><Volume unit="decibel" value="-6"/></Send></Sends></Channel></Track>
      <Track contentType="audio" id="b" name="Verb"><Channel id="cb" role="effect">
        <Sends><Send destination="ca"><Volume unit="decibel" value="-6"/></Send></Sends></Channel></Track>
    </Structure></Project>`
    const plan = await planStudio(parseProject(xml), 'Loop.dawproject', EFFECT_TYPES)
    const [keys, echo, verb] = plan.strips
    expect(keys.sends.map((s) => s.to)).toEqual(['a'])
    expect(echo.sends.map((s) => s.to)).toEqual(['b'])
    expect(verb.sends).toEqual([])
    expect(verb.skipped).toEqual(['send to Echo (it would loop)'])
    expect(keys.instrument).toEqual({ from: 'Keys (CLAP)', sound: 'Piano', program: 0 })
  })
})

describe('planPartStrips', () => {
  it('gives each part a strip sending to a shared room, numbering parts with the same name', () => {
    const strips = planPartStrips([{ index: 0, name: 'Violin' }, { index: 1, name: 'Violin' }, { index: 2, name: 'Cello' }])
    expect(strips.map((s) => [s.id, s.name, s.part, s.bus])).toEqual([
      ['part-0', 'Violin 1', 0, false],
      ['part-1', 'Violin 2', 1, false],
      ['part-2', 'Cello', 2, false],
      [ROOM_BUS, 'Room', undefined, true],
    ])
    expect(strips[0].sends).toEqual([{ to: ROOM_BUS, levelDb: -11, pre: false }])
    const room = strips[3]
    expect(room.chain.map((e) => e.key)).toEqual(['web.reverb'])
    expect(JSON.parse(atob(room.chain[0].state ?? ''))).toEqual({ decay: 2, dry: -60, wet: 0 })
  })
})
