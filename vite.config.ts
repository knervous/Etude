/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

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
        const media = /^\/(library|soundfonts|recordings)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:json|musicxml|mxl|sf3|mp3)$/
        const cmajorRuntime = /^\/soundfonts\/cmajor-piano\/(?:cmaj_api\/)?[A-Za-z0-9_-]+\.js$/
        if (!media.test(path) && !cmajorRuntime.test(path)) {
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

export default defineConfig({
  plugins: [react(), localMedia(), previewImage()],
  optimizeDeps: { exclude: ['verovio'] },
  // Explicitly exclude the legacy public/soundfonts location from deploys.
  publicDir: false,
  build: { chunkSizeWarningLimit: 9000 },
  test: { environment: 'node' },
  server: {
    port: 4480
  }
})
