# Developing Étude

How to run Étude locally, how it is built and how it deploys. What it is and why it exists are in the [README](README.md).

## Run it locally

You need Node 22.12 or later, and Chrome or Edge for Web MIDI. Other browsers work with the computer keys.

```bash
npm install
npm run library:fetch          # scores into library/, the GeneralUser GS sound pack into soundfonts/
npm run library:grunewald      # optional: the Grunewald transcription, from an Eltania checkout beside Etude
npm run dev                    # http://localhost:4480
```

`library:fetch` sparse-clones the score sources into `.sources/` and writes `library/index.json`. Run it again to update. `--only=opentiles,lieder,soundfont` limits what it fetches. `library:grunewald` takes the Eltania checkout's path as an argument if it is not at `../eltania`.

The concert grand's sound file is not in the repository and is not fetched. Without it, the studio plays the built-in GeneralUser GS piano.

The dev server serves `library/`, `soundfonts/` and `recordings/` under `/media`. They are all gitignored.

```bash
npm test               # vitest
npm run lint           # oxlint
npm run build          # type-check and production build into dist/
npm run kernel         # rebuild src/hands/kernel.wasm from assembly/chain.ts (AssemblyScript, SIMD)
```

`http://localhost:4480/tools/hands-lab.html` poses the hands on short passages without the studio. Use `?piece=scale|fast|black|bmajor|chords|octaves|alberti|leaps`, `?t=<ms>` to freeze time, or `?play=1` to loop.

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

## Deploying to Cloudflare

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
