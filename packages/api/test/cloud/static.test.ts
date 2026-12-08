import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { StaticFilesError, consolePolicy, loadStaticSite } from '../../src/static/index.js'
import type { StaticSite } from '../../src/static/index.js'
import { createTestConfig, testSecret } from '../support/config.js'
import { CLIENT_BODY, writeStaticTree } from './static-tree.js'

const ORIGIN = 'http://localhost:8787'
const ASSET_ORIGIN = 'https://images.example.com'
let root: string
let site: StaticSite

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'ayumi-static-'))
  writeStaticTree(root)
  const outside = mkdtempSync(join(tmpdir(), 'ayumi-outside-'))
  writeFileSync(join(outside, 'secret.txt'), 'outside')
  symlinkSync(join(outside, 'secret.txt'), join(root, 'linked.txt'))
  symlinkSync(outside, join(root, 'linked'))
  site = await loadStaticSite({
    directory: root,
    config: createTestConfig({ AYUMI_ASSET_ORIGINS: ASSET_ORIGIN }),
    edgeSecrets: [],
  })
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function get(path: string, headers: Record<string, string> = {}, method = 'GET'): Response | null {
  return site.respond(new Request(`${ORIGIN}${path}`, { method, headers }))
}

describe('static files', () => {
  it('builds the allow-list once from regular files with known types only', () => {
    expect(site.paths).toEqual([
      '/admin/',
      '/admin/assets/index-Ab12Cd.js',
      '/admin/favicon.svg',
      '/admin/index.html',
      '/ayumi-1.2.0.js',
      '/ayumi-manifest.json',
      '/ayumi.debug.js',
      '/ayumi.js',
    ])
  })

  it.each([
    '/.env',
    '/tool.exe',
    '/linked.txt',
    '/linked/secret.txt',
    '/admin/index.html.map',
    '/%2e%2e/%2e%2e/etc/passwd',
    '/admin/..%2f..%2fpackage.json',
    '/admin%2findex.html',
    '/AYUMI.JS',
    '/ayumi.js/',
    '/admin/missing',
    '/v1/health',
    '/admin/index.html%00',
  ])('does not answer %s', (path) => {
    expect(get(path)).toBeNull()
  })

  it('resolves dot segments before the lookup, so they can only reach an allow-listed file', async () => {
    expect(await get('/admin/%2e%2e/ayumi.js')?.text()).toBe(CLIENT_BODY)
    expect(get('/admin/%2e%2e/%2e%2e/%2e%2e/.env')).toBeNull()
  })

  it('SEC-63: serves a versioned client file as immutable and cross-origin', async () => {
    const response = get('/ayumi-1.2.0.js')
    expect(response?.status).toBe(200)
    expect(Object.fromEntries(response?.headers ?? [])).toMatchObject({
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=31536000, immutable',
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    })
    expect(await response?.text()).toBe(CLIENT_BODY)
    expect(response?.headers.get('strict-transport-security')).toBeNull()
  })

  it('serves ayumi.js for an hour and ayumi.debug.js with no-cache', () => {
    expect(get('/ayumi.js')?.headers.get('cache-control')).toBe('public, max-age=3600')
    expect(get('/ayumi.js')?.headers.get('access-control-allow-origin')).toBe('*')
    expect(get('/ayumi.debug.js')?.headers.get('cache-control')).toBe('no-cache')
    expect(get('/ayumi.debug.js')?.headers.get('cross-origin-resource-policy')).toBe('cross-origin')
  })

  it('SEC-48, SEC-56: serves console files with the console policy and hardening headers', async () => {
    for (const path of ['/admin/', '/admin/index.html']) {
      const response = get(path)
      expect(response?.status).toBe(200)
      expect(Object.fromEntries(response?.headers ?? [])).toMatchObject({
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-cache',
        'content-security-policy': consolePolicy([ASSET_ORIGIN]),
        'x-frame-options': 'DENY',
        'cross-origin-opener-policy': 'same-origin',
        'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      })
      expect(response?.headers.get('access-control-allow-origin')).toBeNull()
      expect(await response?.text()).toContain('<title>Console</title>')
    }
    expect(consolePolicy([ASSET_ORIGIN])).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; style-src-attr 'none'; " +
        `img-src 'self' data: ${ASSET_ORIGIN}; font-src 'self'; connect-src 'self'; frame-src 'self' about:; ` +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    )
    expect(get('/admin/assets/index-Ab12Cd.js')?.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    )
    expect(get('/admin/favicon.svg')?.headers.get('content-type')).toBe('image/svg+xml')
  })

  it('redirects / and /admin to /admin/', () => {
    for (const path of ['/', '/admin']) {
      const response = get(path)
      expect(response?.status).toBe(308)
      expect(response?.headers.get('location')).toBe('/admin/')
    }
  })

  it('answers only GET and HEAD', async () => {
    const head = get('/ayumi.js', {}, 'HEAD')
    expect(head?.status).toBe(200)
    expect(await head?.text()).toBe('')
    const post = get('/ayumi.js', {}, 'POST')
    expect(post?.status).toBe(405)
    expect(post?.headers.get('allow')).toBe('GET, HEAD')
  })

  it('compresses text files of 1 KiB or more when the request accepts gzip', () => {
    const compressed = get('/ayumi.js', { 'accept-encoding': 'br, gzip' })
    expect(compressed?.headers.get('content-encoding')).toBe('gzip')
    expect(compressed?.headers.get('vary')).toBe('Accept-Encoding')
    expect(get('/ayumi.js', { 'accept-encoding': 'gzip;q=0' })?.headers.get('content-encoding')).toBeNull()
    expect(get('/ayumi.js')?.headers.get('content-encoding')).toBeNull()
    expect(get('/ayumi.debug.js', { 'accept-encoding': 'gzip' })?.headers.get('content-encoding')).toBeNull()
  })

  it('sends gzip bytes that decode to the file', async () => {
    const response = get('/ayumi-1.2.0.js', { 'accept-encoding': 'gzip' })
    const body = Buffer.from(await (response as Response).arrayBuffer())
    expect(gunzipSync(body).toString()).toBe(CLIENT_BODY)
    expect(response?.headers.get('content-length')).toBe(String(body.length))
  })

  it('requires the edge header when an edge is configured', async () => {
    const edged = await loadStaticSite({
      directory: root,
      config: createTestConfig({
        AYUMI_EDGE: 'required',
        AYUMI_EDGE_SECRET: testSecret(7),
        AYUMI_CLIENT_ADDRESS_HEADER: 'x-client-ip',
      }),
      edgeSecrets: [testSecret(7)],
    })
    expect(edged.respond(new Request(`${ORIGIN}/ayumi.js`))?.status).toBe(403)
    expect(
      edged.respond(new Request(`${ORIGIN}/ayumi.js`, { headers: { 'x-ayumi-edge-auth': testSecret(8) } }))
        ?.status,
    ).toBe(403)
    expect(
      edged.respond(new Request(`${ORIGIN}/ayumi.js`, { headers: { 'x-ayumi-edge-auth': testSecret(7) } }))
        ?.status,
    ).toBe(200)
  })

  it('SEC-41: adds Strict-Transport-Security when the public URL is https', async () => {
    const secure = await loadStaticSite({
      directory: root,
      config: createTestConfig({ AYUMI_PUBLIC_URL: 'https://ayumi.example.com' }),
      edgeSecrets: [],
    })
    expect(
      secure
        .respond(new Request('https://ayumi.example.com/ayumi.js'))
        ?.headers.get('strict-transport-security'),
    ).toBe('max-age=63072000; includeSubDomains')
  })

  it('refuses to start without a readable directory', async () => {
    await expect(
      loadStaticSite({ directory: join(root, 'missing'), config: createTestConfig(), edgeSecrets: [] }),
    ).rejects.toBeInstanceOf(StaticFilesError)
  })
})
