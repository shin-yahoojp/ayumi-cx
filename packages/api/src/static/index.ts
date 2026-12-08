import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Config } from '../kernel/config/config.js'
import { EDGE_HEADER, matchesEdgeSecret } from '../kernel/security/guards.js'

export const MAX_STATIC_FILES = 2000
export const MAX_STATIC_BYTES = 64 * 1024 * 1024
const MAX_DEPTH = 8
const COMPRESS_MIN_BYTES = 1024
const CONSOLE_PREFIX = '/admin/'
const CONSOLE_ENTRY = '/admin/index.html'
const SAFE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/
const VERSIONED_CLIENT = /^\/ayumi-[0-9A-Za-z.+-]{1,64}\.js$/
const HASHED_CONSOLE_ASSET = /^\/admin\/assets\//
const TRANSPORT_SECURITY = 'max-age=63072000; includeSubDomains'
const IMMUTABLE = 'public, max-age=31536000, immutable'

const CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
  webp: 'image/webp',
  woff2: 'font/woff2',
  txt: 'text/plain; charset=utf-8',
})

const COMPRESSIBLE: readonly string[] = ['html', 'js', 'mjs', 'css', 'json', 'svg', 'txt']

const REDIRECTS: ReadonlyMap<string, string> = new Map([
  ['/', CONSOLE_PREFIX],
  ['/admin', CONSOLE_PREFIX],
])

export class StaticFilesError extends Error {
  override readonly name = 'StaticFilesError'
}

interface StaticFile {
  readonly body: Uint8Array<ArrayBuffer>
  readonly gzip: Uint8Array<ArrayBuffer> | null
  readonly headers: Readonly<Record<string, string>>
}

export interface StaticSite {
  readonly size: number
  readonly paths: readonly string[]
  respond(request: Request): Response | null
}

export function consolePolicy(assetOrigins: readonly string[]): string {
  const images = ["'self'", 'data:', ...assetOrigins].join(' ')
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "style-src-attr 'none'",
    `img-src ${images}`,
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src 'self' about:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

function extensionOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot === -1 ? '' : path.slice(dot + 1).toLowerCase()
}

function cacheControl(path: string): string {
  if (VERSIONED_CLIENT.test(path) || HASHED_CONSOLE_ASSET.test(path)) return IMMUTABLE
  if (path === '/ayumi.js') return 'public, max-age=3600'
  return 'no-cache'
}

function isClientFile(path: string): boolean {
  return path === '/ayumi.js' || path === '/ayumi.debug.js' || VERSIONED_CLIENT.test(path)
}

function headersFor(path: string, config: Config): Record<string, string> {
  const contentType = CONTENT_TYPES[extensionOf(path)] ?? 'application/octet-stream'
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl(path),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  }
  if (config.secureTransport) headers['Strict-Transport-Security'] = TRANSPORT_SECURITY
  if (path.startsWith(CONSOLE_PREFIX)) {
    headers['Content-Security-Policy'] = consolePolicy(config.assetOrigins)
    headers['X-Frame-Options'] = 'DENY'
    headers['Cross-Origin-Opener-Policy'] = 'same-origin'
    headers['Permissions-Policy'] = 'camera=(), microphone=(), geolocation=(), payment=()'
  } else {
    headers['Content-Security-Policy'] = "default-src 'none'; frame-ancestors 'none'"
  }
  if (isClientFile(path)) {
    headers['Access-Control-Allow-Origin'] = '*'
    headers['Cross-Origin-Resource-Policy'] = 'cross-origin'
  }
  if (COMPRESSIBLE.includes(extensionOf(path))) headers.Vary = 'Accept-Encoding'
  return headers
}

