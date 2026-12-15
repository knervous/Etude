/**
 * The effects Étude's FX chain offers, all WebCLAP plugins under permissive licences: Signalsmith Basics (MIT) and
 * Airwindows (MIT, Chris Johnson, through Airwindows Consolidated), built by tools/webclap. The Airwindows list is
 * generated from airwin2rack's registry.
 */
export interface EffectType {
  /** Stable key, saved with the chain. */
  key: string
  name: string
  group: string
  description: string
  /** Who made it: Signalsmith, Airwindows, or an imported bundle's vendor. */
  maker: string
  /** Bundle folder relative to /media/. */
  bundle: string
  pluginId: string
  /** Starting values by parameter name, set when the effect is added. */
  start?: Record<string, number>
}

const BASICS = 'soundfonts/webclap/signalsmith-basics'
const AIRWINDOWS = 'soundfonts/webclap/airwindows'

const basics = (id: string, name: string, group: string, description: string, start?: Record<string, number>): EffectType => ({
  key: `signalsmith.${id}`, name, group, description, maker: 'Signalsmith', bundle: BASICS, pluginId: `uk.co.signalsmith.basics.${id}`, start,
})

const airwindows = (name: string, group: string, description: string): EffectType => ({
  key: `airwindows.${name}`, name, group, description, maker: 'Airwindows', bundle: AIRWINDOWS, pluginId: `com.airwindows.${name}`,
})

