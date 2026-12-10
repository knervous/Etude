import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const env = { ...process.env }
// Eltania uses the generic token name for read-only reports.
delete env.CLOUDFLARE_API_TOKEN
delete env.CLOUDFLARE_REPORTS_TOKEN
if (env.CLOUDFLARE_DEPLOY_TOKEN?.trim()) env.CLOUDFLARE_API_TOKEN = env.CLOUDFLARE_DEPLOY_TOKEN.trim()

const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url))
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { env, stdio: 'inherit' })
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
