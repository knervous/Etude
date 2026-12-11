# Étude

Sight-reading and piano practice in the browser, with a MIDI keyboard or the computer keys. The staff stays in front and every note you play is graded against it. Under the staff, a keyboard can show the notes falling onto it and a pair of hands playing the part, with a suggested finger for each note.

[etude.eltania.com](https://etude.eltania.com) · [Source](https://github.com/knervous/Etude)

## Why

Most people who learn the piano practise alone, between lessons or without them. Three things are hard to get on your own:

- **Reading.** Falling-note apps are easy to play along with, but they train you to follow coloured bars, not to read the staff. Notation apps show the music but do not listen to you.
- **Honest feedback.** Without a teacher, nobody tells you which notes were wrong, early or late, or which bars keep going wrong.
- **Fingering and hand movement.** The question beginners ask most is which finger plays which note, and how the hand gets from one position to the next.

Étude keeps the notation as the main view and listens through a MIDI keyboard. In Wait mode the music waits for the right notes, in Play mode it grades each note as good, early, late or missed, and in Listen mode it plays the piece while you read. Loops target the bars you miss and speed up as you get them. For how a passage sits under the hand, Étude suggests a finger for each note on the staff. It also draws hands that play those fingers on a 3D keyboard, planned from the notes and solved for a small, medium or large hand.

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

## Run it locally

You need Node 22.12 or later, and Chrome or Edge for Web MIDI. Other browsers work with the computer keys.

```bash
npm install
npm run library:fetch          # scores into library/, the GeneralUser GS sound pack into soundfonts/
npm run library:grunewald      # optional: the Grunewald transcription, from an Eltania checkout beside Etude
npm run dev                    # http://localhost:5173
```

`library:fetch` sparse-clones the score sources into `.sources/` and writes `library/index.json`. Run it again to update. `--only=opentiles,lieder,soundfont` limits what it fetches. `library:grunewald` takes the Eltania checkout's path as an argument if it is not at `../eltania`.

The concert grand is built from a 296 MiB download, so it is not fetched. Download the Salamander Grand Piano SF2 from [FreePats](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html), then run `node tools/build-grand-sf3.mjs <file.sf2>`. This needs ffmpeg on the PATH and writes `soundfonts/SalamanderGrand.sf3`.

The dev server serves `library/`, `soundfonts/` and `recordings/` under `/media`. They are all gitignored.

No keyboard: `A W S E D F T G Y H U J K O L P ;` play C to E, and `Z`/`X` change the octave.

```bash
npm test               # vitest
npm run lint           # oxlint
npm run build          # type-check and production build into dist/
npm run kernel         # rebuild src/hands/kernel.wasm from assembly/chain.ts (AssemblyScript, SIMD)
```

`http://localhost:5173/tools/hands-lab.html` poses the hands on short passages without the studio. Use `?piece=scale|fast|black|bmajor|chords|octaves|alberti|leaps`, `?t=<ms>` to freeze time, or `?play=1` to loop.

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

## How it fits together

```
MusicXML, MXL, MEI, ABC ─► Verovio ─► SVG ─► ui/StaffView.tsx
MIDI file ─► score/midiImport.ts ─┘ ├─► MEI ─► score/mei.ts
                                    └─► timemap ─► score/build.ts ─► Score
MIDI in ─► input/input.ts ─► session.ts ─► practice/engine.ts
                                 └─► audio/synth.ts, ui/RollView.tsx
Score ─► hands/fingering.ts, hands/motion.ts ─► plan
     plan ─► hands/bakePool.ts ─► hands/bake.worker.ts (kernel.wasm) ─► poses ─► ui/HandsView.tsx (three.js)
                    └─► the browser's private file system (OPFS), for the next visit
```

The hands are planned in a worker. `fingering.ts` chooses a finger for each note with Parncutt-style rules whose spans come from the hand's size (`spans.ts`). `motion.ts` plans where the hand goes and when. Workers then solve every pose ahead of the playhead, with the finger solve in WebAssembly. They keep the result in OPFS, so a piece opened before shows its hands at once.

## Licence

Étude's own code is released under [MIT No Attribution](LICENSE) (MIT-0). You may use, copy, change and share it for any purpose, with no conditions, not even keeping a notice. The licence covers Étude's code only. The components and assets below keep their own licences. The Grunewald composition and recording, the Eltania mark and the cover photograph are not included.

## Sources and licences

| Source | Used for | Licence |
|---|---|---|
| [OpenTiles catalogue](https://github.com/KunalGehlot/OpenTiles/tree/main/catalogue) | scores (MusicXML) | CC0 |
| [OpenScore Lieder](https://github.com/OpenScore/Lieder) | scores (MXL) | CC0 |
| [GeneralUser GS](https://www.schristiancollins.com/generaluser.php) by S. Christian Collins, as shipped by [SpessaSynth](https://github.com/spessasus/SpessaSynth/tree/master/soundfonts) | built-in sounds (SF3) | GeneralUser GS licence |
| [Salamander Grand Piano](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html) by Alexander Holm, reduced and compressed for Étude (`tools/build-grand-sf3.mjs`) | concert grand (SF3) | CC-BY 3.0 |
| [Momentum Human Rig](https://github.com/facebookresearch/MHR) by Meta Platforms, Inc., re-rigged and adapted for Étude (`tools/build-hands-mhr.py` → `public/hand.glb`) | the hands | Apache-2.0 |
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

- **Fingering:** Parncutt et al. (1997), Jacobs (2001), Balliauw et al. (2017), Nakamura et al. (2020).
- **Body size:** ANSUR II (2012) hand lengths and shoulder breadth.
- **Joints and fingertips:** Crisco et al. (2015) for the thumb's CMC joint, and Furuya et al. (2011) for how fingers move together. Serina et al. (1997) and Pawluk & Howe (1999) for the fingertip pad, Ortmann (1929) for the pianist's hand.
- **Movement:** Flash & Hogan (1985) for minimum-jerk motion, Zhu et al. (2013) for the finger's arc between keys, and Goebl & Palmer (2008, 2013) for keystroke timing and the hand's posture.

## Using it

Grunewald is always featured on the landing page. **Play recording** plays Eltania's published mix after a click. **Practice Grunewald** opens a 36-bar, two-staff transcription of the REAPER piano MIDI, with simplified durations for reading. The studio's Listen mode plays the score through the GeneralUser sound pack.

Learning paths open an ordered playlist with a suggested mode and starting tempo for each piece. A full pass at 80% accuracy or higher completes the step. The daily routine and path progress are saved in the current browser.

The studio plays connected MIDI keyboards through its piano by default. Toggle **MIDI sound** in the toolbar if your keyboard has built-in sound. In **Settings → Sound**, **Import SoundFont** selects a local `.sf2` or `.sf3` instrument for the current page. Étude chooses its standard piano preset when present, or the first melodic preset. The file stays in your browser and is discarded on reload.

## Cloudflare

Étude deploys from the local checkout with Wrangler, using the Eltania client's Cloudflare account. Wrangler attaches `etude.eltania.com` as a Worker custom domain. The catalogue, scores, sound pack and recording live in the private `etude-media` R2 bucket, so every fetch passes through Étude's media gate. Keep the bucket's public development URL and public custom domains disabled. The site shell and cover art are built static assets.

```bash
npm ci
npm run cf -- whoami
npm run library:fetch
npm run library:grunewald -- ../eltania
npm run media:publish -- --remote
npm run cf:deploy
```

Run `npm run cf:login` if Wrangler needs a login. Create the private bucket once with `npm run cf -- r2 bucket create etude-media`. As in the Eltania client, `CLOUDFLARE_DEPLOY_TOKEN` can supply deployment credentials in CI.

For the first deployment, create a managed Turnstile widget for `etude.eltania.com`. Set `TURNSTILE_SITE_KEY` as a Worker variable, and set `TURNSTILE_SECRET_KEY` and an independent random `MEDIA_SESSION_SECRET` as Worker secrets. You can supply the public variable with `--var TURNSTILE_SITE_KEY:<site key>` and the secrets with `--secrets-file <local JSON path>` on the first `npm run cf:deploy -- …`. Later deploys keep those settings. The Worker checks Siteverify's hostname and action before issuing the eight-hour media cookie.

For local Worker tests, copy `.dev.vars.example` to `.dev.vars`, seed R2 with `npm run media:publish -- --local`, then use `npm run cf:dev` and open `http://localhost:8787`. The Vite dev server serves local fixtures for faster UI iteration.
