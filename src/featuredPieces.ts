import grunewald from './featured.json'

/** A piece from the Eltania soundtrack the home page features, with its recording. */
export interface FeaturedPiece {
  id: string
  title: string
  composer: string
  composerUrl: string
  recording: string
  description: string
}

export const featuredPieces: FeaturedPiece[] = [
  {
    id: grunewald.id,
    title: grunewald.title,
    composer: grunewald.composer,
    composerUrl: grunewald.composerUrl,
    recording: '/media/recordings/grunewald.mp3',
    description: 'A 36-bar piano score based on the original soundtrack performance.',
  },
  {
    id: 'eltania/eltania-theme',
    title: 'Eltania Theme',
    composer: grunewald.composer,
    composerUrl: grunewald.composerUrl,
    recording: '/media/recordings/eltania-theme.mp3',
    description: 'The soundtrack’s main theme, arranged for solo piano.',
  },
]

/** One of the featured pieces, at random. */
export function pickFeatured(random: () => number = Math.random): FeaturedPiece {
  return featuredPieces[Math.min(featuredPieces.length - 1, Math.floor(random() * featuredPieces.length))]
}
