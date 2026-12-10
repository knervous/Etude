// A small streaming reader for the MEI that Verovio exports. It only collects what practice needs:
// which staff and layer each note is on, part names and staff groups, ties, grace notes, measures, printed fingerings
// and pedal marks.

export interface MeiNoteInfo {
  staff: number
  layer: number
  grace: boolean
  tie?: 'i' | 'm' | 't'
  /** Written letter (c–b), for naming the note as it is spelled. */
  pname?: string
}

export interface MeiPartInfo {
  name: string
  staves: number[]
  program: number
}

export interface MeiInfo {
  notes: Map<string, MeiNoteInfo>
  parts: MeiPartInfo[]
  ties: Array<[string, string]>
  measures: Array<{ id: string; label: string; meter: Meter }>
  /** Printed fingering by note id (the first finger when a substitution like "2-1" is marked). */
  fingerings: Map<string, number>
  /** Sustain pedal marks: press, release, or a change (release and press again), in engraved measure order. */
  pedals: MeiPedal[]
}

export interface MeiPedal {
  /** Index into `measures`. */
  measure: number
  /** Beat in the bar, from 1, in units of the meter's beat. */
  tstamp?: number
  /** Or the note it is attached to. */
  startid?: string
  dir: 'down' | 'up' | 'bounce'
  staff: number
}

export interface Meter {
  count: number
  unit: number
}

const tagRe = /<(\/?)([A-Za-z][\w.-]*)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g
const attrRe = /([\w:.-]+)\s*=\s*"([^"]*)"/g

function attrs(src: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of src.matchAll(attrRe)) out[m[1]] = m[2]
  return out
}

interface GroupFrame {
  kind: 'staffGrp' | 'staffDef'
  label?: string
  program?: number
  brace: boolean
  barThru: boolean
  staves: number[]
  children: GroupFrame[]
}

