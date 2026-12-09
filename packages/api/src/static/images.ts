import { parseImagePath } from '@ayumi-cx/core'
import type { ImageType } from '@ayumi-cx/core'
import type { Config } from '../kernel/config/config.js'
import { EDGE_HEADER, matchesEdgeSecret } from '../kernel/security/guards.js'
import { IMAGE_CACHE_CONTROL, imageContentDisposition, imageContentType } from '../storage/images.js'
import type { ImageLibrary } from '../storage/images.js'

export const IMAGE_PATH_PREFIX = '/images/'
export const MAX_IMAGE_RESPONSES = 32
export const IMAGE_RESPONSE_CHUNK_BYTES = 64 * 1024
export const IMAGE_POLICY = "default-src 'none'; frame-ancestors 'none'; sandbox"
const TRANSPORT_SECURITY = 'max-age=63072000; includeSubDomains'

export interface ImageResponder {
  readonly active: number
  respond(request: Request): Promise<Response> | null
}

export interface ImageResponderOptions {
  readonly images: Pick<ImageLibrary, 'read'>
  readonly config: Config
  readonly edgeSecrets: readonly string[]
}

export function imageHeaders(id: string, type: ImageType, secureTransport: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': imageContentType(type),
    'Cache-Control': IMAGE_CACHE_CONTROL,
    'Content-Disposition': imageContentDisposition(id, type),
    'Content-Security-Policy': IMAGE_POLICY,
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  }
  if (secureTransport) headers['Strict-Transport-Security'] = TRANSPORT_SECURITY
  return headers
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

function chunkedBody(bytes: Uint8Array, done: () => void): ReadableStream<Uint8Array> {
  let offset = 0
  return new ReadableStream<Uint8Array>(
    {
      pull(controller): void {
        if (offset >= bytes.length) {
          controller.close()
          done()
          return
        }
        const end = Math.min(offset + IMAGE_RESPONSE_CHUNK_BYTES, bytes.length)
        controller.enqueue(bytes.slice(offset, end))
        offset = end
      },
      cancel(): void {
        done()
      },
    },
    { highWaterMark: 0 },
  )
}

export function createImageResponder(options: ImageResponderOptions): ImageResponder {
  const { images, config, edgeSecrets } = options
  let active = 0

  function release(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      active -= 1
    }
  }

  async function serve(request: Request, id: string, type: ImageType): Promise<Response> {
    active += 1
    const done = release()
    try {
      const bytes = await images.read(id, type)
      if (bytes === null) {
        done()
        return plain(404)
      }
      const headers = {
        ...imageHeaders(id, type, config.secureTransport),
        'Content-Length': String(bytes.length),
      }
      if (request.method === 'HEAD') {
        done()
        return new Response(null, { status: 200, headers })
      }
      return new Response(chunkedBody(bytes, done), { status: 200, headers })
    } catch {
      done()
      return plain(503, { 'Retry-After': '1' })
    }
  }

  function respond(request: Request): Promise<Response> | null {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(IMAGE_PATH_PREFIX)) return null
    const image = parseImagePath(url.pathname)
    if (image === null) return null
    if (config.edge === 'required' && !matchesEdgeSecret(edgeSecrets, request.headers.get(EDGE_HEADER))) {
      return Promise.resolve(plain(403))
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return Promise.resolve(plain(405, { Allow: 'GET, HEAD' }))
    }
    if (request.url.includes('?')) return Promise.resolve(plain(404))
    if (active >= MAX_IMAGE_RESPONSES) return Promise.resolve(plain(503, { 'Retry-After': '1' }))
    return serve(request, image.id, image.type)
  }

  return {
    get active(): number {
      return active
    },
    respond,
  }
}
