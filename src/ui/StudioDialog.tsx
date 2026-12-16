import { useEffect, useReducer, useRef, useState } from 'react'
import { IMPORTED } from '../audio/clapPlugin'
import { readDawProject } from '../audio/dawproject'
import { EFFECT_GROUPS } from '../audio/effectsCatalog'
import { availableEffects, type FxChain, type Slot } from '../audio/fxChain'
import { FADER_FLOOR_DB, type Strip, type Studio } from '../audio/studio'
import { planStudio, type StudioPlan } from '../audio/studioPlan'
import { importBundle, importedBundles, removeImported, type ImportedBundle } from '../audio/webclapImport'
import type { Session } from '../session'

/** Below this the output counts as silent: Airwindows' own dither noise sits far under it. */
const SILENT_DB = -90

/** Airwindows prints values with four decimals ("0.0000 dB"); drop the trailing zeros. */
function tidy(text: string): string {
  return text.replace(/(-?\d+)\.(\d*?)0+\b/g, (_, whole: string, decimals: string) => (decimals ? `${whole}.${decimals}` : whole))
}

const dbText = (db: number) => (db <= FADER_FLOOR_DB ? '−∞' : `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`)
const panText = (pan: number) => (Math.abs(pan) < 0.005 ? 'C' : `${Math.round(Math.abs(pan) * 100)} ${pan < 0 ? 'L' : 'R'}`)
const meterWidth = (db: number) => `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`

function Meter({ db, label }: { db: number; label?: string }) {
  return (
    <span className="fx-meter-bar" role={label ? 'meter' : undefined} aria-label={label} aria-valuemin={-60} aria-valuemax={0}
      aria-valuenow={label ? Math.max(-60, Math.min(0, Math.round(db))) : undefined} aria-hidden={!label}>
      <span style={{ width: meterWidth(db) }} />
    </span>
  )
}

/** What an import set up, in a sentence or two. */
function summary(plan: StudioPlan): string {
  const players = plan.strips.filter((s) => !s.bus).length
  const buses = plan.strips.length - players
  const chains = [...plan.strips.map((s) => s.chain), plan.master.chain].flat()
  const count = (part: string) => chains.filter((e) => e.note?.includes(part)).length
  const skipped = [...plan.strips.flatMap((s) => s.skipped), ...plan.master.skipped]
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  const parts = [`Set up ${plural(players, 'strip')} and ${buses} ${buses === 1 ? 'bus' : 'buses'}.`]
  if (chains.length) {
    parts.push(`Effects: ${count('with its settings')} with their settings, ${count('same')} the same plug-in or effect, ${count('stand-in')} stand-ins.`)
  }
  if (skipped.length) parts.push(`Left out ${skipped.join(', ')}.`)
  if (plan.ignored.length) parts.push(`No strip for ${plan.ignored.join(', ')}.`)
  return parts.join(' ')
}