async function listFiles(directory: string, prefix: string, depth: number, found: string[]): Promise<void> {
  if (depth > MAX_DEPTH) throw new StaticFilesError('the static directory is nested too deeply')
  const entries = await readdir(directory, { withFileTypes: true })
  entries.sort((left, right) => (left.name < right.name ? -1 : 1))
  for (const entry of entries) {
    if (!SAFE_SEGMENT.test(entry.name)) continue
    const relative = `${prefix}/${entry.name}`
    if (entry.isDirectory()) await listFiles(join(directory, entry.name), relative, depth + 1, found)
    else if (entry.isFile() && Object.hasOwn(CONTENT_TYPES, extensionOf(entry.name))) found.push(relative)
    if (found.length > MAX_STATIC_FILES)
      throw new StaticFilesError('the static directory holds too many files')
  }
}

async function loadFile(root: string, path: string, config: Config): Promise<StaticFile> {
  const location = join(root, ...path.split('/').filter((segment) => segment !== ''))
  const info = await lstat(location)
  if (!info.isFile()) throw new StaticFilesError('a static file changed while it was read')
  const body = new Uint8Array(await readFile(location))
  const compress = COMPRESSIBLE.includes(extensionOf(path)) && body.length >= COMPRESS_MIN_BYTES
  return {
    body,
    gzip: compress ? new Uint8Array(gzipSync(body, { level: 9 })) : null,
    headers: headersFor(path, config),
  }
}

function acceptsGzip(request: Request): boolean {
  const header = request.headers.get('accept-encoding')
  if (header === null) return false
  return header
    .toLowerCase()
    .split(',')
    .some((part) => {
      const [coding = '', ...parameters] = part.split(';').map((piece) => piece.trim())
      if (coding !== 'gzip') return false
      return !parameters.some((parameter) => /^q=0(?:\.0{0,3})?$/.test(parameter))
    })
}

function plain(status: number, extra: Record<string, string> = {}): Response {
  return new Response(null, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extra,
    },
  })
}

function edgeRejected(config: Config, edgeSecrets: readonly string[], request: Request): boolean {
  if (config.edge !== 'required') return false
  return !matchesEdgeSecret(edgeSecrets, request.headers.get(EDGE_HEADER))
}

export interface StaticSiteOptions {
  readonly directory: string
  readonly config: Config
  readonly edgeSecrets: readonly string[]
}

export async function loadStaticSite(options: StaticSiteOptions): Promise<StaticSite> {
  const { directory, config, edgeSecrets } = options
  const paths: string[] = []
  try {
    await listFiles(directory, '', 0, paths)
  } catch (error) {
    if (error instanceof StaticFilesError) throw error
    throw new StaticFilesError('the static directory cannot be read', { cause: error })
  }
  const files = new Map<string, StaticFile>()
  let total = 0
  for (const path of paths) {
    const file = await loadFile(directory, path, config)
    total += file.body.length
    if (total > MAX_STATIC_BYTES) throw new StaticFilesError('the static directory is too large')
    files.set(path, file)
  }
  const consoleEntry = files.get(CONSOLE_ENTRY)
  if (consoleEntry !== undefined) files.set(CONSOLE_PREFIX, consoleEntry)

  function respond(request: Request): Response | null {
    const path = new URL(request.url).pathname
    const redirect = REDIRECTS.get(path)
    const file = files.get(path)
    if (redirect === undefined && file === undefined) return null
    if (edgeRejected(config, edgeSecrets, request)) return plain(403)
    if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, { Allow: 'GET, HEAD' })
    if (redirect !== undefined) return plain(308, { Location: redirect })
    return file === undefined ? null : serve(request, file)
  }

  function serve(request: Request, file: StaticFile): Response {
    const gzip = acceptsGzip(request) ? file.gzip : null
    const body = gzip ?? file.body
    const headers = new Headers(file.headers)
    headers.set('Content-Length', String(body.length))
    if (gzip !== null) headers.set('Content-Encoding', 'gzip')
    return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers })
  }

  return { size: files.size, paths: [...files.keys()].sort(), respond }
}
