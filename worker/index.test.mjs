import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from './index.mjs'

const origin = 'https://etude.eltania.com'
const recording = '/media/recordings/grunewald.mp3'
const object = {
  size: 24,
  httpEtag: '"recording"',
  writeHttpMetadata: (headers) => headers.set('Content-Type', 'audio/mpeg'),
}

function fixture() {
  const env = {
    TURNSTILE_SITE_KEY: 'site-key',
    TURNSTILE_SECRET_KEY: 'widget-secret',
    TURNSTILE_HOSTNAME: 'etude.eltania.com',
    MEDIA_SESSION_SECRET: 'test-secret',
    MEDIA: {
      head: vi.fn(async () => object),
      get: vi.fn(async () => ({ ...object, body: 'test' })),
    },
  }
  return {
    env,
    request: (path, init) => worker.fetch(new Request(origin + path, init), env),
  }
}

function siteverify(overrides = {}) {
  const fetch = vi.fn(async () => Response.json({
    success: true, hostname: 'etude.eltania.com', action: 'etude_media', ...overrides,
  }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const verifyRequest = { method: 'POST', headers: { Origin: origin }, body: 'turnstile-token' }
afterEach(() => vi.unstubAllGlobals())

describe('Etude media gate', () => {
  it('rejects direct and tampered requests before accessing R2', async () => {
    const { env, request } = fixture()
    const attempts = [
      request(recording),
      request('/media/library/index.json', { method: 'HEAD' }),
      request('/media/soundfonts/GeneralUserGS.sf3', { headers: { Cookie: '__Host-etude-media=9999999999.12345678-1234-1234-1234-123456789012.' + 'f'.repeat(43) } }),
    ]
    for (const response of await Promise.all(attempts)) expect(response.status).toBe(401)
    expect(env.MEDIA.head).not.toHaveBeenCalled()
    expect(env.MEDIA.get).not.toHaveBeenCalled()
  })

  it('binds a successful challenge to its action, hostname and origin', async () => {
    const { request } = fixture()
    for (const response of [{ success: false }, { hostname: 'eltania.com' }, { action: 'some_other_action' }]) {
      siteverify(response)
      const rejected = await request('/api/access', verifyRequest)
      expect(rejected.status).toBe(403)
      expect(rejected.headers.get('Set-Cookie')).toBeNull()
    }
    const verify = siteverify()
    const foreign = { ...verifyRequest, headers: { Origin: 'https://eltania.com' } }
    expect((await request('/api/access', foreign)).status).toBe(403)
    expect(verify).not.toHaveBeenCalled()
  })

  it('rejects dummy verification on the production hostname', async () => {
    const { env, request } = fixture()
    env.TURNSTILE_HOSTNAME = 'localhost'
    env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA'
    siteverify({ hostname: 'example.com', action: undefined, metadata: { result_with_testing_key: true } })
    expect((await request('/api/access', verifyRequest)).status).toBe(403)
  })

  it('serves private, range-capable audio only with a valid session', async () => {
    const { env, request } = fixture()
    siteverify()
    const access = await request('/api/access', verifyRequest)
    expect(access.status).toBe(200)
    const setCookie = access.headers.get('Set-Cookie')
    expect(setCookie).toMatch(/; Secure; HttpOnly; SameSite=Lax$/)
    const cookie = setCookie.split(';')[0]
    const headers = { Cookie: cookie, Range: 'bytes=6-9' }
    const response = await request(recording, { headers })
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 6-9/24')
    expect(response.headers.get('Content-Length')).toBe('4')
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(env.MEDIA.get).toHaveBeenCalledWith('etude/recordings/grunewald.mp3', { range: { offset: 6, length: 4 } })
    const head = await request(recording, { method: 'HEAD', headers })
    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Length')).toBe('24')
    expect(await head.text()).toBe('')
    expect((await request(recording, { headers: { ...headers, Range: 'bytes=24-' } })).status).toBe(416)
    expect((await request('/media/library/%2Felsewhere/music.musicxml', { headers })).status).toBe(404)
  })

  it('gzips scores and the catalogue for clients that accept it, and leaves ranges and audio alone', async () => {
    const { env, request } = fixture()
    const score = '<score-partwise>' + '<measure/>'.repeat(200) + '</score-partwise>'
    const scoreObject = { ...object, size: score.length, body: score, writeHttpMetadata: (h) => h.set('Content-Type', 'application/vnd.recordare.musicxml+xml') }
    env.MEDIA.get = vi.fn(async (key) => (key.endsWith('.musicxml') ? scoreObject : { ...object, body: 'test' }))
    siteverify()
    const cookie = (await request('/api/access', verifyRequest)).headers.get('Set-Cookie').split(';')[0]
    const gzipped = await request('/media/library/eltania/grunewald.musicxml', { headers: { Cookie: cookie, 'Accept-Encoding': 'gzip, deflate, br' } })
    expect(gzipped.status).toBe(200)
    expect(gzipped.headers.get('Content-Encoding')).toBe('gzip')
    expect(gzipped.headers.get('Vary')).toBe('Accept-Encoding')
    expect(gzipped.headers.get('Content-Length')).toBeNull()
    expect(gzipped.headers.get('ETag')).toBe('W/"recording"')
    const bytes = new Uint8Array(await gzipped.arrayBuffer())
    expect(bytes.length).toBeLessThan(score.length / 5)
    expect(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()).toBe(score)

    const plain = await request('/media/library/eltania/grunewald.musicxml', { headers: { Cookie: cookie, 'Accept-Encoding': 'gzip;q=0, identity' } })
    expect(plain.headers.get('Content-Encoding')).toBeNull()
    expect(await plain.text()).toBe(score)
    const audio = await request(recording, { headers: { Cookie: cookie, 'Accept-Encoding': 'gzip' } })
    expect(audio.headers.get('Content-Encoding')).toBeNull()
    expect(audio.headers.get('Content-Length')).toBe('24')
  })

  it('serves MEI scores, gzipped like MusicXML', async () => {
    const { env, request } = fixture()
    const score = '<mei>' + '<measure/>'.repeat(200) + '</mei>'
    env.MEDIA.get = vi.fn(async () => ({ ...object, size: score.length, body: score, writeHttpMetadata: (h) => h.set('Content-Type', 'application/mei+xml') }))
    siteverify()
    const cookie = (await request('/api/access', verifyRequest)).headers.get('Set-Cookie').split(';')[0]
    const response = await request('/media/library/chopin/op28-4.mei', { headers: { Cookie: cookie, 'Accept-Encoding': 'gzip' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Encoding')).toBe('gzip')
    expect(env.MEDIA.get).toHaveBeenCalledWith('etude/library/chopin/op28-4.mei', undefined)
  })
})
