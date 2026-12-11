import { beforeAll, describe, expect, test } from 'vitest'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { buildScore } from '../score/build'
import { learningPaths } from '../learningPaths'
import { isTechnique, KINDS, RHYTHMS, specOf, techniqueCatalogue, techniqueId, techniqueMei, type TechniqueSpec } from './technique'

let tk: VerovioToolkit
beforeAll(async () => {
  tk = new VerovioToolkit(await createVerovioModule())
  tk.setOptions({ xmlIdSeed: 1 })
})

function load(spec: TechniqueSpec) {
  const mei = techniqueMei(spec)
  expect(tk.loadData(mei)).toBeTruthy()
  const score = buildScore(tk)
  const staff = (n: number) => score.notes.filter((x) => x.staff === score.staves[n]).sort((a, b) => a.onMs - b.onMs || a.pitch - b.pitch)
  return { mei, score, right: staff(0), left: staff(1) }
}

const spec = (s: Partial<TechniqueSpec>): TechniqueSpec => ({ kind: 'scale', key: 'c', variant: 'major', octaves: 1, motion: 'parallel', rhythm: 'eighths', ...s })

describe('technique exercises', () => {
  test('C major scale: up an octave and back, ending on a held tonic', () => {
    const { right, left } = load(spec({}))
    expect(right.map((n) => n.pitch)).toEqual([60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60])
    expect(left.map((n) => n.pitch)).toEqual([48, 50, 52, 53, 55, 57, 59, 60, 59, 57, 55, 53, 52, 50, 48])
  })

  test('keys are spelled as written: F♯ major has E♯, G♯ harmonic minor F𝄪', () => {
    const fs = load(spec({ key: 'fs' }))
    expect(fs.right.map((n) => n.pitch).slice(0, 8)).toEqual([66, 68, 70, 71, 73, 75, 77, 78])
    expect(fs.mei).toContain('pname="e" oct="5" dur="8" accid.ges="s"')
    const gs = load(spec({ key: 'gs', variant: 'harmonic' }))
    expect(gs.right.map((n) => n.pitch).slice(0, 8)).toEqual([68, 70, 71, 73, 75, 76, 79, 80])
    expect(gs.mei).toContain('accid="x"')
  })

  test('melodic minor rises with its sixth and seventh raised and falls natural', () => {
    const { right } = load(spec({ key: 'a', variant: 'melodic' }))
    expect(right.map((n) => n.pitch)).toEqual([57, 59, 60, 62, 64, 66, 68, 69, 67, 65, 64, 62, 60, 59, 57])
  })

  test('contrary motion, thirds and sixths move the left hand as written', () => {
    const contrary = load(spec({ motion: 'contrary' }))
    expect(contrary.left.map((n) => n.pitch).slice(0, 4)).toEqual([48, 47, 45, 43])
    const thirds = load(spec({ motion: 'thirds' }))
    expect(thirds.right[0].pitch - thirds.left[0].pitch).toBe(3)
    const sixths = load(spec({ motion: 'sixths' }))
    expect(sixths.right[0].pitch - sixths.left[0].pitch).toBe(8)
  })

  test('five-finger patterns carry their printed fingers', () => {
    const { right, left } = load(spec({ kind: 'five', rhythm: 'quarters' }))
    expect(right.slice(0, 8).map((n) => n.finger)).toEqual([1, 2, 3, 4, 5, 4, 3, 2])
    expect(left.slice(0, 5).map((n) => n.finger)).toEqual([5, 4, 3, 2, 1])
  })

  test('every exercise a learning path asks for is in the library', () => {
    const ids = new Set(techniqueCatalogue().map((p) => p.id))
    for (const path of learningPaths) for (const step of path.steps) if (isTechnique(step.id)) expect(ids.has(step.id), step.id).toBe(true)
  })

  test('every rhythm fills its bars, every kind loads, and every listed exercise opens', () => {
    for (const { rhythm } of RHYTHMS) {
      const { right } = load(spec({ rhythm, octaves: 2 }))
      expect(right.map((n) => n.pitch)).toEqual(load(spec({ octaves: 2 })).right.map((n) => n.pitch))
    }
    for (const { kind } of KINDS) expect(load(spec({ kind })).right.length).toBeGreaterThan(4)
    const list = techniqueCatalogue()
    expect(new Set(list.map((p) => p.id)).size).toBe(list.length)
    for (const entry of list) {
      const s = specOf(entry.id)!
      expect(techniqueId(s)).toBe(entry.id)
      const { right, left } = load(s)
      expect(right.length).toBeGreaterThan(4)
      expect(left.length).toBeGreaterThan(4)
    }
  }, 120_000)
})
