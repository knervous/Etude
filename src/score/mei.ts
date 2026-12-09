// A small streaming reader for the MEI that Verovio exports. It only collects what practice needs:
// which staff and layer each note is on, part names and staff groups, ties, grace notes and measures.

export interface MeiNoteInfo {
  staff: number
  layer: number
  grace: boolean
  tie?: 'i' | 'm' | 't'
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
  measures: Array<{ id: string; label: string }>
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
  const measures: Array<{ id: string; label: string }> = []
  const lyricStaves = new Set<number>()
  let staff = 0
  let layer = 0
  let inScoreDef = false
  let scoreDefDone = false
  let root: GroupFrame | null = null
  const stack: GroupFrame[] = []
  let labelStart = -1

  for (const m of mei.matchAll(tagRe)) {
    const [, close, name, rawAttrs, selfClose] = m
    if (close) {
      if (name === 'staff') staff = 0
      else if (name === 'layer') layer = 0
      else if (name === 'scoreDef' && inScoreDef) {
        inScoreDef = false
        scoreDefDone = true
      } else if (inScoreDef && (name === 'staffGrp' || name === 'staffDef')) {
        stack.pop()
      } else if (inScoreDef && name === 'label' && labelStart >= 0) {
        const text = mei.slice(labelStart, m.index).replace(/<[^>]+>/g, '').trim()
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
        if (a['xml:id']) measures.push({ id: a['xml:id'], label: a.n ?? String(measures.length + 1) })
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
          notes.set(a['xml:id'], { staff, layer, grace: !!a.grace, ...(tie ? { tie } : {}) })
        }
        break
      case 'syl':
        if (staff) lyricStaves.add(staff)
        break
      case 'tie':
        if (a.startid && a.endid) ties.push([a.startid.replace(/^#/, ''), a.endid.replace(/^#/, '')])
        break
    }
  }

  return { notes, ties, measures, parts: partsFrom(root, lyricStaves) }
}

function partsFrom(root: GroupFrame | null, lyricStaves: Set<number>): MeiPartInfo[] {
  if (!root) return []
  // Scores often hide part names; fall back to what the part looks like.
  const guess = (f: GroupFrame, fallback: string) =>
    f.staves.some((s) => lyricStaves.has(s)) && f.staves.length === 1 ? 'Voice' : f.staves.length === 2 ? 'Piano' : fallback
  const toPart = (f: GroupFrame, fallback: string): MeiPartInfo => ({
    name: f.label ?? f.children.find((c) => c.label)?.label ?? guess(f, fallback),
    staves: [...f.staves],
    program: f.program ?? f.children.find((c) => c.program !== undefined)?.program ?? 0,
  })
  if (root.kind === 'staffDef') return [toPart(root, 'Part 1')]
  // A root group holding only staves joined by a brace (or barlines) is one keyboard part.
  const onlyStaves = root.children.every((c) => c.kind === 'staffDef')
  if (onlyStaves && (root.brace || root.barThru) && root.children.length <= 3) return [toPart(root, 'Piano')]
  return root.children.map((c, i) => toPart(c, `Part ${i + 1}`))
}
