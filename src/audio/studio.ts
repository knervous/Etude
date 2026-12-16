import { FxChain } from './fxChain'
import { planPartStrips, type StripPlan, type StudioPlan } from './studioPlan'

/** Where an imported studio is kept between visits. The master chain keeps itself. */
const STORE = 'etude.studio'
/** What each piece keeps: its strips per part, or the strips its parts play through in an imported studio. */
const PIECES = 'etude.studio.pieces'
/** Pieces remembered, most recent first. */
const KEEP_PIECES = 40
/** The fader's floor, which counts as silent. */
export const FADER_FLOOR_DB = -60

/** A part of the open score, as the studio routes it. */
export interface PartInfo {
  index: number
  name: string
  program: number
  channel: number
}

interface Saved {
  name: string | null
  from: string | null
  masterDb: number
  ignored: string[]
  masterSkipped: string[]
  strips: StripPlan[]
}

/** What the studio remembers about one piece. */
interface PieceMemory {
  /** When it was last kept, for dropping the oldest. */
  at: number
  /** Its parts' names, to tell whether the strips still fit. */
  parts: string[]
  /** It plays as one mix, by choice. */
  off?: boolean
  /** Its strips per part, with their effects. */
  strips?: StripPlan[]
  /** In an imported studio, the strip each part plays through, by part index. */
  assign?: Record<number, string>
}

/** A mixer strip: input, effects, fader, pan and mute, then to its bus or the master; sends tap it on the way. */
export class Strip {
  readonly plan: StripPlan
  readonly input: GainNode
  readonly chain: FxChain
  /** After the effects, before the fader: where pre-fader sends start. */
  readonly post: GainNode
  readonly fader: GainNode
  readonly panner: StereoPannerNode
  /** Mute and solo. */
  readonly out: GainNode
  readonly meter: AnalyserNode
  readonly sends = new Map<string, GainNode>()

  constructor(ctx: AudioContext, plan: StripPlan) {
    this.plan = plan
    this.input = ctx.createGain()
    this.post = ctx.createGain()
    this.fader = ctx.createGain()
    this.panner = ctx.createStereoPanner()
    this.out = ctx.createGain()
    this.meter = ctx.createAnalyser()
    this.meter.fftSize = 1024
    this.chain = new FxChain(ctx, this.input, this.post, null)
    this.post.connect(this.fader).connect(this.panner).connect(this.out).connect(this.meter)
  }

  /** The peak level leaving the strip, in dBFS. */
  peakDb(): number {
    const data = new Float32Array(this.meter.fftSize)
    this.meter.getFloatTimeDomainData(data)
    let peak = 0
    for (const x of data) peak = Math.max(peak, Math.abs(x))
    return peak > 0 ? 20 * Math.log10(peak) : -Infinity
  }

  destroy(): void {
    this.chain.destroy()
    for (const node of [this.input, this.post, this.fader, this.panner, this.out, ...this.sends.values()]) node.disconnect()
    this.sends.clear()
  }
}

const gainOf = (db: number) => (db <= FADER_FLOOR_DB ? 0 : 10 ** (db / 20))
const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).map((w) => w.replace(/s$/, ''))
const family = (program: number) => Math.floor(program / 8)
const sameNames = (a: string[] | undefined, b: string[]) => !!a && a.length === b.length && b.every((name, i) => a[i] === name)
const namesOf = (parts: PartInfo[]) => parts.map((p) => p.name)

/**
 * The studio: strips, buses and the master chain, laid out like a DAW's mixer. It comes from an imported
 * DAWproject, which stays until removed, or else from the open piece: a strip for each of its parts when it has
 * several, kept per piece. With no strips, everything goes straight to the master.
 */
export class Studio {
  /** Where the strips came from: an imported DAWproject, or the open piece's parts. */
  kind: 'imported' | 'parts' | null = null
  name: string | null = null
  from: string | null = null
  strips: Strip[] = []
  ignored: string[] = []
  masterSkipped: string[] = []
  parts: PartInfo[] = []
  practised = 0
  /** Rewires the synths and sends the programs again, when the routing or sounds change. */
  onRoute: (() => void) | null = null
  private assigned = new Map<number, string>()
  private pieceId: string | null = null
  private readonly listeners = new Set<() => void>()
  private readonly ctx: AudioContext
  private readonly masterInput: AudioNode
  private readonly masterFx: FxChain
  private readonly masterGain: GainNode
  private readonly echoChannel: number
  /** Whether a piece with several parts gets a strip for each. */
  private readonly partStrips: boolean
  private saveTimer: number | undefined
  private restoring: Promise<void> | null = null
  /** Changes to the strips run one at a time, in order. */
  private queue: Promise<void> = Promise.resolve()

