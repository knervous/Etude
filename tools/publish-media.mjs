import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
if (args.length !== 1 || !['--local', '--remote'].includes(args[0])) {
  throw new Error('Use npm run media:publish -- --local or --remote.')
}

const config = readFileSync(join(root, 'wrangler.toml'), 'utf8')
const bucket = config.match(/^bucket_name = "([^"]+)"$/m)?.[1]
if (!bucket) throw new Error('No media bucket is configured in wrangler.toml.')

const index = JSON.parse(readFileSync(join(root, 'library/index.json'), 'utf8'))
if (!index.pieces.some((piece) => piece.id === 'eltania/grunewald')) {
  throw new Error('Import Grunewald before publishing the score library.')
}
const files = [
  ...new Set(index.pieces.map(({ file }) => 'library/' + file)),
  'recordings/grunewald.mp3',
  'recordings/eltania-theme.mp3',
  'soundfonts/GeneralUserGS.sf3',
  // Built by tools/build-grand-sf3.mjs.
  'soundfonts/SalamanderGrand.sf3',
]
const types = {
  '.musicxml': 'application/vnd.recordare.musicxml+xml',
  '.mxl': 'application/vnd.recordare.musicxml',
  '.mei': 'application/mei+xml',
  '.mp3': 'audio/mpeg',
  '.sf3': 'application/octet-stream',
  '.json': 'application/json',
}
for (const name of files) {
  if (!/^(library|soundfonts|recordings)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:musicxml|mxl|mei|sf3|mp3)$/.test(name)) {
    throw new Error('Unsupported R2 media path: ' + name)
  }
  if (!statSync(join(root, name)).isFile()) throw new Error('Missing media file: ' + name)
}

function wrangler(command) {
  const result = spawnSync(process.execPath, [join(root, 'tools/wrangler.mjs'), ...command], { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) throw result.error ?? new Error('R2 upload failed.')
}

const scratch = mkdtempSync(join(tmpdir(), 'etude-media-'))
try {
  // Wrangler applies a single MIME type per bulk upload.
  for (const [extension, contentType] of Object.entries(types)) {
    const entries = files.filter((name) => extname(name) === extension)
      .map((name) => ({ key: 'etude/' + name, file: join(root, name) }))
    if (!entries.length) continue
    const manifest = join(scratch, extension.slice(1) + '.json')
    writeFileSync(manifest, JSON.stringify(entries))
    wrangler(['r2', 'bulk', 'put', bucket, args[0], '--filename', manifest, '--content-type', contentType, '--concurrency', '12',
      ...(args[0] === '--remote' ? ['--force'] : [])])
  }
  // Make the catalogue visible only after every file it references has arrived.
  wrangler(['r2', 'object', 'put', bucket + '/etude/library/index.json', args[0],
    '--file', join(root, 'library/index.json'), '--content-type', types['.json']])
} finally {
  // The directory contains only manifests, with a known set of names.
  for (const extension of Object.keys(types)) rmSync(join(scratch, extension.slice(1) + '.json'), { force: true })
  rmdirSync(scratch)
}
