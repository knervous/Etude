# Étude

Sight-reading and piano practice in the browser, with a MIDI keyboard or the computer keys. The staff stays in front and every note you play is graded against it. Under the staff, a keyboard can show the notes falling onto it and a pair of hands playing the part, with a suggested finger for each note.

[etude.eltania.com](https://etude.eltania.com) · [Source](https://github.com/knervous/Etude)

![Grunewald on the staff, with the keyboard under it: notes falling onto the keys, key lanes, and both hands playing](docs/images/staff-and-hands.jpg)

## Why

Most people who learn the piano practise alone, between lessons or without them. Three things are hard to get on your own:

- **Reading.** Falling-note apps are easy to play along with, but they train you to follow coloured bars, not to read the staff. Notation apps show the music but do not listen to you.
- **Honest feedback.** Without a teacher, nobody tells you which notes were wrong, early or late, or which bars keep going wrong.
- **Which finger, and how the hand moves.** The question beginners ask most is which finger plays which note, and how the hand gets from one position to the next.

Étude keeps the notation as the main view and listens through a MIDI keyboard. In Wait mode the music waits for the right notes, in Play mode it grades each note as good, early, late or missed, and in Listen mode it plays the piece while you read. Loops target the bars you miss and speed up as you get them. For how a passage sits under the hand, Étude suggests a finger for each note on the staff. It also draws hands that play those fingers on a 3D keyboard, planned from the notes and solved for a small, medium or large hand.

![The 3D hands playing Grunewald as the notes fall onto the keys](docs/images/hands.gif)

## Features

- Modes: wait, play (good / early / late / missed), listen
- Staff as page, book (two pages that turn as you play) or strip, with wrong-note ghosts, hints when stuck and a read-ahead mask (R)
- A keyboard under the staff (toolbar), drawn in 3D or 2D, with switches for falling notes, hands, note names, key lanes, see-through hands, next keys and a camera lock; or the piano roll alone
- Suggested fingers on the staff; choose your own on any note and the plan keeps them where it can
- Transpose up or down by semitones: the score, the sound and the hands all move to the new key
- Loops (drag across the bar strip, or pick a weak spot) with a coach that adds 5% after each clean pass
- Library: OpenTiles and OpenScore Lieder scores, the Grunewald transcription, and technique: five-finger patterns, scales, arpeggios, cadences, Hanon and trills, in every key and rhythm
- Open your own MusicXML, MXL, MEI, ABC or MIDI files; they are read in the browser and not uploaded
- Learning paths, a daily routine, opt-in practice tracking, backup export and import
- Built-in piano (GeneralUser GS), the Salamander concert grand, or a local SoundFont; sustain pedal; latency check
- Hands and part select, tempo 20–150%, metronome, count-in

<p>
  <img src="docs/images/piano-roll.jpg" alt="The piano roll close up: both hands, note names and key lanes" width="49%">
  <img src="docs/images/learning-paths-and-technique.jpg" alt="The library: learning paths and technique exercises" width="49%">
</p>

## Using it

Grunewald is always featured on the landing page. **Play recording** plays Eltania's published mix after a click. **Practice Grunewald** opens a 36-bar, two-staff transcription of the REAPER piano MIDI, with simplified durations for reading. The studio's Listen mode plays the score through the GeneralUser sound pack.

Learning paths open an ordered playlist with a suggested mode and starting tempo for each piece. A full pass at 80% accuracy or higher completes the step. The daily routine and path progress are saved in the current browser.

The studio plays connected MIDI keyboards through its piano by default. Toggle **MIDI sound** in the toolbar if your keyboard has built-in sound. In **Settings → Sound**, **Import SoundFont** selects a local `.sf2` or `.sf3` instrument for the current page. Étude chooses its standard piano preset when present, or the first melodic preset. The file stays in your browser and is discarded on reload.

No MIDI keyboard? The computer keys `A W S E D F T G Y H U J K O L P ;` play C to E, and `Z`/`X` change the octave.

## Keys

| Key | Action |
|---|---|
| Space | play / pause |
| Enter | restart |
| ← → | bar |
| ↑ ↓ | tempo ±5% |
| 1 2 3 | both / right / left |
| `[` `]` `\` | loop start / end / toggle |
| M | metronome |
| R | read-ahead |
| − = 0 | notation size smaller / larger / 100% |
| `/` | library |

## Contributing

Bugs and ideas go to [GitHub Issues](https://github.com/knervous/Etude/issues). To run Étude locally, see how it is built, or deploy it, read [DEVELOPMENT.md](DEVELOPMENT.md).

## Licence

Étude's own code is released under [MIT No Attribution](LICENSE) (MIT-0). You may use, copy, change and share it for any purpose, with no conditions, not even keeping a notice. The licence covers Étude's code only. The components and assets below keep their own licences. The Grunewald composition and recording, the Eltania mark and the cover photograph are not included.

## Sources and licences

| Source | Used for | Licence |
|---|---|---|
| [OpenTiles catalogue](https://github.com/KunalGehlot/OpenTiles/tree/main/catalogue) | scores (MusicXML) | CC0 |
| [OpenScore Lieder](https://github.com/OpenScore/Lieder) | scores (MXL) | CC0 |
| [GeneralUser GS](https://www.schristiancollins.com/generaluser.php) by S. Christian Collins, as shipped by [SpessaSynth](https://github.com/spessasus/SpessaSynth/tree/master/soundfonts) | built-in sounds (SF3) | GeneralUser GS licence |
| [Salamander Grand Piano](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html) by Alexander Holm, reduced and compressed for Étude | concert grand (SF3) | CC-BY 3.0 |
| [Momentum Human Rig](https://github.com/facebookresearch/MHR) by Meta Platforms, Inc., re-rigged and adapted for Étude (`public/hand.glb`) | the hands | Apache-2.0 |
| [Human skin close-up](https://commons.wikimedia.org/wiki/File:Human_skin_close-up.jpg) by Montavius Howard (TongCreator) | skin texture detail on the hands | CC0 |
| [Verovio](https://www.verovio.org/) by the RISM Digital Center and contributors | engraving | LGPL-3.0 |
| [SpessaSynth](https://github.com/spessasus/SpessaSynth) | sound | Apache-2.0 |
| [three.js](https://threejs.org/) | 3D keyboard and hands | MIT |
| [React](https://react.dev/) | interface | MIT |
| [fflate](https://github.com/101arrowz/fflate) | compression | MIT |
| [AssemblyScript](https://www.assemblyscript.org/) standard library, compiled into `src/hands/kernel.wasm` | finger solve | Apache-2.0 (with MIT and Sun notices for its maths) |
| [Octicons](https://github.com/primer/octicons) GitHub mark, linking to this repository | home page | MIT; a GitHub trademark |

The full notices bundled with the site are in [public/third-party-notices.txt](public/third-party-notices.txt), linked from **Credits and licenses** on the home page. The Grunewald cover is a photograph by A Goddard, cropped for the landing page ([original](https://www.pexels.com/photo/high-angle-shot-of-a-piano-s-keys-7196914/), [Pexels license](https://www.pexels.com/license/)). The Grunewald composition and recording are by Paul Johnson / knervous for Eltania.

### Research behind the hands

The hand model uses published measurements and models. Each is cited in the code where it is used (`src/hands`):

- **Finger choice:** Parncutt et al. (1997), Jacobs (2001), Balliauw et al. (2017), Nakamura et al. (2020).
- **Body size:** ANSUR II (2012) hand lengths and shoulder breadth.
- **Joints and fingertips:** Crisco et al. (2015) for the thumb's CMC joint, and Furuya et al. (2011) for how fingers move together. Serina et al. (1997) and Pawluk & Howe (1999) for the fingertip pad, Ortmann (1929) for the pianist's hand.
- **Movement:** Flash & Hogan (1985) for minimum-jerk motion, Zhu et al. (2013) for the finger's arc between keys, and Goebl & Palmer (2008, 2013) for keystroke timing and the hand's posture.
