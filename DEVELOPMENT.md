# Developing Étude

## Run it locally

Use Node 22.12 or later. To test a MIDI keyboard, open the app in Chrome or Edge.

```bash
npm install
npm run library:fetch          # scores into library/, the GeneralUser GS sound pack into soundfonts/
npm run library:grunewald      # import Grunewald from the neighboring Eltania checkout
npm run dev                    # http://localhost:4480
```

Run `npm run library:fetch` again to refresh the score index and sound pack. To limit a fetch, pass `-- --only=opentiles,lieder,chopin,soundfont` with the sources you want. If Eltania lives elsewhere, pass its checkout path to `npm run library:grunewald -- <path>`.

The studio uses GeneralUser GS by default. To try the concert grand locally, download the [Salamander Grand Piano SF2](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html) and run `node tools/build-grand-sf3.mjs <file.sf2>`.

Vite serves local files from `library/`, `soundfonts/`, and `recordings/` under `/media`. Git ignores those local assets.

```bash
npm test               # vitest
npm run lint           # oxlint
npm run build          # type-check and production build into dist/
npm run kernel         # rebuild src/hands/kernel.wasm from assembly/chain.ts (AssemblyScript, SIMD)
```

`http://localhost:4480/tools/hands-lab.html` poses the hands on short passages without the studio. Use `?piece=scale|fast|black|bmajor|chords|octaves|alberti|leaps`, `?t=<ms>` to freeze time, or `?play=1` to loop.

## Architecture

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

`fingering.ts` applies Parncutt-style rules and uses the selected hand size to set the reach. `motion.ts` turns those finger assignments into a movement plan. Workers solve poses ahead of the playhead with the WebAssembly kernel and cache the results in the origin private file system (OPFS) for later visits.

## Deploying to Cloudflare

Run Wrangler from the local checkout with the Eltania client’s Cloudflare account. The Worker serves the site at `etude.eltania.com` and controls access to the private `etude-media` R2 bucket. Keep the bucket’s public development URL and public custom domains disabled.

```bash
npm ci
npm run cf -- whoami
npm run library:fetch
npm run library:grunewald -- ../eltania
npm run media:publish -- --remote
npm run cf:deploy
```

Use `npm run cf:login` to sign in or set `CLOUDFLARE_DEPLOY_TOKEN` in CI. For a new environment, create the private bucket with `npm run cf -- r2 bucket create etude-media`.

For the first deployment, create a managed Turnstile widget for `etude.eltania.com`. Set `TURNSTILE_SITE_KEY` as a Worker variable, and set `TURNSTILE_SECRET_KEY` and an independent random `MEDIA_SESSION_SECRET` as Worker secrets. On the first deploy, pass the site key with `--var TURNSTILE_SITE_KEY:<site key>` and the secrets with `--secrets-file <local JSON path>`. The Worker checks the hostname and action from Siteverify before it issues an eight-hour media cookie.

To test the Worker locally, copy `.dev.vars.example` to `.dev.vars` and seed R2 with `npm run media:publish -- --local`. Run `npm run cf:dev` and open `http://localhost:8787`. Use Vite for routine UI changes.
