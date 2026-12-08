export type StaticFileResult =
  | { status: 'ok'; bytes: Uint8Array<ArrayBuffer> }
  | { status: 'cross_origin' }
  | { status: 'unavailable'; httpStatus: number | null }
  | { status: 'too_large' }

export type StaticFetch = (url: string, init: RequestInit) => Promise<Response>

export interface StaticFileOptions {
  origin: string
  maxBytes: number
  signal?: AbortSignal
  fetch?: StaticFetch
}

export function isSameOriginUrl(url: string, origin: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.origin === origin && parsed.username === '' && parsed.password === ''
  } catch {
    return false
  }
}

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const body = response.body
  if (body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    return bytes.byteLength > maxBytes ? null : bytes
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export async function fetchStaticFile(url: string, options: StaticFileOptions): Promise<StaticFileResult> {
  if (!isSameOriginUrl(url, options.origin)) return { status: 'cross_origin' }
  const fetchImpl: StaticFetch = options.fetch ?? ((target, init) => globalThis.fetch(target, init))
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      ...(options.signal ? { signal: options.signal } : {}),
    })
  } catch (error) {
    if (options.signal?.aborted) throw error
    return { status: 'unavailable', httpStatus: null }
  }
  if (!response.ok) return { status: 'unavailable', httpStatus: response.status }
  const declared = Number(response.headers.get('Content-Length') ?? '0')
  if (declared > options.maxBytes) return { status: 'too_large' }
  const bytes = await readLimited(response, options.maxBytes)
  return bytes === null ? { status: 'too_large' } : { status: 'ok', bytes }
}