  constructor(ctx: AudioContext, masterInput: AudioNode, masterFx: FxChain, masterGain: GainNode, echoChannel: number, partStrips: boolean) {
    this.ctx = ctx
    this.masterInput = masterInput
    this.masterFx = masterFx
    this.masterGain = masterGain
    this.echoChannel = echoChannel
    this.partStrips = partStrips
  }

  get active(): boolean {
    return this.strips.length > 0
  }

  /** The open piece has several parts but plays as one mix, because its strips were removed. */
  get partStripsOff(): boolean {
    return this.partStrips && this.kind === null && this.parts.length > 1 && !!this.memory()?.off
  }

  get masterDb(): number {
    const gain = this.masterGain.gain.value
    return gain > 0 ? 20 * Math.log10(gain) : FADER_FLOOR_DB
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(save = true): void {
    for (const listener of this.listeners) listener()
    if (save) this.scheduleSave()
  }

  private serial(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task)
    this.queue = run.catch(() => {})
    return run
  }

  strip(id: string): Strip | undefined {
    return this.strips.find((s) => s.plan.id === id)
  }

  /** Sets up the studio from an imported plan, replacing the strips, the buses and the master chain. */
  load(plan: StudioPlan): Promise<void> {
    // A studio from the last visit would only be replaced: skip bringing it back.
    this.restoring ??= Promise.resolve()
    return this.serial(async () => {
      await this.keepPiece()
      this.build({ name: plan.name, from: plan.from, masterDb: plan.master.volumeDb, ignored: plan.ignored, masterSkipped: plan.master.skipped, strips: plan.strips }, 'imported')
      await Promise.all([this.masterFx.load(plan.master.chain), ...this.strips.map((s) => s.chain.load(s.plan.chain))])
      this.changed()
    })
  }

  private build(saved: Saved, kind: 'imported' | 'parts'): void {
    window.clearTimeout(this.saveTimer)
    for (const strip of this.strips) strip.destroy()
    this.kind = kind
    this.name = saved.name
    this.from = saved.from
    this.ignored = saved.ignored
    this.masterSkipped = saved.masterSkipped
    if (kind === 'imported') this.masterGain.gain.value = gainOf(saved.masterDb)
    this.strips = saved.strips.map((plan) => {
      const strip = new Strip(this.ctx, structuredClone(plan))
      strip.chain.subscribe(() => this.changed())
      return strip
    })
    this.connect()
    this.levels()
    this.routeParts()
    this.onRoute?.()
    this.changed(false)
  }

  /** Takes every strip out: everything goes straight to the master. */
  private teardown(): void {
    window.clearTimeout(this.saveTimer)
    for (const strip of this.strips) strip.destroy()
    this.strips = []
    this.kind = null
    this.name = null
    this.from = null
    this.ignored = []
    this.masterSkipped = []
    this.assigned.clear()
    this.onRoute?.()
  }

  /**
   * Removes the strips. An imported studio is forgotten, and the piece gets its strips per part back; a piece's
   * own strips stay off for that piece until added again.
   */
  clear(): Promise<void> {
    return this.serial(async () => {
      if (this.kind === 'imported') {
        this.teardown()
        this.masterGain.gain.value = 1
        localStorage.removeItem(STORE)
        await this.buildParts()
      } else if (this.kind === 'parts') {
        await this.keepPiece()
        this.remember({ off: true })
        this.teardown()
      }
      this.changed(false)
    })
  }

  /** Gives the open piece a strip per part again, after they were removed. */
  addPartStrips(): Promise<void> {
    return this.serial(async () => {
      this.remember({ off: false })
      await this.buildParts()
      this.changed(false)
    })
  }

  /** A strip for each part of the open piece, as it was left, when it has several parts and no studio was imported. */
  private async buildParts(): Promise<void> {
    if (this.kind === 'imported') return
    const memory = this.memory()
    if (!this.partStrips || this.parts.length < 2 || memory?.off) {
      if (this.kind === 'parts') this.teardown()
      return
    }
    const kept = sameNames(memory?.parts, namesOf(this.parts)) ? memory?.strips : undefined
    this.build({ name: null, from: null, masterDb: 0, ignored: [], masterSkipped: [], strips: kept ?? planPartStrips(this.parts) }, 'parts')
    await Promise.all(this.strips.map((s) => s.chain.load(s.plan.chain)))
    this.changed(false)
  }

