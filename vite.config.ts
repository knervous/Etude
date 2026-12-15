/// <reference types="vitest/config" />
import basicSsl from '@vitejs/plugin-basic-ssl'
import react from '@vitejs/plugin-react'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import { configDefaults } from 'vitest/config'

const root = fileURLToPath(new URL('.', import.meta.url))
const types: Record<string, string> = {
  '.json': 'application/json',
  '.musicxml': 'application/vnd.recordare.musicxml+xml',
  '.xml': 'application/xml',
  '.mxl': 'application/vnd.recordare.musicxml',
  '.mei': 'application/mei+xml',
  '.mid': 'audio/midi',
  '.mp3': 'audio/mpeg',
  '.sf3': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
}

// Fixtures are available only in the Vite dev server. Wrangler dev exercises the
// production Worker with a local R2 binding and the Turnstile test keys.
function localMedia(): Plugin {
  return {
    name: 'local-media',
    configureServer(server) {
      server.middlewares.use('/api/access', (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end('{"authorized":true}')
      })
      server.middlewares.use('/media', (req, res) => {
        const path = (req.url ?? '/').split('?')[0]
        const media = /^\/(library|soundfonts|recordings)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:json|musicxml|mxl|mei|sf3|mp3)$/
        const cmajorRuntime = /^\/soundfonts\/cmajor-piano\/(?:cmaj_api\/)?[A-Za-z0-9_-]+\.js$/
        // WebCLAP bundles: module.wasm and the plugin's page, scripts and styles.
        const webclap = /^\/soundfonts\/webclap\/(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.(?:wasm|html|js|css)$/
        if (!media.test(path) && !cmajorRuntime.test(path) && !webclap.test(path)) {
          res.writeHead(404).end()
          return
        }
        const file = join(root, path)
        const info = statSync(file, { throwIfNoEntry: false })
        if (!info?.isFile()) {
          res.writeHead(404).end()
          return
        }
        res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-cache')
        res.setHeader('Accept-Ranges', 'bytes')
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
        const start = range ? Number(range[1]) : 0
        const end = range?.[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1
        if (start >= info.size || start > end) {
          res.writeHead(416, { 'Content-Range': 'bytes */' + info.size }).end()
          return
        }
        if (range) res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + end + '/' + info.size, 'Content-Length': end - start + 1 })
        else res.setHeader('Content-Length', info.size)
        if (req.method === 'HEAD') res.end()
        else createReadStream(file, { start, end }).pipe(res)
      })
    },
  }
}

// The link preview image (index.html's og:image) at a fixed address: the page's other assets are hashed.
function previewImage(): Plugin {
  return {
    name: 'preview-image',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'og.jpg', source: readFileSync(join(root, 'public', 'og.jpg')) })
    },
  }
}

// The dev server is plain http on localhost:4480. Only `--mode lan` (npm run dev:lan) serves the local network, over
// HTTPS with a self-signed certificate on a port of its own: a phone or tablet must reach the page as a secure origin
// for Web MIDI, the synth's audio worklet and the hands' saved poses, and plain http on a LAN address is not one
// (only localhost is). The two can run side by side, each with its own dependency cache.
export default defineConfig(({ mode }) => ({
  plugins: [react(), localMedia(), previewImage(), ...(mode === 'lan' ? [basicSsl({ name: 'etude-dev' })] : [])],
  optimizeDeps: { exclude: ['verovio'] },
  // Explicitly exclude the legacy public/soundfonts location from deploys.
  publicDir: false,
  build: { chunkSizeWarningLimit: 9000 },
  // .sources holds checkouts of other projects, with test files of their own.
  test: { environment: 'node', exclude: [...configDefaults.exclude, '.sources/**'] },
  ...(mode === 'lan' ? { cacheDir: 'node_modules/.vite-lan' } : {}),
  server: mode === 'lan' ? { port: 4443, strictPort: true, host: true } : { port: 4480 },
}))
