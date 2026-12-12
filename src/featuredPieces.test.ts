import { describe, expect, it } from 'vitest'
import { featuredPieces, pickFeatured } from './featuredPieces'

describe('the featured piece', () => {
  it('is Grunewald or the Eltania Theme, each as likely', () => {
    expect(featuredPieces.map((p) => p.id)).toEqual(['eltania/grunewald', 'eltania/eltania-theme'])
    expect(pickFeatured(() => 0).title).toBe('Grunewald')
    expect(pickFeatured(() => 0.49).title).toBe('Grunewald')
    expect(pickFeatured(() => 0.5).title).toBe('Eltania Theme')
    expect(pickFeatured(() => 0.999999).title).toBe('Eltania Theme')
  })

  it('has a recording the media gate serves', () => {
    for (const p of featuredPieces) expect(p.recording).toMatch(/^\/media\/recordings\/[A-Za-z0-9_-]+\.mp3$/)
  })
})
