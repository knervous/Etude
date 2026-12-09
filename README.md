# Etude

Sight-reading practice with a MIDI keyboard. Staff notation (Verovio) plus a falling-notes roll; every note is graded.

## Run

Node 22+, Chrome or Edge (Web MIDI).

```bash
npm install
npm run library:fetch   # scores -> ./library, soundfont -> ./public/soundfonts (~35 MB, not in git)
npm run dev             # http://localhost:5173
```

No keyboard: `A W S E D F T G Y H U J K O L P ;` = C..E, `Z`/`X` octave.

## Features

- Modes: wait, play (good / early / late / missed), listen
- Wrong-note ghosts on the staff, hints when stuck
- Read-ahead mask (R), loop coach, weak-bar loops
- Results panel, bar strip, home view with streak and daily set
- Latency check (Settings > Keyboard), sustain pedal, repeats
- Hands / part select, tempo 20–150%, metronome, count-in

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
| `/` | library |

## Layout

```
MusicXML ─► Verovio ─► SVG ─► ui/StaffView.tsx
               ├─► MEI ─► score/mei.ts
               └─► timemap ─► score/build.ts ─► Score
MIDI ─► input/input.ts ─► session.ts ─► practice/engine.ts
                              └─► audio/synth.ts, ui/RollView.tsx
```

## Sources

| Source | Format | Licence |
|---|---|---|
| [OpenTiles catalogue](https://github.com/KunalGehlot/OpenTiles/tree/main/catalogue) | MusicXML | CC0 |
| [OpenScore Lieder](https://github.com/OpenScore/Lieder) | MXL | CC0 |
| [GeneralUser GS](https://github.com/spessasus/SpessaSynth/tree/master/soundfonts) | SF3 | GeneralUser GS |

Verovio (LGPL-3.0), spessasynth_lib (Apache-2.0), React, Vite.

## Dev

```bash
npm test
npm run build
```
