import { describe, expect, it } from 'vitest'
import { viewOf } from './views'

describe('views saved by earlier versions', () => {
  it('become the staff with its switches, or the roll with its hands', () => {
    expect(viewOf({ view: 'keys' })).toEqual({ view: 'staff', keyboard: true, falling: false, showHands: false })
    expect(viewOf({ view: 'both', rollHands: true })).toEqual({ view: 'staff', keyboard: true, falling: true, showHands: true })
    expect(viewOf({ view: 'hands' })).toEqual({ view: 'staff', keyboard: true, falling: false, showHands: true })
    expect(viewOf({ view: 'roll', rollHands: true })).toEqual({ showHands: true })
    // The staff alone, from before the keyboard had its own switch.
    expect(viewOf({ view: 'staff' })).toEqual({ keyboard: false })
  })

  it('leave today\'s prefs as they are', () => {
    expect(viewOf({ view: 'staff', keyboard: true })).toEqual({})
    expect(viewOf({ view: 'roll', showHands: false, rollHands: true })).toEqual({})
    expect(viewOf({})).toEqual({})
  })
})