  /** Connects each strip to its bus or the master, and its sends to their buses. */
  private connect(): void {
    for (const strip of this.strips) {
      strip.out.disconnect()
      strip.out.connect(strip.meter)
      strip.out.connect(this.strip(strip.plan.output ?? '')?.input ?? this.masterInput)
      for (const node of strip.sends.values()) node.disconnect()
      strip.sends.clear()
      for (const send of strip.plan.sends) {
        const target = this.strip(send.to)
        if (!target) continue
        const node = this.ctx.createGain()
        ;(send.pre ? strip.post : strip.out).connect(node).connect(target.input)
        strip.sends.set(send.to, node)
      }
    }
  }

  /** Sets every fader, pan, send level, mute and solo. */
  private levels(): void {
    const soloing = this.strips.some((s) => s.plan.solo && !s.plan.bus)
    for (const strip of this.strips) {
      const p = strip.plan
      strip.fader.gain.value = gainOf(p.volumeDb)
      strip.panner.pan.value = p.pan
      strip.out.gain.value = p.mute || (soloing && !p.bus && !p.solo) ? 0 : 1
      for (const send of p.sends) {
        const node = strip.sends.get(send.to)
        if (node) node.gain.value = gainOf(send.levelDb)
      }
    }
  }

  setMasterDb(db: number): void {
    this.masterGain.gain.value = gainOf(db)
    this.changed()
  }

  set(id: string, patch: Partial<Pick<StripPlan, 'volumeDb' | 'pan' | 'mute' | 'solo'>>): void {
    const strip = this.strip(id)
    if (!strip) return
    Object.assign(strip.plan, patch)
    this.levels()
    this.changed()
  }

  setSend(id: string, to: string, levelDb: number): void {
    const strip = this.strip(id)
    if (!strip) return
    const send = strip.plan.sends.find((s) => s.to === to)
    if (send) send.levelDb = levelDb
    else {
      strip.plan.sends.push({ to, levelDb, pre: false })
      this.connect()
    }
    this.levels()
    this.changed()
  }

  setUseSound(id: string, useSound: boolean): void {
    const strip = this.strip(id)
    if (!strip) return
    strip.plan.useSound = useSound
    this.onRoute?.()
    this.changed()
  }

  /** The strips that play parts, as opposed to buses. */
  get players(): Strip[] {
    return this.strips.filter((s) => !s.plan.bus)
  }

  /** The strip that plays a part, or none when it goes straight to the master. */
  stripOfPart(index: number): Strip | undefined {
    return this.strip(this.assigned.get(index) ?? '')
  }

  /** Sends a part through another strip of an imported studio, remembered for this piece. */
  assign(part: number, stripId: string | null): void {
    if (stripId) this.assigned.set(part, stripId)
    else this.assigned.delete(part)
    if (this.kind === 'imported') this.remember({ assign: Object.fromEntries(this.assigned) })
    this.onRoute?.()
    this.changed(false)
  }

  /**
   * The parts of the open piece and the one the player practices, whose strip also plays their own notes. A new
   * piece keeps the last one's strips per part and brings out its own.
   */
  setParts(parts: PartInfo[], practised: number, pieceId: string | null): void {
    const same = pieceId === this.pieceId && sameNames(namesOf(this.parts), namesOf(parts)) && parts.every((p, i) => p.channel === this.parts[i].channel)
    const left = { id: this.pieceId, parts: namesOf(this.parts) }
    this.practised = practised
    if (same) {
      this.parts = parts
      this.onRoute?.()
      this.changed(false)
      return
    }
    void this.serial(async () => {
      await this.keepPiece(left)
      this.parts = parts
      this.pieceId = pieceId
      if (this.kind === 'imported') {
        this.routeParts()
        this.onRoute?.()
        this.changed(false)
      } else await this.buildParts()
    })
  }

  setPractised(index: number): void {
    if (index === this.practised) return
    this.practised = index
    this.onRoute?.()
    this.changed(false)
  }

