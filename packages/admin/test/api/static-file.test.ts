import { describe, expect, it, vi } from 'vitest'
import { fetchStaticFile, isSameOriginUrl } from '../../src/api/index.js'

const ORIGIN = 'https://ayumi.example.com'
const URL_OK = `${ORIGIN}/ayumi-1.2.0.js`

function streamOf(
  chunks: readonly Uint8Array[],
  onCancel: () => void = () => undefined,
): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index]
      index += 1
      if (chunk === undefined) controller.close()
      else controller.enqueue(chunk)
    },
    cancel: onCancel,
  })
}

describe('Static file fetch (api)', () => {
  it('accepts only URLs of the console origin without credentials', () => {
    expect(isSameOriginUrl(URL_OK, ORIGIN)).toBe(true)
    expect(isSameOriginUrl('https://cdn.example.org/ayumi.js', ORIGIN)).toBe(false)
    expect(isSameOriginUrl('https://user:secret@ayumi.example.com/a.js', ORIGIN)).toBe(false)
    expect(isSameOriginUrl('not a url', ORIGIN)).toBe(false)
  })

  it('never requests a file of another origin', async () => {
    const fetchFile = vi.fn(() => Promise.resolve(new Response('x')))
    expect(
      await fetchStaticFile('https://cdn.example.org/ayumi.js', {
        origin: ORIGIN,
        maxBytes: 10,
        fetch: fetchFile,
      }),
    ).toEqual({ status: 'cross_origin' })
    expect(fetchFile).not.toHaveBeenCalled()
  })

  it('requests without credentials, redirects or cache and returns the bytes', async () => {
    const fetchFile = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response('abc')))
    const result = await fetchStaticFile(URL_OK, { origin: ORIGIN, maxBytes: 10, fetch: fetchFile })
    expect(result.status).toBe('ok')
    expect(result.status === 'ok' ? new TextDecoder().decode(result.bytes) : '').toBe('abc')
    expect(fetchFile.mock.calls[0]?.[1]).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
  })

  it('stops reading a body that grows past the limit without a declared length', async () => {
    const cancelled = vi.fn()
    const body = streamOf([new Uint8Array(6), new Uint8Array(6), new Uint8Array(6)], cancelled)
    const fetchFile = () => Promise.resolve(new Response(body))
    expect(await fetchStaticFile(URL_OK, { origin: ORIGIN, maxBytes: 10, fetch: fetchFile })).toEqual({
      status: 'too_large',
    })
    expect(cancelled).toHaveBeenCalled()
  })

  it('refuses a declared length over the limit before reading', async () => {
    const fetchFile = () =>
      Promise.resolve(new Response('small', { headers: { 'Content-Length': '999999999' } }))
    expect(await fetchStaticFile(URL_OK, { origin: ORIGIN, maxBytes: 10, fetch: fetchFile })).toEqual({
      status: 'too_large',
    })
  })

  it('reports failed answers and network errors, and passes an abort through', async () => {
    expect(
      await fetchStaticFile(URL_OK, {
        origin: ORIGIN,
        maxBytes: 10,
        fetch: () => Promise.resolve(new Response('', { status: 404 })),
      }),
    ).toEqual({ status: 'unavailable', httpStatus: 404 })
    expect(
      await fetchStaticFile(URL_OK, {
        origin: ORIGIN,
        maxBytes: 10,
        fetch: () => Promise.reject(new TypeError('offline')),
      }),
    ).toEqual({ status: 'unavailable', httpStatus: null })
    const controller = new AbortController()
    controller.abort()
    await expect(
      fetchStaticFile(URL_OK, {
        origin: ORIGIN,
        maxBytes: 10,
        signal: controller.signal,
        fetch: () => Promise.reject(new DOMException('aborted', 'AbortError')),
      }),
    ).rejects.toThrow('aborted')
  })
})
