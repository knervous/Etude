#!/usr/bin/env node
// Fetches openly licensed scores into ./library (gitignored) and writes library/index.json.
// Sources are sparse-cloned into ./.sources so only the score files are downloaded.
// Run again to update; it is idempotent. Usage: node tools/fetch-library.mjs [--only=opentiles,lieder,chopin]
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sourcesDir = join(root, '.sources');
const libraryDir = join(root, 'library');
const only = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean);

const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString();

function sparseClone(name, url, patterns) {
  const dir = join(sourcesDir, name);
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(sourcesDir, { recursive: true });
    console.log(`cloning ${url} (sparse)`);
    git(['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', url, dir]);
  } else {
    console.log(`updating ${name}`);
    git(['fetch', '--depth', '1', 'origin'], dir);
    git(['reset', '--soft', 'FETCH_HEAD'], dir);
  }
  git(['sparse-checkout', 'set', '--no-cone', ...patterns], dir);
  git(['checkout', '-f', 'HEAD'], dir);
  return { dir, commit: git(['rev-parse', '--short', 'HEAD'], dir).trim() };
}

function walk(dir, ext, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

const pretty = (s) => s.replace(/_/g, ' ').trim();

// --- OpenTiles catalogue: CC0 / public-domain MusicXML, hand-checked, rated 1-5 for difficulty.
function opentiles() {
  const { dir, commit } = sparseClone('opentiles', 'https://github.com/KunalGehlot/OpenTiles.git', ['/catalogue/']);
  const cat = join(dir, 'catalogue');
  const index = JSON.parse(readFileSync(join(cat, 'index.json'), 'utf8'));
  const outDir = join(libraryDir, 'opentiles');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  return index.pieces.map((p) => {
    const provPath = join(cat, 'pieces', p.slug, 'provenance.json');
    const prov = existsSync(provPath) ? JSON.parse(readFileSync(provPath, 'utf8')) : {};
    cpSync(join(cat, p.score), join(outDir, `${p.slug}.musicxml`));
    return {
      id: `opentiles/${p.slug}`,
      title: p.title,
      composer: p.composer,
      died: prov.composer_death_year ?? null,
      difficulty: p.difficulty ?? null,
      source: 'OpenTiles catalogue',
      sourceUrl: prov.source_url ?? 'https://github.com/KunalGehlot/OpenTiles/tree/main/catalogue',
      credit: [prov.transcriber, prov.arranger].filter(Boolean).join('; ') || null,
      licence: p.licence,
      file: `opentiles/${p.slug}.musicxml`,
      revision: commit,
    };
  });
}

// --- OpenScore Lieder: 1,454 voice + piano songs, MusicXML (.mxl), CC0.
function lieder() {
  const { dir, commit } = sparseClone('lieder', 'https://github.com/OpenScore/Lieder.git', [
    '/scores/**/*.mxl',
    '/data/composers.yaml',
    '/LICENSE.txt',
  ]);
  const composers = new Map();
  let cur = {};
  for (const line of readFileSync(join(dir, 'data', 'composers.yaml'), 'utf8').split('\n')) {
    const m = line.match(/^\s+(path|name|died):\s*(.*)$/);
    if (m) cur[m[1]] = m[2];
    if (/^\S/.test(line) && !line.startsWith('#')) cur = {};
    if (cur.path && cur.name && !composers.has(cur.path)) composers.set(cur.path, cur);
  }
  const outDir = join(libraryDir, 'lieder');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  return walk(join(dir, 'scores'), '.mxl').map((file) => {
    // scores/<Composer>/<Set or _>/<Song>/lcNNNN.mxl
    const [composerDir, setDir, songDir, base] = relative(join(dir, 'scores'), file).split(sep);
    const c = composers.get(composerDir) ?? {};
    const id = base.replace(/\.mxl$/, '');
    cpSync(file, join(outDir, `${id}.mxl`));
    return {
      id: `lieder/${id}`,
      title: pretty(songDir),
      collection: setDir === '_' ? null : pretty(setDir),
      composer: c.name ?? pretty(composerDir.split(',').reverse().join(' ')),
      died: c.died ? Number(c.died) : null,
      difficulty: null,
      source: 'OpenScore Lieder Corpus',
      sourceUrl: `https://musescore.com/score/${id.replace(/^lc/, '')}`,
      credit: 'OpenScore Lieder Corpus contributors',
      licence: 'CC0-1.0',
      file: `lieder/${id}.mxl`,
      revision: commit,
    };
  });
}

// --- The Fryderyk Chopin Institute's encodings of Chopin's first editions: Humdrum, CC BY 4.0. One edition per
// solo piano work (chopin-works.mjs), converted to MEI with Verovio's Humdrum build since the app's Verovio has no
// Humdrum reader. The printed fingering is left out, as Étude shows its own.
/**
 * The encoders' working notes left out: their notes on the source (`!LO:TX` marked `problem`) and `sic` markers,
 * which Verovio draws in red over the score. Corrections are already in the notes; layout hints stay.
 */
function withoutEditorsNotes(krn) {
  return krn.split('\n').map((line) => {
    if (!line.startsWith('!') || line.startsWith('!!')) return line;
    return line.split('\t').map((cell) => {
      if (cell.startsWith('!LO:SIC') || (cell.startsWith('!LO:TX:') && /:problem\b/.test(cell))) return '!';
      return cell.replace(/:problem\b/g, '');
    }).join('\t');
  }).join('\n');
}

async function chopin() {
  const { dir, commit } = sparseClone('chopin', 'https://github.com/pl-wnifc/humdrum-chopin-first-editions.git', ['/kern/', '/LICENSE.txt']);
  const { chooseWorks } = await import('./chopin-works.mjs');
  const { default: createVerovioModule } = await import('verovio/wasm-hum');
  const { VerovioToolkit } = await import('verovio/esm');
  const tk = new VerovioToolkit(await createVerovioModule());
  const outDir = join(libraryDir, 'chopin');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const pieces = [];
  for (const w of chooseWorks(join(dir, 'kern'))) {
    const krn = readFileSync(join(dir, 'kern', w.file), 'utf8');
    if (!tk.loadData(`${withoutEditorsNotes(krn)}\n!!!filter: extract -I fing\n`)) {
      console.warn(`chopin: ${w.file} did not convert, left out`);
      continue;
    }
    // Verovio draws slashed turns and ties it cannot close in red, and the encoders' marked notes in pink;
    // on the page they all print in black.
    writeFileSync(join(outDir, `${w.slug}.mei`), tk.getMEI({}).replace(/ color="(?:red|hotpink|magenta)"/g, ''));
    pieces.push({
      id: w.id,
      title: w.title,
      collection: w.collection,
      composer: 'Frédéric Chopin',
      born: 1810,
      died: 1849,
      difficulty: null,
      form: w.form,
      scoring: 'Solo piano',
      ...(w.tags.length ? { tags: w.tags } : {}),
      source: 'Chopin first editions, Fryderyk Chopin Institute',
      sourceUrl: `https://github.com/pl-wnifc/humdrum-chopin-first-editions/blob/main/kern/${w.file}`,
      credit: [
        `First edition: ${w.publisher}`,
        `Digital score © The Fryderyk Chopin Institute (nifc.pl), chopinscores.org${w.editors.length ? `, encoded and edited by ${w.editors.join(', ')}` : ''}`,
        'Converted from Humdrum to MEI for Étude, without the printed fingering and the encoders’ notes',
      ].join('; '),
      licence: 'CC-BY-4.0',
      file: `chopin/${w.slug}.mei`,
      revision: commit,
    });
  }
  return pieces;
}

// --- Soundfont: GeneralUser GS (S. Christian Collins), as shipped by SpessaSynth. Free to bundle; not for sale.
function soundfont() {
  const { dir } = sparseClone('spessasynth', 'https://github.com/spessasus/SpessaSynth.git', ['/soundfonts/']);
  const out = join(root, 'soundfonts');
  mkdirSync(out, { recursive: true });
  cpSync(join(dir, 'soundfonts', 'GeneralUserGS.sf3'), join(out, 'GeneralUserGS.sf3'));
  console.log('soundfont: soundfonts/GeneralUserGS.sf3');
  // The concert grand is built from a 296 MiB download, so it is not fetched here.
  if (!existsSync(join(out, 'SalamanderGrand.sf3'))) {
    console.log('soundfont: soundfonts/SalamanderGrand.sf3 is missing. Download the Salamander Grand Piano SF2 from');
    console.log('  https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html and run node tools/build-grand-sf3.mjs <file.sf2>');
  }
}

const sources = { opentiles, lieder, chopin };
if (!only.length || only.includes('soundfont')) soundfont();
mkdirSync(libraryDir, { recursive: true });
const indexPath = join(libraryDir, 'index.json');
const previous = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, 'utf8')).pieces : [];
let pieces = previous;
for (const [name, fn] of Object.entries(sources)) {
  if (only.length && !only.includes(name)) continue;
  const fresh = await fn();
  const prefix = `${name}/`;
  pieces = pieces.filter((p) => !p.id.startsWith(prefix)).concat(fresh);
  console.log(`${name}: ${fresh.length} pieces`);
}
pieces.sort((a, b) => a.id.localeCompare(b.id));
writeFileSync(indexPath, JSON.stringify({ generated: new Date().toISOString(), pieces }, null, 1));
console.log(`library/index.json: ${pieces.length} pieces`);