/** A chain of effects, in order, each with its controls or its own panel, and a picker to add more. */
function ChainEditor({ chain, onError, hasImports }: { chain: FxChain; onError: (message: string) => void; hasImports: boolean }) {
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set())
  const effects = availableEffects()
  const [choice, setChoice] = useState(effects[0].key)
  const slots = chain.slots
  const toggle = (uid: number) => setShown((s) => {
    const next = new Set(s)
    if (!next.delete(uid)) next.add(uid)
    return next
  })
  const openPanel = (slot: Slot) => {
    slot.plugin?.openWindow().catch((e: unknown) => onError((e as Error).message))
  }
  return (
    <div className="chain-editor">
      {slots.length === 0 && <p className="muted small">No effects.</p>}
      <ol className="fx-chain">
        {slots.map((slot, i) => (
          <li key={slot.uid} className={`fx-slot${slot.on ? '' : ' off'}`}>
            <div className="fx-head">
              <label className="fx-on" title={slot.on ? 'Turn this effect off' : 'Turn this effect on'}>
                <input type="checkbox" checked={slot.on} onChange={(e) => chain.setOn(slot.uid, e.target.checked)} aria-label={`${slot.type.name} on`} />
              </label>
              <div className="fx-name">
                <strong>{slot.type.name}</strong>
                <span className="muted small">{slot.note ? `For ${slot.note}` : `${slot.type.maker} · ${slot.type.group}`}</span>
              </div>
              <div className="fx-buttons">
                {slot.plugin && slot.plugin.params.length > 0 && (
                  <button type="button" className="small-button" aria-expanded={shown.has(slot.uid)} onClick={() => toggle(slot.uid)}>
                    Controls
                  </button>
                )}
                {slot.plugin?.hasGui && (
                  <button type="button" className="small-button" title="Open its own panel in a window that stays on top" onClick={() => openPanel(slot)}>
                    Panel
                  </button>
                )}
                <button type="button" className="small-button" disabled={i === 0} aria-label={`Move ${slot.type.name} up`} onClick={() => chain.move(slot.uid, -1)}>↑</button>
                <button type="button" className="small-button" disabled={i === slots.length - 1} aria-label={`Move ${slot.type.name} down`} onClick={() => chain.move(slot.uid, 1)}>↓</button>
                <button type="button" className="small-button" aria-label={`Remove ${slot.type.name}`} onClick={() => chain.remove(slot.uid)}>Remove</button>
              </div>
            </div>
            {!slot.plugin && !slot.error && <p className="muted small">Loading…</p>}
            {slot.error && <p className="small instrument-error">{slot.error}</p>}
            {slot.plugin && shown.has(slot.uid) && (
              <div className="fx-params">
                {slot.plugin.params.map((p) => (
                  <label key={p.id}>
                    <span>{p.name}</span>
                    <input type="range" min={p.min} max={p.max} step={(p.max - p.min) / 1000} value={p.value}
                      onChange={(e) => slot.plugin?.setParam(p.id, Number(e.target.value))} />
                    <output>{tidy(p.text)}</output>
                  </label>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
      <div className="fx-add">
        <select value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Effect to add">
          {[...new Set(['EQ and tone', 'Dynamics', ...EFFECT_GROUPS]), ...(hasImports ? ['Imported'] : [])].map((group) => (
            <optgroup key={group} label={group}>
              {effects.filter((e) => e.group === group).map((e) => (
                <option key={e.key} value={e.key}>{e.name} ({e.maker})</option>
              ))}
            </optgroup>
          ))}
        </select>
        <button type="button" className="small-button" onClick={() => void chain.add(choice)}>Add</button>
      </div>
      <p className="muted small">{effects.find((e) => e.key === choice)?.description}</p>
    </div>
  )
}

/** One mixer strip: fader, pan, mute and solo, and when opened its instrument, sends and effects. */
function StripCard({ studio, strip, peak, open, onToggle, onError, onPractice, hasImports }: {
  studio: Studio
  strip: Strip
  peak: number
  open: boolean
  onToggle: () => void
  onError: (message: string) => void
  /** Makes a part the one the player practices. */
  onPractice: (part: number) => void
  hasImports: boolean
}) {
  const p = strip.plan
  const buses = studio.strips.filter((s) => s.plan.bus && s !== strip)
  const output = p.output ? studio.strip(p.output)?.plan.name : null
  return (
    <li className={`strip${p.bus ? ' bus' : ''}${p.mute ? ' muted' : ''}`}>
      <div className="strip-head">
        <span className="strip-color" style={{ background: p.color ?? 'var(--line)' }} aria-hidden />
        <div className="strip-name">
          <strong>{p.name}</strong>
          <span className="muted small">
            {p.bus ? 'Bus'
              : p.part !== undefined ? (p.part === studio.practised ? 'Your part' : (
                <button type="button" className="link" title={`Practice ${p.name}; the other parts play along`} onClick={() => onPractice(p.part as number)}>
                  Practice this part
                </button>
              ))
              : p.instrument ? (p.useSound ? p.instrument.sound : 'Score’s sound') : 'Parts'}
            {output ? ` → ${output}` : ''}
            {strip.chain.latencyMs >= 0.05 ? ` · adds ${strip.chain.latencyMs.toFixed(1)} ms` : ''}
          </span>
        </div>
        <label className="strip-fader" title="Volume">
          <input type="range" min={FADER_FLOOR_DB} max={6} step={0.5} value={Math.max(FADER_FLOOR_DB, p.volumeDb)} aria-label={`${p.name} volume`}
            onChange={(e) => studio.set(p.id, { volumeDb: Number(e.target.value) })}
            onDoubleClick={() => studio.set(p.id, { volumeDb: 0 })} />
          <output>{dbText(p.volumeDb)}</output>
        </label>
        <label className="strip-pan" title="Pan">
          <input type="range" min={-1} max={1} step={0.01} value={p.pan} aria-label={`${p.name} pan`}
            onChange={(e) => studio.set(p.id, { pan: Number(e.target.value) })}
            onDoubleClick={() => studio.set(p.id, { pan: 0 })} />
          <output>{panText(p.pan)}</output>
        </label>
        <button type="button" className={`small-button toggle${p.mute ? ' on' : ''}`} aria-pressed={p.mute} aria-label={`Mute ${p.name}`} title="Mute"
          onClick={() => studio.set(p.id, { mute: !p.mute })}>M</button>
        {!p.bus && (
          <button type="button" className={`small-button toggle${p.solo ? ' on' : ''}`} aria-pressed={p.solo} aria-label={`Solo ${p.name}`} title="Solo"
            onClick={() => studio.set(p.id, { solo: !p.solo })}>S</button>
        )}
        <Meter db={peak} />
        <button type="button" className="small-button" aria-expanded={open} onClick={onToggle}>
          {strip.chain.slots.length ? `Effects (${strip.chain.slots.length})` : 'Effects'}
        </button>
      </div>
      {open && (
        <div className="strip-body">
          {p.instrument && (
            <div className="strip-line">
              <span>In your DAW: {p.instrument.from}.</span>
              {p.instrument.program !== null && (
                <label className="strip-check">
                  <input type="checkbox" checked={p.useSound} onChange={(e) => studio.setUseSound(p.id, e.target.checked)} />
                  Play its parts with {p.instrument.sound}
                </label>
              )}
            </div>
          )}
          {!p.bus && buses.length > 0 && (
            <div className="fx-params strip-sends">
              {buses.map((bus) => {
                const send = p.sends.find((s) => s.to === bus.plan.id)
                const level = send?.levelDb ?? FADER_FLOOR_DB
                return (
                  <label key={bus.plan.id}>
                    <span>Send to {bus.plan.name}{send?.pre ? ' (pre)' : ''}</span>
                    <input type="range" min={FADER_FLOOR_DB} max={6} step={0.5} value={Math.max(FADER_FLOOR_DB, level)}
                      onChange={(e) => studio.setSend(p.id, bus.plan.id, Number(e.target.value))} />
                    <output>{dbText(level)}</output>
                  </label>
                )
              })}
            </div>
          )}
          {p.skipped.length > 0 && <p className="muted small">Left out: {p.skipped.join(', ')}.</p>}
          <ChainEditor chain={strip.chain} onError={onError} hasImports={hasImports} />
        </div>
      )}
    </li>
  )
}

/**
 * The studio: the master effects on everything Étude plays and, from an imported DAWproject, a mixer like the
 * DAW's, with a strip per instrument track, its buses and the web effects closest to its plug-ins.
 */
export function StudioDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const [studio, setStudio] = useState<Studio | null>(null)
  const [master, setMaster] = useState<FxChain | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [peaks, setPeaks] = useState<Record<string, number>>({})
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [imports, setImports] = useState<ImportedBundle[]>(importedBundles)
  const [busy, setBusy] = useState<'project' | 'plugin' | null>(null)
  const projectPicker = useRef<HTMLInputElement>(null)
  const pluginPicker = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const stops: (() => void)[] = []
    let live = true
    void session.enableAudio().then(async (ok) => {
      const synth = session.synth
      if (!live) return
      if (!ok || !synth) {
        setError('Turn on sound to use the studio.')
        return
      }
      stops.push(synth.studio.subscribe(redraw), synth.fx.subscribe(redraw))
      setStudio(synth.studio)
      setMaster(synth.fx)
      await Promise.all([synth.fx.restore(), synth.studio.restore()])
    })
    return () => {
      live = false
      for (const stop of stops) stop()
    }
  }, [session])

  useEffect(() => {
    if (!studio || !master) return
    const timer = window.setInterval(() => {
      const next: Record<string, number> = { master: master.peakDb() }
      for (const strip of studio.strips) next[strip.plan.id] = strip.peakDb()
      setPeaks(next)
    }, 120)
    return () => window.clearInterval(timer)
  }, [studio, master])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose])

  const fail = (message: string) => setError(message)
  const toggle = (id: string) => setOpen((s) => {
    const next = new Set(s)
    if (!next.delete(id)) next.add(id)
    return next
  })

  const importProject = async (file: File) => {
    if (!studio) return
    setBusy('project')
    setError(null)
    setNotice(null)
    try {
      const opened = await readDawProject(file)
      const plan = await planStudio(opened.project, file.name, availableEffects(), opened.readFile)
      if (!plan.strips.length) throw new Error('This project has no instrument tracks or buses to set up.')
      await studio.load(plan)
      setOpen(new Set())
      setNotice(summary(plan))
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(null)
  }

  const importPlugin = async (file: File) => {
    const ctx = session.synth?.ctx
    if (!ctx) return
    setBusy('plugin')
    setError(null)
    setNotice(null)
    try {
      const bundle = await importBundle(ctx, file)
      setImports(importedBundles())
      setNotice(`Imported ${bundle.name}: ${bundle.effects.map((e) => e.name).join(', ')}. Add it from any effects list.`)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(null)
  }
  const forget = async (bundle: ImportedBundle) => {
    studio?.removeBundle(IMPORTED + bundle.id)
    await removeImported(bundle.id)
    setImports(importedBundles())
  }

  const players = studio?.players ?? []
  const buses = studio?.strips.filter((s) => s.plan.bus) ?? []
  const parts = studio?.active ? studio.parts : []
  const peak = (id: string) => peaks[id] ?? -Infinity
  const card = (strip: Strip) => (
    <StripCard key={strip.plan.id} studio={studio as Studio} strip={strip} peak={peak(strip.plan.id)} open={open.has(strip.plan.id)}
      onToggle={() => toggle(strip.plan.id)} onError={fail} onPractice={(part) => session.setPart(part)} hasImports={imports.length > 0} />
  )

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="calibration studio-dialog" role="dialog" aria-label="Studio">
        <h2>Studio</h2>
        <p>
          {studio?.kind === 'imported'
            ? <>Mixer from <strong>{studio.name}</strong>{studio.from ? ` (${studio.from})` : ''}. Changes stay set for your next visit.</>
            : studio?.kind === 'parts'
              ? 'A strip for each part of this piece, all sending to a shared room. Changes are kept for this piece. Import a DAWproject to set up a mixer like your DAW’s instead.'
              : 'Effects on everything Étude plays. Import a DAWproject to set up a mixer like your DAW’s, with a strip for each instrument track.'}
        </p>
        <div className="studio-actions">
          <input ref={projectPicker} type="file" accept=".dawproject" hidden aria-label="DAWproject file"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (file) void importProject(file)
            }} />
          <button type="button" className="small-button" disabled={!studio || busy !== null} onClick={() => projectPicker.current?.click()}
            title="Bitwig Studio, Studio One and Cubase save .dawproject files. REAPER and others export one through a converter.">
            {busy === 'project' ? 'Importing…' : 'Import DAWproject…'}
          </button>
          {studio?.active && (
            <button type="button" className="small-button" title={studio.kind === 'parts' ? 'Play this piece as one mix' : 'Forget the imported mixer'}
              onClick={() => {
                void studio.clear()
                setNotice(null)
              }}>
              Remove strips
            </button>
          )}
          {studio?.partStripsOff && (
            <button type="button" className="small-button" onClick={() => void studio.addPartStrips()}>
              Add a strip per part
            </button>
          )}
        </div>
        {error && <p className="instrument-error" role="alert">{error}</p>}
        {notice && <p className="small studio-notice">{notice}</p>}

        {studio?.kind === 'imported' && parts.length > 0 && (
          <section className="studio-section">
            <h3>Parts</h3>
            <div className="studio-parts">
              {parts.map((part) => (
                <div key={part.index} className="studio-part">
                  <span>{part.name}{part.index === studio.practised ? ' · yours' : ''}</span>
                  {part.index !== studio.practised && (
                    <button type="button" className="small-button" title={`Practice ${part.name}; the other parts play along`}
                      onClick={() => session.setPart(part.index)}>
                      Practice
                    </button>
                  )}
                  <select aria-label={`Strip for ${part.name}`} value={studio.stripOfPart(part.index)?.plan.id ?? ''} onChange={(e) => studio.assign(part.index, e.target.value || null)}>
                    {players.map((s) => <option key={s.plan.id} value={s.plan.id}>{s.plan.name}</option>)}
                    <option value="">Master</option>
                  </select>
                </div>
              ))}
            </div>
            <p className="muted small">Your own notes play through the strip of the part you practice. The other parts play along.</p>
          </section>
        )}

        {players.length > 0 && (
          <section className="studio-section">
            <h3>Strips</h3>
            <ol className="strips">{players.map(card)}</ol>
          </section>
        )}
        {buses.length > 0 && (
          <section className="studio-section">
            <h3>Buses</h3>
            <ol className="strips">{buses.map(card)}</ol>
          </section>
        )}

        {studio && master && (
          <section className="studio-section">
            <h3>Master</h3>
            <div className="strip-head master-head">
              <label className="strip-fader" title="Volume">
                <input type="range" min={FADER_FLOOR_DB} max={6} step={0.5} value={studio.masterDb} aria-label="Master volume"
                  onChange={(e) => studio.setMasterDb(Number(e.target.value))} onDoubleClick={() => studio.setMasterDb(0)} />
                <output>{dbText(studio.masterDb)}</output>
              </label>
              <Meter db={peak('master')} label="Output level" />
              <span className="muted small fx-meter">
                {peak('master') > SILENT_DB ? `${peak('master').toFixed(1)} dB` : 'Silent'}
                {master.latencyMs >= 0.05 && ` · adds ${master.latencyMs.toFixed(1)} ms of delay`}
              </span>
            </div>
            {studio.masterSkipped.length > 0 && <p className="muted small">Left out: {studio.masterSkipped.join(', ')}.</p>}
            <ChainEditor chain={master} onError={fail} hasImports={imports.length > 0} />
          </section>
        )}

        {studio && (
          <details className="studio-section fx-imports">
            <summary>WebCLAP plug-ins{imports.length ? ` (${imports.length})` : ''}</summary>
            <input ref={pluginPicker} type="file" accept=".wclap.tar.gz,.tar.gz,.tgz,.tar" hidden aria-label="WebCLAP bundle"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (file) void importPlugin(file)
              }} />
            <button type="button" className="small-button" disabled={busy !== null} onClick={() => pluginPicker.current?.click()}
              title="Add effects from a WebCLAP bundle (.wclap.tar.gz), the format openDAW imports">
              {busy === 'plugin' ? 'Importing…' : 'Import WebCLAP…'}
            </button>
            {imports.length > 0 && (
              <ul className="fx-imported">
                {imports.map((b) => (
                  <li key={b.id}>
                    <span>{b.name} <span className="muted small">· {b.effects.length} {b.effects.length === 1 ? 'effect' : 'effects'}</span></span>
                    <button type="button" className="small-button" aria-label={`Remove ${b.name}`} onClick={() => void forget(b)}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}

        <footer>
          <button type="button" className="primary" onClick={onClose}>Close</button>
        </footer>
      </div>
    </div>
  )
}
