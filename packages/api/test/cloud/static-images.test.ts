import { describe, expect, it } from 'vitest'
import { createMemoryStore } from '../../src/drivers/memory.js'
import { createMemoryObjectStore } from '../../src/drivers/object-memory.js'
import type { ObjectStore } from '../../src/kernel/ports/object-store.js'
import { MAX_IMAGE_RESPONSES, createImageResponder } from '../../src/static/images.js'
import type { ImageResponder } from '../../src/static/images.js'
import {
  IMAGE_CACHE_MAX_BYTES,
  IMAGE_CACHE_TTL_MS,
  IMAGE_MISSING_TTL_MS,
  createImageLibrary,
  imageObjectMetadata,
} from '../../src/storage/images.js'
import type { ImageLibrary } from '../../src/storage/images.js'
import { createTestConfig, testSecret } from '../support/config.js'
import { createFakeClock } from '../support/fake-clock.js'
import type { FakeClock } from '../support/fake-clock.js'

const ORIGIN = 'http://localhost:8787'
const ID = 'a'.repeat(64)
const PATH = `/images/${ID}.png`

interface Counted {
  readonly store: ObjectStore
  readonly reads: string[]
  hold(): () => void
}

function countedStore(): Counted {
  const inner = createMemoryObjectStore()
  const reads: string[] = []
  let gate: Promise<void> | null = null
  return {
    reads,
    store: {
      put: (key, bytes, metadata) => inner.put(key, bytes, metadata),
      async get(key) {
        reads.push(key)
        if (gate !== null) await gate
        return inner.get(key)
      },
      delete: (key) => inner.delete(key),
      close: () => inner.close(),
    },
    hold(): () => void {
      let release = (): void => undefined
      gate = new Promise((resolve) => {
        release = () => {
          gate = null
          resolve()
        }
      })
      return release
    },
  }
}

interface Setup {
  readonly clock: FakeClock
  readonly objects: Counted
  readonly library: ImageLibrary
  readonly responder: ImageResponder
}

async function setup(environment: Record<string, string> = {}, edgeSecrets: string[] = []): Promise<Setup> {
  const clock = createFakeClock()
  const objects = countedStore()
  const config = createTestConfig(environment)
  const library = createImageLibrary({
    store: createMemoryStore({ clock }),
    objects: objects.store,
    clock,
    totalBytes: config.imageTotalBytes,
  })
  await objects.store.put(`images/${ID}.png`, Uint8Array.from([1, 2, 3]), imageObjectMetadata(ID, 'png'))
  return {
    clock,
    objects,
    library,
    responder: createImageResponder({ images: library, config, edgeSecrets }),
  }
}

async function get(
  responder: ImageResponder,
  path: string,
  init: RequestInit = {},
): Promise<Response | null> {
  return responder.respond(new Request(`${ORIGIN}${path}`, init))
}

