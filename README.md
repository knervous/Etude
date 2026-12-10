# Etude

Sight-reading practice with a MIDI keyboard. Staff notation (Verovio) plus a falling-notes roll; every note is graded.

## Run

Node 22.12 or later, Chrome or Edge (Web MIDI). The Grunewald import expects the Eltania checkout beside Etude by default.

```bash
npm install
npm run library:fetch
npm run library:grunewald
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

| Source | Format | License |
|---|---|---|
| [OpenTiles catalogue](https://github.com/KunalGehlot/OpenTiles/tree/main/catalogue) | MusicXML | CC0 |
| [OpenScore Lieder](https://github.com/OpenScore/Lieder) | MXL | CC0 |
| [GeneralUser GS](https://github.com/spessasus/SpessaSynth/tree/master/soundfonts) | SF3 | GeneralUser GS |
| [Salamander Grand Piano](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html) by Alexander Holm, reduced and compressed for Étude (`tools/build-grand-sf3.mjs`) | SF3 | CC-BY 3.0 |

Étude renders scores with Verovio (LGPL-3.0) and plays GeneralUser GS by S. Christian Collins through SpessaSynth (Apache-2.0). The hands view draws the procedural Blender hand pair (`tools/build-hands.py` → `public/hand.glb`) with three.js (MIT). See [third-party license notices](public/third-party-notices.txt) for the bundled notices.

The Grunewald cover is a photograph by A Goddard, cropped for the landing page. [Original photograph](https://www.pexels.com/photo/high-angle-shot-of-a-piano-s-keys-7196914/) · [Pexels license](https://www.pexels.com/license/)

## Dev

```bash
npm test
npm run build
```

Grunewald is always featured on the landing page. **Play recording** plays Eltania’s published mix after a click. **Practice Grunewald** opens a 36-bar, two-staff transcription of the REAPER piano MIDI with simplified durations for reading. The studio’s Listen mode plays the score through the GeneralUser sound pack.

Learning paths open an ordered playlist with a suggested mode and starting tempo for each piece. A full pass at 80% accuracy or higher completes the step. The daily routine and path progress are saved in the current browser.

The studio plays connected MIDI keyboards through its piano by default. Toggle **MIDI sound** in the toolbar if your keyboard has built-in sound. In **Settings → Sound**, **Import SoundFont** selects a local `.sf2` or `.sf3` instrument for the current page. Étude chooses its standard piano preset when present or the first melodic preset. The file stays in your browser and is discarded on reload.

## Cloudflare

Etude deploys from the local checkout with Wrangler, using the Eltania client’s Cloudflare account. Wrangler attaches `etude.eltania.com` as a Worker custom domain. The catalogue, scores, sound pack and recording live in the private `etude-media` R2 bucket so every fetch passes through Etude’s media gate. Keep the bucket’s public development URL and public custom domains disabled. The site shell and cover art are built static assets.

```bash
npm ci
npm run cf -- whoami
npm run library:fetch
npm run library:grunewald -- ../eltania
npm run media:publish -- --remote
npm run cf:deploy
```

Run `npm run cf:login` if Wrangler needs a login. Create the private bucket once with `npm run cf -- r2 bucket create etude-media`. As in the Eltania client, `CLOUDFLARE_DEPLOY_TOKEN` can supply deployment credentials in CI.

For the first deployment, create a managed Turnstile widget for `etude.eltania.com`. Set `TURNSTILE_SITE_KEY` as a Worker variable, and set `TURNSTILE_SECRET_KEY` and an independent random `MEDIA_SESSION_SECRET` as Worker secrets. You can supply the public variable with `--var TURNSTILE_SITE_KEY:<site key>` and the secrets with `--secrets-file <local JSON path>` on the first `npm run cf:deploy -- …`. Subsequent deploys keep those settings. The Worker checks Siteverify’s hostname and action before issuing the eight-hour media cookie.

For local Worker tests, copy `.dev.vars.example` to `.dev.vars`, seed R2 with `npm run media:publish -- --local`, then use `npm run cf:dev` and open `http://localhost:8787`. The Vite dev server serves local fixtures for faster UI iteration.
