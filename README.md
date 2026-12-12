# Étude

Étude is a free, open-source app for practicing piano from sheet music. Play on a MIDI keyboard or your computer keyboard to check your notes and timing, loop a difficult passage, or see which fingers the 3D hands use.

[Open Étude](https://etude.eltania.com)

![Grunewald on the staff above a 3D keyboard with hands and falling notes](docs/images/staff-and-hands.jpg)

## Start practicing

Browse the score library or start with the featured piece, which pairs the original Eltania recording with a piano score you can practice.

| Mode | What to do |
|---|---|
| **Wait** | Play the notes at your own pace. The cursor moves on when you play the right notes. |
| **Play** | Start playback and keep time. The score marks early, late, and missed notes. |
| **Listen** | Follow the notation while Étude plays the score. |

- Drag across the bar strip to loop a passage. The loop can raise the tempo by five percentage points after a clean pass, up to 100%.
- Turn on **Hands** above the 3D keyboard to watch the fingering. Click a suggested finger on the staff to try another and right-click to reset it.
- Use a learning path for a sequence of pieces with suggested modes and tempos. Finish the whole piece in the listed mode with at least 80% accuracy to complete a step. Étude keeps path progress and daily practice totals in this browser.
- Open a MusicXML, MXL, MEI, ABC, or MIDI file from your device. Étude reads it in the browser.

![The 3D hands playing Grunewald](docs/images/hands.gif)

## Keyboard, sound, and display

Use Chrome or Edge for Web MIDI. Étude plays connected keyboards through its piano by default. Turn off **MIDI sound** if you want to hear your keyboard’s own sound. On a computer keyboard, use `A W S E D F T G Y H U J K O L P ;` to play from C to E in the next octave. Use `Z` and `X` to change the octave.

Under **Settings → Sound**, choose the built-in GeneralUser GS piano, the Salamander concert grand, or **Import SoundFont** to open an `.sf2` or `.sf3` file. Étude uses an imported SoundFont for the current page. For timing and sustain, use the timing check and the pedal report.

The staff has page, book, and strip layouts. Add a 2D or 3D keyboard below it or switch to the piano roll. Choose a part or one hand at a time, transpose by semitones, or set the tempo from 20% to 150%. Turn on practice tracking under **Settings → Practice** to save runs outside learning paths. Use **Your data** to export or import a backup.

<p>
  <img src="docs/images/piano-roll.jpg" alt="Piano roll with note names and two hands over the keys" width="49%">
  <img src="docs/images/learning-paths-and-technique.jpg" alt="Learning paths and technique exercises in the library" width="49%">
</p>

## Shortcuts

| Key | Action |
|---|---|
| Space | Play or pause |
| Enter | Restart |
| ← and → | Go to the previous or next bar |
| ↑ and ↓ | Change tempo by five percentage points |
| 1, 2, and 3 | Practice both hands, right hand, or left hand |
| `[`, `]`, and `\` | Set the loop start, set the loop end, or toggle the loop |
| M | Toggle the metronome |
| R | Cycle through read-ahead settings |
| −, =, and 0 | Make notation smaller, make it larger, or reset it to 100% |
| `/` | Open the library |

## Contributing

[Report a bug or suggest a change](https://github.com/knervous/Etude/issues). See [DEVELOPMENT.md](DEVELOPMENT.md) for local setup, architecture, and Cloudflare deployment.

## License and credits

[MIT No Attribution](LICENSE) (MIT-0) covers Étude’s code. Third-party components and assets carry their own licenses. The soundtrack compositions and recordings, Eltania mark, and cover photograph fall outside the code license.

[Paul Johnson / knervous](https://github.com/knervous) composed and recorded the featured Eltania music. Étude crops [A Goddard’s cover photograph](https://www.pexels.com/photo/high-angle-shot-of-a-piano-s-keys-7196914/) under the [Pexels license](https://www.pexels.com/license/). See [third-party notices](public/third-party-notices.txt) for the full credits.

| Source | Used for | License |
|---|---|---|
| [OpenTiles](https://github.com/KunalGehlot/OpenTiles/tree/main/catalogue) and [OpenScore Lieder](https://github.com/OpenScore/Lieder) | MusicXML and MXL scores | CC0 |
| [First Editions of Fryderyk Chopin's Music](https://github.com/pl-wnifc/humdrum-chopin-first-editions) by [The Fryderyk Chopin Institute](https://nifc.pl) ([chopinscores.org](https://chopinscores.org)) | Solo piano scores. Étude converts one first edition per work to MEI and omits printed fingering and encoder notes. | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [GeneralUser GS](https://www.schristiancollins.com/generaluser.php) by S. Christian Collins, via [SpessaSynth](https://github.com/spessasus/SpessaSynth/tree/master/soundfonts) | Built-in sound pack | GeneralUser GS license |
| [Salamander Grand Piano](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html) by Alexander Holm | Concert grand. Étude uses a reduced, compressed SF3. | CC BY 3.0 |
| [Momentum Human Rig](https://github.com/facebookresearch/MHR) by Meta Platforms, Inc. | Base model for Étude’s custom 3D hand rig | Apache-2.0 |
| [Human skin close-up](https://commons.wikimedia.org/wiki/File:Human_skin_close-up.jpg) by Montavius Howard (TongCreator) | Fine skin texture on the hands | CC0 |
| [Verovio](https://www.verovio.org/) by the RISM Digital Center and contributors | Music notation | LGPL-3.0 |
| [SpessaSynth](https://github.com/spessasus/SpessaSynth) | SoundFont playback | Apache-2.0 |
| [three.js](https://threejs.org/) | 3D keyboard and hands | MIT |
| [React](https://react.dev/) | Interface | MIT |
| [fflate](https://github.com/101arrowz/fflate) | Compression | MIT |
| [AssemblyScript](https://www.assemblyscript.org/) standard library | WebAssembly finger solver | Apache-2.0 with MIT and Sun math notices |
| [Octicons](https://github.com/primer/octicons) | GitHub icon | MIT. The mark is a GitHub trademark. |

### Research behind the hands

The [hand code](src/hands) cites the measurements and models it uses.

- **Finger choice** draws on Parncutt et al. (1997), Jacobs (2001), Balliauw et al. (2017), and Nakamura et al. (2020).
- **Hand size and shoulder breadth** use ANSUR II (2012).
- **Joints and fingertips** draw on Crisco et al. (2015) for the thumb joint, Furuya et al. (2011) for finger coordination, Serina et al. (1997) and Pawluk & Howe (1999) for fingertip pads, and Ortmann (1929) for the pianist’s hand.
- **Movement** draws on Flash & Hogan (1985) for minimum-jerk motion, Zhu et al. (2013) for travel between keys, and Goebl & Palmer (2008, 2013) for keystroke timing and posture.