describe('image delivery', () => {
  it('answers the stored bytes with exactly the headers of 8.8', async () => {
    const { responder } = await setup()
    const response = await get(responder, PATH)
    expect(response?.status).toBe(200)
    expect(Object.fromEntries(response?.headers.entries() ?? [])).toEqual({
      'cache-control': 'public, max-age=31536000, s-maxage=86400, immutable',
      'content-disposition': `attachment; filename="${ID}.png"`,
      'content-length': '3',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'content-type': 'image/png',
      'cross-origin-resource-policy': 'cross-origin',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    })
    expect(new Uint8Array(await (response ?? new Response()).arrayBuffer())).toEqual(
      Uint8Array.from([1, 2, 3]),
    )
  })

  it('adds transport security on https and answers HEAD without a body', async () => {
    const { responder } = await setup({
      AYUMI_PUBLIC_URL: 'https://ayumi.example.com',
      AYUMI_ENV_KIND: 'development',
    })
    const response = await get(responder, PATH, { method: 'HEAD' })
    expect(response?.status).toBe(200)
    expect(response?.headers.get('strict-transport-security')).toBe('max-age=63072000; includeSubDomains')
    expect(await response?.text()).toBe('')
  })

  it('leaves other paths to the next handler', async () => {
    const { responder } = await setup()
    for (const path of [
      '/images/',
      `/images/${ID}.svg`,
      `/images/${ID.toUpperCase()}.png`,
      `/images/${ID}.png/x`,
      '/admin/',
    ]) {
      expect(responder.respond(new Request(`${ORIGIN}${path}`))).toBeNull()
    }
  })

  it('answers 404, 405, 403 and 503 with no-store and no cookie or CORS header', async () => {
    const missing = await setup()
    const answers = [
      await get(missing.responder, `/images/${'b'.repeat(64)}.png`),
      await get(missing.responder, PATH, { method: 'POST' }),
      await get(missing.responder, `/images/${ID}.jpg`),
    ]
    const edged = await setup(
      {
        AYUMI_EDGE: 'required',
        AYUMI_EDGE_SECRET: testSecret(7),
        AYUMI_CLIENT_ADDRESS_HEADER: 'x-client-ip',
      },
      [testSecret(7)],
    )
    answers.push(await get(edged.responder, PATH))
    expect(answers.map((response) => response?.status)).toEqual([404, 405, 404, 403])
    expect(answers[1]?.headers.get('allow')).toBe('GET, HEAD')
    for (const response of answers) {
      expect(response?.headers.get('cache-control')).toBe('no-store')
      expect(response?.headers.get('set-cookie')).toBeNull()
      expect(response?.headers.get('access-control-allow-origin')).toBeNull()
    }
    const passed = await get(edged.responder, PATH, { headers: { 'x-ayumi-edge-auth': testSecret(7) } })
    expect(passed?.status).toBe(200)
  })

  it('answers 404 to a request with a query string without reading the store', async () => {
    const { responder, objects } = await setup()
    for (const query of ['?x=1', '?']) {
      const response = await get(responder, `${PATH}${query}`)
      expect([response?.status, response?.headers.get('cache-control')]).toEqual([404, 'no-store'])
    }
    expect(objects.reads).toEqual([])
  })

  it('reads an image once a minute and a missing one once in 30 seconds', async () => {
    const { responder, objects, clock } = await setup()
    await get(responder, PATH)
    await get(responder, PATH)
    expect(objects.reads).toHaveLength(1)
    clock.advance(IMAGE_CACHE_TTL_MS)
    await get(responder, PATH)
    expect(objects.reads).toHaveLength(2)
    const absent = `/images/${'c'.repeat(64)}.png`
    await get(responder, absent)
    await get(responder, absent)
    expect(objects.reads).toHaveLength(3)
    clock.advance(IMAGE_MISSING_TTL_MS)
    await get(responder, absent)
    expect(objects.reads).toHaveLength(4)
  })

  it('keeps at most 32 MiB of copies and drops the least recently used first', async () => {
    const { library, objects } = await setup()
    const size = 2 * 1_048_576
    const count = IMAGE_CACHE_MAX_BYTES / size
    const ids = Array.from({ length: count + 1 }, (_, index) => index.toString(16).padStart(64, '0'))
    for (const id of ids)
      await objects.store.put(`images/${id}.png`, new Uint8Array(size), imageObjectMetadata(id, 'png'))
    for (const id of ids.slice(0, count)) await library.read(id, 'png')
    await library.read(ids[0] ?? '', 'png')
    await library.read(ids[count] ?? '', 'png')
    const before = objects.reads.length
    await library.read(ids[0] ?? '', 'png')
    expect(objects.reads.length).toBe(before)
    await library.read(ids[1] ?? '', 'png')
    expect(objects.reads.length).toBe(before + 1)
  })

  it('limits the responses under way to 32 and frees a place when a response ends or is cancelled', async () => {
    const { responder, objects } = await setup()
    const release = objects.hold()
    const pending: Promise<Response | null>[] = []
    for (let index = 0; index < MAX_IMAGE_RESPONSES; index += 1) {
      pending.push(get(responder, `/images/${index.toString(16).padStart(64, '0')}.png`))
    }
    const refused = await get(responder, PATH)
    expect([
      refused?.status,
      refused?.headers.get('retry-after'),
      refused?.headers.get('cache-control'),
    ]).toEqual([503, '1', 'no-store'])
    release()
    await Promise.all(pending)
    expect(responder.active).toBe(0)
    const streaming = await get(responder, PATH)
    expect(responder.active).toBe(1)
    await streaming?.body?.cancel()
    expect(responder.active).toBe(0)
    const read = await get(responder, PATH)
    await read?.arrayBuffer()
    expect(responder.active).toBe(0)
  })

  it('answers 503 when the store cannot be read', async () => {
    const clock = createFakeClock()
    const failing: ObjectStore = {
      put: () => Promise.resolve(),
      get: () => Promise.reject(new Error('down')),
      delete: () => Promise.resolve(),
      close: () => Promise.resolve(),
    }
    const config = createTestConfig()
    const library = createImageLibrary({
      store: createMemoryStore({ clock }),
      objects: failing,
      clock,
      totalBytes: 1,
    })
    const responder = createImageResponder({ images: library, config, edgeSecrets: [] })
    const response = await get(responder, PATH)
    expect([response?.status, response?.headers.get('cache-control'), responder.active]).toEqual([
      503,
      'no-store',
      0,
    ])
  })
})
