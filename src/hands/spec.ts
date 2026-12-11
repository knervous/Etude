/**
 * One definition of hand size for the 3D hands and the fingering: hand length and hand breadth, mm.
 *
 * Greiner's U.S. Army hand study (1991; n = 2,307) shows every length dimension of the hand is a fixed fraction
 * of hand length (within about 1.5%) and every breadth and thickness a fixed fraction of hand breadth (within
 * about 3%), while breadth grows more slowly than length across people (ANSUR II 2012: breadth/length 0.432
 * for women and 0.457 for men; at the same length men's hands are about 7 mm broader). So a size is two
 * numbers, and the model is stretched along the hand by one and across and through it by the other.
 *
 * Presets:
 *  - small: ANSUR II female 25th percentile, which is also the first quartile of female pianists' thumb to
 *    little finger span (Boyle, Boyle & Booker 2015, 473 pianists): an octave in practice;
 *  - medium: midway between the female and male means, about the median of a pianist population split
 *    evenly between women and men: a ninth;
 *  - large: ANSUR II male 75th percentile, the third quartile of male pianists: a tenth.
 */

export type HandSize = 'small' | 'medium' | 'large'

export interface HandSpec {
  size: HandSize | 'custom'
  /** Distal wrist crease to the tip of the middle finger, mm. */
  length: number
  /** Across the knuckles of fingers 2 to 5 (metacarpale II to V), mm. */
  breadth: number
}

export const HAND_SPECS: Record<HandSize, HandSpec> = {
  small: { size: 'small', length: 174, breadth: 75 },
  medium: { size: 'medium', length: 187, breadth: 83 },
  large: { size: 'large', length: 200, breadth: 91 },
}

export function specFor(size: HandSize | undefined): HandSpec {
  return HAND_SPECS[size ?? 'medium'] ?? HAND_SPECS.medium
}

/**
 * The hand model as built (`tools/build-hands-mhr.py`, from the MHR mean hand): its wrist joint centre lies
 * about 10 mm beyond the wrist crease, 176.9 mm from the middle fingertip; 82 mm across the knuckles.
 */
export const MODEL_HAND: { length: number; breadth: number } = { length: 187, breadth: 82 }

/** Stretch of the model for a spec: along the hand (length) and across and through it (breadth). */
export function stretchFor(spec: HandSpec): { along: number; across: number } {
  return { along: spec.length / MODEL_HAND.length, across: spec.breadth / MODEL_HAND.breadth }
}

/** Thumb to little finger, flat and spread (outside edges of the tips), mm: 2.56 × breadth for women and men alike. */
export function span15(spec: HandSpec): number {
  return 2.56 * spec.breadth
}

/**
 * The widest key-centre distance a hand plays between thumb and little finger: the flat span less half the
 * width of each fingertip. For the average male pianist this gives 206 mm, Parncutt et al.'s practical
 * maximum of 15 semitones; for the large preset 212 mm, Balliauw et al.'s 18 half-white-key units.
 */
export function maxReach15(spec: HandSpec): number {
  return span15(spec) - 0.226 * spec.breadth
}

/**
 * Upper arm and forearm (shoulder to elbow, elbow to wrist joint centres), mm, in proportion to the hand: ANSUR II
 * (2012) acromion–radiale and radiale–stylion, conditional on hand length and moved to the joint centres
 * (shoulder centre ≈ 50 mm below the acromion, elbow centre ≈ 10 mm above radiale): 250/270/292 and 247/268/289
 * for S/M/L, 1.45 and 1.43 × hand length.
 */
export function armFor(spec: HandSpec): { upper: number; fore: number } {
  return { upper: 1.45 * spec.length, fore: 1.43 * spec.length }
}
