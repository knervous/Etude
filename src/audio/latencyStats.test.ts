import { describe, expect, test } from 'vitest'
import { firstArrival, spread } from './latencyStats'

function recording(pre: number, length: number, noise: number, click?: { at: number; level: number }): Float32Array {
  const s = new Float32Array(length)
  let seed = 7
  const random = () => {
    seed = (seed * 1103515245 + 12345) >>> 0
    return (seed / 0xffffffff) * 2 - 1
  }
  for (let i = 0; i < length; i++) s[i] = noise * random()
  if (click) {
    // A ringing click: a sharp front, then a decaying tail and a quieter echo 4 ms on.
    for (let i = 0; i < 400; i++) s[pre + click.at + i] += click.level * Math.exp(-i / 60) * Math.sin(i * 0.9)
    for (let i = 0; i < 200; i++) s[pre + click.at + 192 + i] += 0.4 * click.level * Math.exp(-i / 40) * Math.sin(i * 0.7)
  }
  return s
}

describe('firstArrival', () => {
  test('finds the front of a click over room noise', () => {
    const at = firstArrival(recording(2400, 30000, 0.003, { at: 2700, level: 0.2 }), 2400)
    expect(at).not.toBeNull()
    expect(Math.abs(at! - 2700)).toBeLessThanOrEqual(3)
  })

  test('nothing heard in silence or under loud noise', () => {
    expect(firstArrival(recording(2400, 30000, 0), 2400)).toBeNull()
    expect(firstArrival(recording(2400, 30000, 0.05, { at: 2700, level: 0.08 }), 2400)).toBeNull()
  })
})

describe('spread', () => {
  test('median and worst', () => {
    expect(spread([])).toBeNull()
    expect(spread([3, 1, 2])).toEqual({ median: 2, worst: 3 })
    expect(spread([4, 1, 2, 3])).toEqual({ median: 2.5, worst: 4 })
  })
})
