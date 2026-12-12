const SESSION_COOKIE = '__Host-etude-media'
const SESSION_SECONDS = 8 * 60 * 60
const ACTION = 'etude_media'
const PREFIX = 'etude/'
const encoder = new TextEncoder()

const noCache = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { ...noCache, ...headers } })

function signingKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

async function hasSession(request, secret) {
  const cookie = (request.headers.get('Cookie') ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(SESSION_COOKIE + '='))
  const value = cookie?.slice(SESSION_COOKIE.length + 1)
  const match = /^(\d+\.[0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(value ?? '')
  if (!match || Number(match[1].split('.')[0]) <= Math.floor(Date.now() / 1000)) return false
  const signature = Uint8Array.from(atob(match[2].replace(/-/g, '+').replace(/_/g, '/')), (byte) => byte.charCodeAt(0))
  return crypto.subtle.verify('HMAC', await signingKey(secret), signature, encoder.encode(match[1]))
}

async function issueSession(token, env, hostname) {
  const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token }),
    signal: AbortSignal.timeout(8000),
  })
  if (!result.ok) return json({ error: 'Can’t verify access right now. Try again in a moment.' }, 503)
  const check = await result.json()
  const expectedChallenge = check.hostname === env.TURNSTILE_HOSTNAME && check.action === ACTION
  // Siteverify's official dummy response has a synthetic hostname and no action.
  const localTest = ['localhost', '127.0.0.1'].includes(hostname) &&
    env.TURNSTILE_HOSTNAME === 'localhost' &&
    env.TURNSTILE_SECRET_KEY === '1x0000000000000000000000000000000AA' &&
    check.metadata?.result_with_testing_key === true
  if (!check.success || (!expectedChallenge && !localTest)) {
    return json({ error: 'Verification failed or expired. Try again.' }, 403)
  }
  const claim = (Math.floor(Date.now() / 1000) + SESSION_SECONDS) + '.' + crypto.randomUUID()
  const mac = await crypto.subtle.sign('HMAC', await signingKey(env.MEDIA_SESSION_SECRET), encoder.encode(claim))
  const signature = btoa(String.fromCharCode(...new Uint8Array(mac))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const value = claim + '.' + signature
  return json({ authorized: true }, 200, {
    'Set-Cookie': SESSION_COOKIE + '=' + value + '; Path=/; Max-Age=' + SESSION_SECONDS + '; Secure; HttpOnly; SameSite=Lax',
  })
}

async function access(request, env, url) {
  if (!env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_HOSTNAME || !env.MEDIA_SESSION_SECRET) {
    return json({ error: 'Scores and audio are temporarily unavailable.' }, 503)
  }
  if (request.method === 'GET') {
    return json({ authorized: await hasSession(request, env.MEDIA_SESSION_SECRET), siteKey: env.TURNSTILE_SITE_KEY })
  }
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' })
  if (request.headers.get('Origin') !== url.origin) return json({ error: 'Forbidden.' }, 403)
  if (env.ACCESS_LIMITER && !(await env.ACCESS_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' })).success) {
    return json({ error: 'Too many verification attempts. Wait a moment and try again.' }, 429)
  }
  // The token body is bounded even when the caller omits Content-Length.
  const reader = request.body?.pipeThrough(new TextDecoderStream()).getReader()
  let token = ''
  if (reader) {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      token += value
      if (token.length > 2048) {
        await reader.cancel()
        return json({ error: 'Invalid verification token.' }, 400)
      }
    }
  }
  if (!token) return json({ error: 'Invalid verification token.' }, 400)
  return issueSession(token, env, url.hostname)
}

const TEXT_MEDIA = /\.(?:json|musicxml|mei)$/

function acceptsGzip(request) {
  return (request.headers.get('Accept-Encoding') ?? '').split(',').some((part) => {
    const [coding, ...params] = part.trim().toLowerCase().split(';')
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
    return (coding === 'gzip' || coding === '*') && (!q || Number(q.slice(2)) > 0)
  })
}

function byteRange(header, size) {
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(header)
  if (!match || !(match[1] || match[2]) || size === 0) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (!Number.isSafeInteger(start) || end < start || start >= size) return null
  return { offset: start, length: end - start + 1 }
}

async function media(request, env, path) {
  if (!env.MEDIA_SESSION_SECRET || !(await hasSession(request, env.MEDIA_SESSION_SECRET))) {
    return json({ error: 'Verify access to open scores or play recordings.' }, 401)
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, HEAD' })
  const key = path.slice('/media/'.length)
  if (!/^(library|soundfonts|recordings)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:json|musicxml|mxl|mei|sf3|mp3)$/.test(key)) {
    return json({ error: 'Media not found.' }, 404)
  }
  const bucketKey = PREFIX + key
  const rangeHeader = request.headers.get('Range')
  const head = request.method === 'HEAD' || rangeHeader ? await env.MEDIA.head(bucketKey) : null
  if ((request.method === 'HEAD' || rangeHeader) && !head) return json({ error: 'Media not found.' }, 404)
  const ifRange = request.headers.get('If-Range')
  const range = request.method === 'GET' && rangeHeader && head && (!ifRange || ifRange === head.httpEtag)
    ? byteRange(rangeHeader, head.size)
    : undefined
  if (range === null) {
    return new Response(null, { status: 416, headers: { ...noCache, 'Content-Range': 'bytes */' + head.size } })
  }
  const object = request.method === 'HEAD' ? head : await env.MEDIA.get(bucketKey, range ? { range } : undefined)
  if (!object) return json({ error: 'Media not found.' }, 404)
  const headers = new Headers()
  object.writeHttpMetadata(headers)
  for (const [name, value] of Object.entries(noCache)) headers.set(name, value)
  // Scores and the catalogue are text and shrink to a tenth or less; Cloudflare does not compress the MusicXML
  // type by itself, so the worker gzips them. Whole responses only: a byte range keeps the stored bytes.
  if (TEXT_MEDIA.test(key)) headers.set('Vary', 'Accept-Encoding')
  if (request.method === 'GET' && !range && TEXT_MEDIA.test(key) && acceptsGzip(request)) {
    headers.set('Content-Encoding', 'gzip')
    headers.set('ETag', 'W/' + object.httpEtag)
    const body = new Response(object.body).body.pipeThrough(new CompressionStream('gzip'))
    return new Response(body, { status: 200, headers, encodeBody: 'manual' })
  }
  headers.set('ETag', object.httpEtag)
  headers.set('Accept-Ranges', 'bytes')
  headers.set('Content-Length', String(range?.length ?? object.size))
  if (range) headers.set('Content-Range', 'bytes ' + range.offset + '-' + (range.offset + range.length - 1) + '/' + object.size)
  return new Response(request.method === 'HEAD' ? null : object.body, { status: range ? 206 : 200, headers })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    try {
      if (url.pathname === '/api/access') return await access(request, env, url)
      if (url.pathname.startsWith('/media/')) return await media(request, env, url.pathname)
      return json({ error: 'Not found.' }, 404)
    } catch (error) {
      console.error('Etude request failed', url.pathname, error instanceof Error ? error.name : 'Error')
      return json({ error: 'Scores and audio are temporarily unavailable.' }, 503)
    }
  },
}
