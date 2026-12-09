/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const libraryDir = fileURLToPath(new URL('./library', import.meta.url))
const types: Record<string, string> = {
  '.json': 'application/json',
  '.musicxml': 'application/vnd.recordare.musicxml+xml',
  '.xml': 'application/xml',
  '.mxl': 'application/vnd.recordare.musicxml',
  '.mei': 'application/mei+xml',
  '.mid': 'audio/midi',
}

// Serves ./library at /library during development. The library stays on disk until storage is set up.
function localLibrary(): Plugin {
  return {
    name: 'local-library',
    configureServer(server) {
      server.middlewares.use('/library', (req, res, next) => {
        const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0]))
        const file = join(libraryDir, path)
        if (!file.startsWith(libraryDir + sep) || !existsSync(file) || !statSync(file).isFile()) return next()
        res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-cache')
        createReadStream(file).pipe(res)
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), localLibrary()],
  optimizeDeps: { exclude: ['verovio'] },
  build: { chunkSizeWarningLimit: 9000 },
  test: { environment: 'node' },
})