export function readMei(mei: string): MeiInfo {
  const notes = new Map<string, MeiNoteInfo>()
  const ties: Array<[string, string]> = []
  const measures: Array<{ id: string; label: string; meter: Meter }> = []
  let meter: Meter = { count: 4, unit: 4 }
  const lyricStaves = new Set<number>()
  let staff = 0
  let layer = 0
  let inScoreDef = false
  let scoreDefDone = false
  let root: GroupFrame | null = null
  const stack: GroupFrame[] = []
  let labelStart = -1
  const fingerings = new Map<string, number>()
  const pedals: MeiPedal[] = []
  let fing: { start: number; target: string } | null = null

  for (const m of mei.matchAll(tagRe)) {
    const [, close, name, rawAttrs, selfClose] = m
    if (close) {
      if (name === 'staff') staff = 0
      else if (name === 'layer') layer = 0
      else if (name === 'fing' && fing) {
        const digit = /[1-5]/.exec(mei.slice(fing.start, m.index).replace(/<[^>]+>/g, ''))
        if (digit && !fingerings.has(fing.target)) fingerings.set(fing.target, Number(digit[0]))
        fing = null
      }
      else if (name === 'scoreDef' && inScoreDef) {
        inScoreDef = false
        scoreDefDone = true
      } else if (inScoreDef && (name === 'staffGrp' || name === 'staffDef')) {
        stack.pop()
      } else if (inScoreDef && name === 'label' && labelStart >= 0) {
        const text = mei.slice(labelStart, m.index).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
        const owner = stack[stack.length - 1]
        if (owner && !owner.label && text) owner.label = text
        labelStart = -1
      }
      continue
    }
    const a = attrs(rawAttrs)
    switch (name) {
      case 'scoreDef':
        if (!scoreDefDone) inScoreDef = !selfClose
        if (Number(a['meter.count']) > 0 && Number(a['meter.unit']) > 0) meter = { count: parseInt(a['meter.count'], 10), unit: Number(a['meter.unit']) }
        break
      case 'staffGrp':
      case 'staffDef': {
        if (!inScoreDef) break
        const frame: GroupFrame = {
          kind: name,
          brace: false,
          barThru: a['bar.thru'] === 'true',
          staves: name === 'staffDef' ? [Number(a.n)] : [],
          children: [],
        }
        const parent = stack[stack.length - 1]
        if (parent) parent.children.push(frame)
        else if (!root) root = frame
        if (name === 'staffDef') for (const f of stack) f.staves.push(Number(a.n))
        if (!selfClose) stack.push(frame)
        break
      }
      case 'grpSym':
        if (inScoreDef && a.symbol === 'brace' && stack.length) stack[stack.length - 1].brace = true
        break
      case 'label':
        if (inScoreDef && !selfClose) labelStart = (m.index ?? 0) + m[0].length
        break
      case 'instrDef':
        if (inScoreDef && stack.length && a['midi.instrnum'] !== undefined) {
          const owner = stack[stack.length - 1]
          owner.program ??= Number(a['midi.instrnum'])
        }
        break
      case 'measure':
        if (a['xml:id']) measures.push({ id: a['xml:id'], label: a.n ?? String(measures.length + 1), meter })
        break
      case 'meterSig':
        if (Number(a.count) > 0 && Number(a.unit) > 0) meter = { count: parseInt(a.count, 10), unit: Number(a.unit) }
        break
      case 'staff':
        staff = Number(a.n)
        break
      case 'layer':
        layer = Number(a.n ?? 1)
        break
      case 'note':
        if (a['xml:id']) {
          const tie = a.tie as MeiNoteInfo['tie']
          notes.set(a['xml:id'], { staff, layer, grace: !!a.grace, ...(tie ? { tie } : {}), ...(a.pname ? { pname: a.pname } : {}) })
        }
        break
      case 'syl':
        if (staff) lyricStaves.add(staff)
        break
      case 'tie':
        if (a.startid && a.endid) ties.push([a.startid.replace(/^#/, ''), a.endid.replace(/^#/, '')])
        break
      case 'fing':
        if (a.startid && !selfClose) fing = { start: (m.index ?? 0) + m[0].length, target: a.startid.replace(/^#/, '') }
        break
      case 'pedal': {
        // Marks without a direction (a bracket's interruption) change nothing.
        const dir = a.dir === 'down' || a.dir === 'up' || a.dir === 'bounce' ? a.dir : null
        const tstamp = Number(a.tstamp)
        if (!dir || !measures.length || (!(tstamp > 0) && !a.startid)) break
        pedals.push({
          measure: measures.length - 1,
          ...(tstamp > 0 ? { tstamp } : { startid: a.startid.replace(/^#/, '') }),
          dir,
          staff: parseInt(a.staff ?? '', 10) || staff || 1,
        })
        break
      }
    }
  }

  return { notes, ties, measures, fingerings, pedals, parts: partsFrom(root, lyricStaves) }
}

function partsFrom(root: GroupFrame | null, lyricStaves: Set<number>): MeiPartInfo[] {
  if (!root) return []
  // Scores often hide part names; fall back to what the part looks like.
  const guess = (f: GroupFrame, fallback: string) =>
    f.staves.some((s) => lyricStaves.has(s)) && f.staves.length === 1 ? 'Voice' : f.staves.length === 2 ? 'Piano' : fallback
  const toPart = (f: GroupFrame, i: number): MeiPartInfo => ({
    name: f.label ?? guess(f, `Part ${i + 1}`),
    staves: [...f.staves],
    program: f.program ?? f.children.find((c) => c.program !== undefined)?.program ?? 0,
  })
  // A group is one instrument when it is braced (a keyboard) or carries the part's own name or
  // instrument. Other groups, such as the bracket round a choir's staves, hold separate parts.
  const isOnePart = (f: GroupFrame) =>
    f.brace || f.program !== undefined || (f.label !== undefined && f.children.every((c) => c.kind === 'staffDef' && !c.label))
  const found: GroupFrame[] = []
  const collect = (f: GroupFrame) => {
    if (f.kind === 'staffDef' || (f !== root && isOnePart(f)) || (f === root && f.brace)) found.push(f)
    else f.children.forEach(collect)
  }
  collect(root)
  // Two bare staves joined by barlines with nothing else to go on: a keyboard part.
  const bare = found.length === 2 && found.every((f) => f.kind === 'staffDef' && !f.label && f.program === undefined)
  if (bare && root.barThru) return [toPart(root, 0)]
  const parts = found.map(toPart)
  // Number repeated names (four unlabelled voices become Voice 1-4).
  const counts = new Map<string, number>()
  for (const p of parts) counts.set(p.name, (counts.get(p.name) ?? 0) + 1)
  const seen = new Map<string, number>()
  for (const p of parts) {
    if ((counts.get(p.name) ?? 0) < 2) continue
    const n = (seen.get(p.name) ?? 0) + 1
    seen.set(p.name, n)
    p.name = `${p.name} ${n}`
  }
  return parts
}