  /**
   * Gives each part a strip. On strips per part, its own. In an imported studio, the one remembered for this
   * piece, else one whose name shares a word with the part's, else one whose instrument is of the same General
   * MIDI family, else the next strip no part has yet, else the first.
   */
  private routeParts(): void {
    this.assigned.clear()
    const players = this.players
    if (!players.length) return
    if (this.kind === 'parts') {
      for (const strip of players) if (strip.plan.part !== undefined) this.assigned.set(strip.plan.part, strip.plan.id)
      return
    }
    const memory = this.memory()
    const kept = sameNames(memory?.parts, namesOf(this.parts)) ? memory?.assign ?? {} : {}
    const taken = new Set<string>()
    for (const part of this.parts) {
      const partWords = words(part.name)
      const strip = players.find((s) => s.plan.id === kept[part.index])
        ?? players.find((s) => words(s.plan.name).some((w) => partWords.includes(w)))
        ?? players.find((s) => s.plan.instrument?.program != null && family(s.plan.instrument.program) === family(part.program))
        ?? players.find((s) => !taken.has(s.plan.id))
        ?? players[0]
      taken.add(strip.plan.id)
      this.assigned.set(part.index, strip.plan.id)
    }
  }

  /** Where a MIDI channel's sound goes: its part's strip, the practised part's strip for the player's notes, or the master. */
  route(channel: number): AudioNode {
    if (!this.active) return this.masterInput
    const part = channel === this.echoChannel ? this.practised : this.parts.find((p) => p.channel === channel)?.index
    return (part === undefined ? undefined : this.stripOfPart(part))?.input ?? this.masterInput
  }

  /** The General MIDI program a channel plays in place of the score's, from its strip's instrument. */
  programFor(channel: number): number | null {
    if (!this.active || channel === this.echoChannel) return null
    const part = this.parts.find((p) => p.channel === channel)
    const plan = part ? this.stripOfPart(part.index)?.plan : undefined
    return plan?.useSound ? plan.instrument?.program ?? null : null
  }

  /** Removes every effect from `bundle` on every chain, as when its import is removed. */
  removeBundle(bundle: string): void {
    this.masterFx.removeBundle(bundle)
    for (const strip of this.strips) strip.chain.removeBundle(bundle)
  }

  private memories(): Record<string, PieceMemory> {
    try {
      return JSON.parse(localStorage.getItem(PIECES) ?? '{}') as Record<string, PieceMemory>
    } catch {
      return {}
    }
  }

  private memory(id = this.pieceId): PieceMemory | undefined {
    return id ? this.memories()[id] : undefined
  }

  /** Updates what the open piece (or `piece`) keeps, dropping the pieces left longest ago past the limit. */
  private remember(patch: Partial<PieceMemory>, piece = { id: this.pieceId, parts: namesOf(this.parts) }): void {
    if (!piece.id) return
    const all = this.memories()
    const before = all[piece.id]
    all[piece.id] = { ...(sameNames(before?.parts, piece.parts) ? before : {}), ...patch, parts: piece.parts, at: Date.now() }
    const kept = Object.entries(all).sort(([, a], [, b]) => b.at - a.at).slice(0, KEEP_PIECES)
    try {
      localStorage.setItem(PIECES, JSON.stringify(Object.fromEntries(kept)))
    } catch {
      // Storage full or blocked: the strips still play, they just aren't kept.
    }
  }

  /** Keeps the open piece's strips per part with their effects, before they go. */
  private async keepPiece(piece = { id: this.pieceId, parts: namesOf(this.parts) }): Promise<void> {
    window.clearTimeout(this.saveTimer)
    if (this.kind !== 'parts' || !piece.id) return
    const strips = await Promise.all(this.strips.map(async (s) => ({ ...s.plan, chain: await s.chain.snapshot() })))
    this.remember({ strips, off: false }, piece)
  }

  private scheduleSave(): void {
    window.clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.save(), 400)
  }

  private async save(): Promise<void> {
    if (this.kind === 'parts') {
      await this.keepPiece()
      return
    }
    if (this.kind !== 'imported') return
    const strips = await Promise.all(this.strips.map(async (s) => ({ ...s.plan, chain: await s.chain.snapshot() })))
    const saved: Saved = { name: this.name, from: this.from, masterDb: this.masterDb, ignored: this.ignored, masterSkipped: this.masterSkipped, strips }
    try {
      localStorage.setItem(STORE, JSON.stringify(saved))
    } catch {
      // Storage full or blocked: the studio still plays, it just isn't kept.
    }
  }

  /** Brings back the imported studio from the last visit, once, or else the open piece's strips per part. */
  restore(): Promise<void> {
    this.restoring ??= this.serial(async () => {
      let saved: Saved | null = null
      try {
        saved = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Saved | null
      } catch {
        saved = null
      }
      if (saved?.strips?.length && this.kind !== 'imported') {
        this.build(saved, 'imported')
        await Promise.all(this.strips.map((s) => s.chain.load(s.plan.chain)))
        this.changed(false)
      } else await this.buildParts()
    })
    return this.restoring
  }
}