export const EFFECTS: EffectType[] = [
  basics('reverb', 'Reverb', 'Reverb', 'Signalsmith Basics: a feedback delay network room.', { wet: 0.2 }),
  basics('chorus', 'Chorus', 'Delay and modulation', 'Signalsmith Basics: a six-voice stereo chorus.'),
  basics('dynamics', 'Dynamics', 'Dynamics', 'Signalsmith Basics: compressor, expander and gate.'),
  // 2.2 ms of lookahead instead of 20 ms: every note the player plays waits for it.
  basics('limiter', 'Limiter', 'Dynamics', 'Signalsmith Basics: a lookahead limiter, set to look 2.2 ms ahead.', { attack: 0.1, release: 0.5, limit: 0.95 }),
  basics('crunch', 'Crunch', 'Warmth and tape', 'Signalsmith Basics: oversampled distortion and saturation.'),
  basics('freq-shifter', 'Frequency Shifter', 'Delay and modulation', 'Signalsmith Basics: shifts every frequency by the same amount.'),
  airwindows('kWoodRoom', 'Reverb', 'kWoodRoom is a small wooden performing space.'),
  airwindows('kStation', 'Reverb', 'kStation is a realistic small room modeled after David Bowie\'s vocal reverb.'),
  airwindows('kBeyond', 'Reverb', 'kBeyond is a recital hall.'),
  airwindows('kPlate140', 'Reverb', 'kPlate140 is a next-generation Airwindows plate reverb.'),
  airwindows('kPlate240', 'Reverb', 'kPlate240 is for the texture of smaller, gold foil reverb.'),
  airwindows('kPlateA', 'Reverb', 'kPlateA is a plate reverb, not unlike its namesake atop Abbey Road.'),
  airwindows('kPlateB', 'Reverb', 'kPlateB is a plate reverb, not unlike its namesake atop Abbey Road.'),
  airwindows('kCathedral5', 'Reverb', 'kCathedral5 lets you place yourself anywhere you like in the space.'),
  airwindows('Verbity2', 'Reverb', 'Verbity2 adds stereo crossmodulation and expands Verbity\'s feedforward reverb topology.'),
  airwindows('Chamber2', 'Reverb', 'Chamber2 is a feedforward reverb, a blur delay, and a glitch topping!'),
  airwindows('VerbTiny', 'Reverb', 'VerbTiny is a classic artificial reverb that expands reverb shape.'),
  airwindows('CreamCoat', 'Reverb', 'CreamCoat is a swiss army knife reverb with soft undersampling.'),
  airwindows('ClearCoat', 'Reverb', 'ClearCoat is an array of bright ambience reverbs.'),
  airwindows('MatrixVerb', 'Reverb', 'MatrixVerb is a wildly adjustable, strangely colorful reverb for deep and flexible spaces.'),
  airwindows('Galactic3', 'Reverb', 'Galactic3 is exactly Galactic again, but with better undersampling.'),
  airwindows('Infinity2', 'Reverb', 'Infinity2 expands Infinity with more tone shaping and a much-requested kill-switch!'),
  airwindows('TapeDelay2', 'Delay and modulation', 'TapeDelay2 is a new implementation of a flexible tape echo.'),
  airwindows('PurestEcho', 'Delay and modulation', 'PurestEcho is optimized Airwindows echo with exactly four evenly spaced taps on tap.'),
  airwindows('kChamberAR', 'Delay and modulation', 'kChamberAR is a take on tape echo into chamber echo.'),
  airwindows('ChorusEnsemble', 'Delay and modulation', 'ChorusEnsemble is a more complex, multi-tap mono chorus.'),
  airwindows('TakeCare', 'Delay and modulation', 'TakeCare is a lush chorus ensemble universe.'),
  airwindows('Vibrato', 'Delay and modulation', 'Vibrato lets you vibrato, chorus, flange, and make odd FM noises.'),
  airwindows('Tremolo', 'Delay and modulation', 'Tremolo is fluctuating saturation curves for a tubey tremolo.'),
  airwindows('AutoPan', 'Delay and modulation', 'AutoPan is for getting some organic stereo movement into your mix.'),
  airwindows('Baxandall2', 'EQ and tone', 'Baxandall2 is Baxandall, extended and made more powerful.'),
  airwindows('ToneSlant', 'EQ and tone', 'ToneSlant is a super-transparent ‘tilt EQ’ with very low Q.'),
  airwindows('SmoothEQ3', 'EQ and tone', 'SmoothEQ3 is the most approachable EQ.'),
  airwindows('Hull2', 'EQ and tone', 'Hull2 is a very clear three-band EQ.'),
  airwindows('Air4', 'EQ and tone', 'Air4 extends Air3 with controllable high frequency limiting.'),
  airwindows('Silken', 'EQ and tone', 'Silken is a high frequency boost that gives ambience and texture.'),
  airwindows('Weight', 'EQ and tone', 'Weight is a very accurate sub-bass boost based on Holt.'),
  airwindows('Infrasonic', 'EQ and tone', 'Infrasonic is a very steep subsonic filter, built like Ultrasonic.'),
  airwindows('ButterComp2', 'Dynamics', 'ButterComp2 is improved ButterComp with an output control and sound upgrades.'),
  airwindows('PurestSquish', 'Dynamics', 'PurestSquish is an open-sounding compressor with bass bloom.'),
  airwindows('VariMu', 'Dynamics', 'VariMu is a more organic variation on Pressure (a compressor)'),
  airwindows('Pressure5', 'Dynamics', 'Pressure5 expands Pressure4 with after-boost and built-in ClipOnly2.'),
  airwindows('Logical4', 'Dynamics', 'Logical4 is a classic 2-buss compressor.'),
  airwindows('BlockParty', 'Dynamics', 'BlockParty is like a moderately saturated analog limiter.'),
  airwindows('ClipOnly3', 'Dynamics', 'ClipOnly3 is just plain stinkin\' loud.'),
  airwindows('Point', 'Dynamics', 'Point is an explosive transient designer.'),
  airwindows('PurestWarm3', 'Warmth and tape', 'PurestWarm3 is a subtle tone shaper and warmth adder.'),
  airwindows('Sweeten', 'Warmth and tape', 'Sweeten is where you can find super-clean second harmonic.'),
  airwindows('Coils2', 'Warmth and tape', 'Coils2 is a transformer overdrive emulator.'),
  airwindows('Interstage', 'Warmth and tape', 'Interstage is a subtle and sophisticated analogifier.'),
  airwindows('Tube2', 'Warmth and tape', 'Tube2 extends Tube, with more sophisticated processing and input trim.'),
  airwindows('PurestDrive', 'Warmth and tape', 'PurestDrive is the magic saturation plugin of subtlety and French House tone.'),
  airwindows('Density3', 'Warmth and tape', 'Density3 refines Density to keep up with recent developments.'),
  airwindows('ToTape9', 'Warmth and tape', 'ToTape9 is Airwindows tape emulation and brightness compression.'),
  airwindows('TapeHack2', 'Warmth and tape', 'TapeHack2 brings Airwindows tape to a new level.'),
  airwindows('Console9Channel', 'Warmth and tape', 'Console9Channel is just the summing from ConsoleX.'),
  airwindows('Console9Buss', 'Warmth and tape', 'Console9Buss is just the summing from ConsoleX.'),
  airwindows('PurestConsole4', 'Warmth and tape', 'PurestConsole4 is the essence of Airwindows Console.'),
  airwindows('Wider', 'Stereo and utility', 'Wider is Airwindows stereo space shaping.'),
  airwindows('Srsly3', 'Stereo and utility', 'Srsly3 is Srsly2, with a Nonlin control to analogify the filters.'),
  airwindows('Sidepass', 'Stereo and utility', 'Sidepass is a simple utility plugin, a highpass on the side channel. Mono-maker.'),
  airwindows('SideDull', 'Stereo and utility', 'SideDull is like Sidepass, but a lowpass on the side channel. Treble-centerer.'),
  airwindows('MidSide', 'Stereo and utility', 'MidSide is the other side of the EdIsDim mid/side conversion utility plugin.'),
  airwindows('CansAW', 'Stereo and utility', 'CansAW is Chris\'s Airwindows room, in a plugin, for headphone mixers.'),
  airwindows('PurestGain', 'Stereo and utility', 'PurestGain is a high-res noise shaped gain, with smoothed fader.'),
  airwindows('EveryTrim', 'Stereo and utility', 'EveryTrim is Left/Right, Mid/Side, and Master in one plugin.'),
]

export const EFFECT_GROUPS = ['Reverb', 'Delay and modulation', 'EQ and tone', 'Dynamics', 'Warmth and tape', 'Stereo and utility']
