# Etude

Sight-reading practice at a MIDI keyboard, in the browser. The engraved score and a falling-notes roll both run from the same note list. You play; the app grades every note.

- **Wait**: the music stops at each note until you play it. Notes go green, or amber if you got there after a wrong note. If you play ahead, the cursor catches up smoothly.
- **Play**: keeps time at the chosen tempo and grades each note good, early, late or missed. The timing windows are in real milliseconds, so they feel the same at any tempo.
- **Listen**: plays everything while the cursor runs, so you can read along.
- **Practice controls**: practise either hand or both, or pick a part (e.g. the piano part of a song, with the voice played for you). Tempo goes from 20 to 150%. You can loop bars and see your accuracy for each pass. Click any note to jump there.
- **Score layout**: printed-style pages, or one long strip that scrolls past a fixed cursor.

## Run it

Needs Node 22+ and Chrome or Edge. Safari has no Web MIDI.

```bash
npm install
npm run library:fetch   # scores into ./library, soundfont into ./public/soundfonts (~35 MB, not in git)
npm run dev             # http://localhost:5173
```

Connect the piano by USB. A Casio Celviano's USB-to-host port should show up as a standard MIDI device. Allow MIDI access when Chrome asks. With no keyboard, use the computer keys: `A W S E D F T G Y H U J K O L P ;` play C to E, and `Z`/`X` move the octave.

"Hear my keyboard" is off by default, because a digital piano makes its own sound. Turn it on for a silent controller.

## Shortcuts

| Key | Action |
|---|---|
| Space | play / pause |
| Enter | back to the start (of the loop, when looping) |
| ← → | previous / next bar |
| ↑ ↓ | tempo ±5% |
| 1 2 3 | both hands / right / left |
| `[` `]` | set the loop start / end at the cursor's bar |
| `\` | loop on / off |
| `/` | library |

## How it works

```
MusicXML / MXL ─► Verovio (wasm) ─► SVG score ............. ui/StaffView.tsx  (cursor, note colours)
                       │
                       ├─► MEI ─► score/mei.ts  (staff, part, ties, grace notes, measures)
                       └─► timemap + MIDI values ─► score/build.ts ─► Score (notes in score ms)
                                                                        │
             Web MIDI / computer keys ─► input/input.ts ─► session.ts ─► practice/engine.ts  (pure logic, unit tested)
                                                              │                  │
                                             audio/synth.ts ◄─┘ (SpessaSynth)    └─► ui/RollView.tsx (canvas)
```

- **Scores, not MIDI files.** MIDI converted to notation spells notes wrongly and loses voices and hands. So the library is notation, and both the playback and the falling notes are generated from it.
- **One clock.** Times are in score milliseconds; the tempo factor converts to real time. Key presses use their own Web MIDI timestamps (the same clock as `performance.now()`), so the grading doesn't depend on frame rate.
- **Ties.** Verovio reports a tied note's continuations as separate onsets. They are folded into the first note, so you are never asked to strike a held note again.
- **Note ids.** They are seeded (`xmlIdSeed`), so the same piece always gives the same ids. This is ready for per-note progress tracking later.

## Library and licences

`npm run library:fetch` sparse-clones each source into `.sources/`, copies the scores into `library/`, and writes `library/index.json` with the source, licence and credit for each piece. It's safe to re-run. Nothing in `library/` is committed until storage is set up.

| Source | Pieces | Format | Licence |
|---|---|---|---|
| [OpenTiles catalogue](https://github.com/KunalGehlot/OpenTiles/tree/main/catalogue) | 81, graded 1–5 | MusicXML | CC0 / public domain. The catalogue is CC0 separately from OpenTiles' AGPL code, and no code from it is used here. |
| [OpenScore Lieder](https://github.com/OpenScore/Lieder) | 1,462 voice + piano songs | MXL | CC0 |
| [GeneralUser GS](https://github.com/spessasus/SpessaSynth/tree/master/soundfonts) (soundfont) | – | SF3 | GeneralUser GS licence: free to use and bundle, not for sale |

The status bar credits the current piece's source and licence.

Candidates for later:

- **Mutopia:** about 2,100 pieces, around 800 for keyboard. LilyPond, so it needs converting to MusicXML. Licences are PD, CC-BY or CC-BY-SA per piece.
- **PDMX:** filtered to the `no_license_conflict` subset.
- **piano-midi.de:** CC BY-SA performance MIDI, for roll-only mode.

## Code

- `npm test`: Vitest. The engine tests are pure; the score tests use real library files when `library/` exists.
- `npm run build`: type check and production build. The built app doesn't yet include the library: it is served from disk by a dev-server middleware (`vite.config.ts`) until storage exists.
- Libraries: Verovio (LGPL-3.0, used unmodified), spessasynth_lib (Apache-2.0), React, Vite.

## Next

- Repeats and voltas: playback currently reads straight through, as written.
- An "any octave" option for melody lines. Some scores write the voice with an octave clef (e.g. Heidenröslein in OpenScore uses a treble clef marked 8 up), so the expected pitch is an octave above where the note sits.
- Per-bar accuracy heat map, and saved progress for each piece and note.
- Count-in and metronome; a "hide the next bar" sight-reading drill; a pedal (CC64) display.
- Verovio in a Web Worker (the bundle is 8.9 MB, almost all of it wasm), and the library in real storage.
- More sources: Mutopia keyboard works and filtered PDMX. Difficulty ratings for the Lieder.
