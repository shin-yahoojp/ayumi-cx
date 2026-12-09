import { MAX_IMAGES } from '@ayumi-cx/core'
import type { Campaign, Image, ImageList } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryObjectStore } from '../../src/drivers/object-memory.js'
import { TransientObjectStoreError } from '../../src/kernel/ports/object-store.js'
import type { ObjectMetadata, ObjectStore } from '../../src/kernel/ports/object-store.js'
import { IMAGE_PENDING_TAKEOVER_MS, IMAGE_GUARD_SETTLE_MS } from '../../src/storage/images.js'
import { keys } from '../../src/storage/keys.js'
import { addOperator, campaignInput, readJson, variantInput } from '../support/campaigns.js'
import type { TestOperator } from '../support/campaigns.js'
import { imageUpload, testImageId, testPng } from '../support/images.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication, TestApplicationOverrides } from '../support/index.js'
import { act, actOk, auditEntries, createDraft, expectError, update } from './helpers.js'

interface FakeObjects {
  readonly store: ObjectStore
  readonly calls: string[]
  readonly metadata: Map<string, ObjectMetadata>
  has(key: string): Promise<boolean>
  hold(): () => void
  failPuts(times: number): void
}

function fakeObjects(): FakeObjects {
  const inner = createMemoryObjectStore()
  const calls: string[] = []
  const metadata = new Map<string, ObjectMetadata>()
  let gate: Promise<void> | null = null
  let failures = 0
  const store: ObjectStore = {
    async put(key, bytes, meta) {
      calls.push(`put ${key}`)
      if (failures > 0) {
        failures -= 1
        throw new TransientObjectStoreError('the fake store is down')
      }
      if (gate !== null) await gate
      metadata.set(key, meta)
      await inner.put(key, bytes, meta)
    },
    get(key) {
      calls.push(`get ${key}`)
      return inner.get(key)
    },
    delete(key) {
      calls.push(`delete ${key}`)
      return inner.delete(key)
    },
    close: () => inner.close(),
  }
  return {
    store,
    calls,
    metadata,
    has: async (key) => (await inner.get(key)) !== null,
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
    failPuts(times): void {
      failures = times
    },
  }
}

let test: TestApplication
let objects: FakeObjects

afterEach(async () => {
  await test.close()
})

async function start(overrides: TestApplicationOverrides = {}): Promise<TestApplication> {
  objects = fakeObjects()
  test = await createTestApplication({ objectStore: objects.store, ...overrides })
  return test
}

function imageUrl(bytes: Uint8Array): string {
  return `${test.config.publicUrl}/images/${testImageId(bytes)}.png`
}

function objectKey(bytes: Uint8Array): string {
  return `images/${testImageId(bytes)}.png`
}

async function upload(operator: TestOperator, bytes: Uint8Array, name?: string): Promise<Response> {
  return operator.http.post('/v1/admin/images', imageUpload(bytes, name))
}

async function uploaded(operator: TestOperator, bytes: Uint8Array): Promise<Image> {
  const response = await upload(operator, bytes)
  if (response.status !== 201)
    throw new Error(`upload answered ${String(response.status)}: ${await response.text()}`)
  return (await readJson<{ image: Image }>(response)).image
}

async function removeImage(operator: TestOperator, bytes: Uint8Array, force?: string): Promise<Response> {
  const query = force === undefined ? '' : `?force=${force}`
  return operator.http.delete(`/v1/admin/images/${testImageId(bytes)}${query}`)
}

async function listImages(operator: TestOperator, query = ''): Promise<ImageList> {
  const response = await operator.http.get(`/v1/admin/images${query}`)
  expect(response.status).toBe(200)
  return readJson<ImageList>(response)
}

function namingDefinition(
  bytes: Uint8Array,
  where: 'html' | 'css' = 'html',
): { variants: ReturnType<typeof variantInput>[] } {
  const url = imageUrl(bytes)
  const variant =
    where === 'html'
      ? variantInput({ html: `<p>Hello</p><img src="${url}" alt="" width="2" height="2">` })
      : variantInput({ css: `p { background-image: url("${url}"); }` })
  return { variants: [variant] }
}

function withHtml(campaign: Campaign, html: string, css = 'p { color: red; }'): Campaign['definition'] {
  return {
    ...campaign.definition,
    variants: campaign.definition.variants.map((variant) => ({
      ...variant,
      content: { ...variant.content, html, css },
    })),
  }
}

async function storedState(bytes: Uint8Array): Promise<string | null> {
  return (await test.deps.images.get(testImageId(bytes)))?.state ?? null
}

async function seedImages(count: number, bytesEach: number, state = 'stored', first = 0): Promise<void> {
  const operator = await addOperator(test, 'editor')
  for (let index = first; index < first + count; index += 1) {
    await test.store.put({
      ...keys.image(index.toString(16).padStart(64, '0')),
      data: {
        name: `Seed ${String(index)}`,
        type: 'png',
        state,
        stateAt: test.clock.now(),
        bytes: bytesEach,
        width: 2,
        height: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
        createdBy: operator.id,
      },
    })
  }
}

describe('image routes: access', () => {
  it('lets a viewer and an admin list, an editor do everything, and records the denials', async () => {
    await start()
    const viewer = await addOperator(test, 'viewer')
    const editor = await addOperator(test, 'editor')
    const admin = await addOperator(test, 'admin')
    const bytes = testPng()
    expect((await viewer.http.get('/v1/admin/images')).status).toBe(200)
    await expectError(await upload(viewer, bytes), 403, 'forbidden')
    expect((await admin.http.get('/v1/admin/images')).status).toBe(200)
    await expectError(await upload(admin, bytes), 403, 'forbidden')
    expect((await upload(editor, bytes)).status).toBe(201)
    await expectError(await removeImage(viewer, bytes), 403, 'forbidden')
    expect((await removeImage(editor, bytes)).status).toBe(204)
    const denied = (await auditEntries(test)).filter((entry) => entry.outcome === 'denied')
    expect(denied.length).toBeGreaterThan(0)
  })

  it('refuses an upload without the CSRF header or as text, and refuses API keys', async () => {
    await start()
    const owner = await addOperator(test, 'owner')
    const body = JSON.stringify(imageUpload(testPng()))
    const bare = await test.request('/v1/admin/images', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: test.config.publicUrl,
        Cookie: owner.session.cookie,
      },
      body,
    })
    await expectError(bare, 403, 'csrf_failed')
    const text = await owner.http.post('/v1/admin/images', body, {
      headers: { 'Content-Type': 'text/plain' },
    })
    expect(text.status).toBe(403)
    const key = test.addApiKey({ scopes: ['campaign:read'] })
    expect((await test.apiKey(key).get('/v1/admin/images')).status).toBe(401)
    expect(objects.calls).toEqual([])
  })
})

describe('image routes: upload', () => {
  it('stores a new image with its metadata, answers 201 and records the upload', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const bytes = testPng({ width: 3, height: 2 })
    const response = await upload(editor, bytes, '  Spring banner  ')
    expect(response.status).toBe(201)
    const body = await readJson<{ image: Image; created: boolean }>(response)
    const id = testImageId(bytes)
    expect(body).toEqual({
      created: true,
      image: {
        id,
        name: 'Spring banner',
        type: 'png',
        state: 'stored',
        bytes: bytes.length,
        width: 3,
        height: 2,
        url: `${test.config.publicUrl}/images/${id}.png`,
        createdAt: expect.any(String) as string,
        createdBy: editor.id,
      },
    })
    expect(await objects.has(objectKey(bytes))).toBe(true)
    expect(objects.metadata.get(objectKey(bytes))).toEqual({
      contentType: 'image/png',
      cacheControl: 'public, max-age=31536000, s-maxage=86400, immutable',
      contentDisposition: `attachment; filename="${id}.png"`,
    })
    const entry = (await auditEntries(test)).find((item) => item.action === 'image.upload')
    expect(entry).toMatchObject({
      outcome: 'success',
      target: { type: 'image', id, label: 'Spring banner' },
      details: { type: 'png', bytes: bytes.length, width: 3, height: 2 },
    })
  })

  it('answers 200 for the same file again and writes nothing', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const bytes = testPng()
    await uploaded(editor, bytes)
    const audits = (await auditEntries(test)).length
    const puts = objects.calls.filter((call) => call.startsWith('put')).length
    const again = await upload(editor, bytes, 'Another name')
    expect(again.status).toBe(200)
    const body = await readJson<{ image: Image; created: boolean }>(again)
    expect([body.created, body.image.name]).toEqual([false, 'Spring banner'])
    expect((await auditEntries(test)).length).toBe(audits)
    expect(objects.calls.filter((call) => call.startsWith('put')).length).toBe(puts)
    expect((await listImages(editor)).usage.count).toBe(1)
  })

  it.each([
    [
      'an SVG file',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      415,
      'unsupported_media_type',
    ],
    ['an HTML file', Buffer.from('<!doctype html><script>alert(1)</script>'), 415, 'unsupported_media_type'],
    [
      'a PNG signature followed by garbage',
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
      400,
      'validation_failed',
    ],
  ])('refuses %s without writing anything', async (_label, bytes, status, code) => {
    await start()
    const editor = await addOperator(test, 'editor')
    await expectError(await upload(editor, Uint8Array.from(bytes)), status, code)
    expect(objects.calls).toEqual([])
    expect((await listImages(editor)).usage.count).toBe(0)
  })

  it('names the reason of a refused image in the detail', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const cases: [Uint8Array, string][] = [
      [testPng({ width: 4097, height: 1 }), 'dimensions'],
      [testPng({ width: 4096, height: 2049 }), 'dimensions'],
      [testPng({ text: 'GPSLatitude 35.0' }), 'location'],
      [testPng({ width: 0, height: 2 }), 'malformed'],
    ]
    for (const [bytes, message] of cases) {
      const body = await expectError(await upload(editor, bytes), 400, 'validation_failed')
      expect(body.error.details).toEqual([{ path: 'data', message }])
    }
    expect(objects.calls).toEqual([])
  })

  it('accepts the largest pixel count and refuses data that is not base64 or too long', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    expect((await upload(editor, testPng({ width: 4096, height: 2048 }))).status).toBe(201)
    const notBase64 = await editor.http.post('/v1/admin/images', { name: 'x', data: 'iVBOR*==' })
    expect((await expectError(notBase64, 400, 'validation_failed')).error.details).toEqual([
      { path: 'data', message: 'is not base64' },
    ])
    const tooLong = await editor.http.post('/v1/admin/images', { name: 'x', data: 'A'.repeat(2_796_208) })
    await expectError(tooLong, 413, 'payload_too_large')
    const tooLarge = new Uint8Array(2_097_153)
    tooLarge.set(testPng())
    await expectError(await upload(editor, tooLarge), 413, 'payload_too_large')
    await expectError(
      await editor.http.post('/v1/admin/images', { name: '', data: 'AAAA' }),
      400,
      'validation_failed',
    )
    await expectError(
      await editor.http.post('/v1/admin/images', { name: 'x', data: 'AAAA', extra: 1 }),
      400,
      'validation_failed',
    )
  })

  it('limits uploads and deletions per operator', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    for (let seed = 0; seed < 30; seed += 1)
      expect((await upload(editor, testPng({ seed }))).status).toBe(201)
    const limited = await upload(editor, testPng({ seed: 31 }))
    await expectError(limited, 429, 'rate_limited')
    expect(limited.headers.get('Retry-After')).not.toBeNull()
    test.clock.advance(1000)
    expect((await upload(editor, testPng({ seed: 31 }))).status).toBe(201)
  })
})

describe('image routes: limits', () => {
  it('allows the 500th image and refuses the 501st, counting records in every state', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    await seedImages(MAX_IMAGES - 2, 100)
    await seedImages(1, 100, 'deleting', MAX_IMAGES)
    expect((await upload(editor, testPng())).status).toBe(201)
    await expectError(await upload(editor, testPng({ seed: 1 })), 409, 'limit_exceeded')
    expect(await objects.has(objectKey(testPng({ seed: 1 })))).toBe(false)
  })

  it('allows the total exactly and refuses one byte more', async () => {
    await start({ environment: { AYUMI_IMAGE_TOTAL_MB: '1' } })
    const editor = await addOperator(test, 'editor')
    const bytes = testPng()
    await seedImages(1, 1_048_576 - bytes.length)
    expect((await upload(editor, bytes)).status).toBe(201)
    await expectError(await upload(editor, testPng({ seed: 2 })), 409, 'limit_exceeded')
  })

  it('refuses every upload with a total of 0 or without an object store', async () => {
    await start({ environment: { AYUMI_IMAGE_TOTAL_MB: '0' } })
    let editor = await addOperator(test, 'editor')
    await expectError(await upload(editor, testPng()), 409, 'limit_exceeded')
    expect((await listImages(editor)).limits.maxTotalBytes).toBe(0)
    await test.close()
    test = await createTestApplication({ objectStore: null })
    editor = await addOperator(test, 'editor')
    await expectError(await upload(editor, testPng()), 409, 'limit_exceeded')
    await expectError(await removeImage(editor, testPng()), 409, 'invalid_state')
    expect((await listImages(editor)).limits.maxTotalBytes).toBe(0)
  })

  it('waits for a fresh reservation of another image and recounts once it is older than 30 seconds', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const guard = keys.imageGuard()
    await test.store.put({
      ...guard,
      data: { count: 1, bytes: 10, imageId: 'b'.repeat(64), at: test.clock.now() },
    })
    await expectError(await upload(editor, testPng()), 503, 'unavailable')
    test.clock.advance(IMAGE_GUARD_SETTLE_MS)
    expect((await upload(editor, testPng())).status).toBe(201)
  })
})

describe('image routes: failures and overlapping changes', () => {
  it('writes nothing when the audit log cannot be written', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    test.store.failNext('put', { times: 10, when: (call) => call.pk?.startsWith('AUDIT#') === true })
    await expectError(await upload(editor, testPng()), 503, 'unavailable')
    expect(objects.calls).toEqual([])
    expect(await storedState(testPng())).toBeNull()
  })

  it('keeps a pending record after a failed write and lets a retry take it over after 10 minutes', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const bytes = testPng()
    objects.failPuts(1)
    await expectError(await upload(editor, bytes), 503, 'unavailable')
    const outcomes = (await auditEntries(test)).filter((entry) => entry.action === 'image.upload')
    expect(outcomes.map((entry) => entry.outcome)).toEqual(['success', 'failure'])
    expect(await storedState(bytes)).toBe('pending')
    await expectError(await upload(editor, bytes), 503, 'unavailable')
    await expectError(await removeImage(editor, bytes), 503, 'unavailable')
    test.clock.advance(IMAGE_PENDING_TAKEOVER_MS)
    expect((await upload(editor, bytes)).status).toBe(201)
    expect(await storedState(bytes)).toBe('stored')
    expect(await objects.has(objectKey(bytes))).toBe(true)
  })

  it('refuses a deletion while the upload of the same image is under way', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const bytes = testPng()
    const release = objects.hold()
    const running = upload(editor, bytes)
    await expect.poll(() => storedState(bytes)).toBe('pending')
    await expectError(await removeImage(editor, bytes), 503, 'unavailable')
    release()
    expect((await running).status).toBe(201)
    expect(await storedState(bytes)).toBe('stored')
    expect(await objects.has(objectKey(bytes))).toBe(true)
  })

  it('leaves no object behind when a stored image is uploaded again while it is deleted', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const bytes = testPng()
    await uploaded(editor, bytes)
    const [again, removed] = await Promise.all([upload(editor, bytes), removeImage(editor, bytes)])
    expect([200, 204]).toContain(again.status)
    expect(removed.status).toBe(204)
    expect(await storedState(bytes)).toBeNull()
    expect(await objects.has(objectKey(bytes))).toBe(false)
  })

  it('removes the object when the record is gone before it could be marked stored, and keeps it otherwise', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const bytes = testPng()
    const key = keys.image(testImageId(bytes))
    const release = objects.hold()
    const running = upload(editor, bytes)
    await expect.poll(() => storedState(bytes)).toBe('pending')
    await test.store.delete(key.pk, key.sk)
    release()
    await expectError(await running, 503, 'unavailable')
    expect(await objects.has(objectKey(bytes))).toBe(false)

    const releaseAgain = objects.hold()
    const second = upload(editor, bytes)
    await expect.poll(() => storedState(bytes)).toBe('pending')
    const pending = await test.store.get<Record<string, unknown>>(key.pk, key.sk)
    if (pending === null) throw new Error('the pending record is missing')
    await test.store.put(
      { ...key, data: { ...pending.data, stateAt: pending.data.stateAt } },
      { ifVersion: pending.version },
    )
    releaseAgain()
    await expectError(await second, 503, 'unavailable')
    expect(await objects.has(objectKey(bytes))).toBe(true)
  })

  it('refuses an upload of an image that is being deleted and completes the deletion when asked again', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const bytes = testPng()
    await uploaded(editor, bytes)
    const key = keys.image(testImageId(bytes))
    const record = await test.store.get<Record<string, unknown>>(key.pk, key.sk)
    if (record === null) throw new Error('the record is missing')
    await test.store.put(
      { ...key, data: { ...record.data, state: 'deleting' } },
      { ifVersion: record.version },
    )
    await expectError(await upload(editor, bytes), 409, 'invalid_state')
    expect((await removeImage(editor, bytes)).status).toBe(204)
    expect(await storedState(bytes)).toBeNull()
    expect(await objects.has(objectKey(bytes))).toBe(false)
  })
})

describe('image routes: list', () => {
  it('lists newest first in pages with the usage, the limits and the state', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const first = await uploaded(editor, testPng({ seed: 1 }))
    test.clock.advance(1000)
    const second = await uploaded(editor, testPng({ seed: 2 }))
    const page = await listImages(editor, '?limit=1')
    expect(page.items.map((image) => image.id)).toEqual([second.id])
    expect(page.nextCursor).not.toBeNull()
    expect(page.usage).toEqual({ count: 2, bytes: first.bytes + second.bytes })
    expect(page.limits).toEqual({
      maxFileBytes: 2_097_152,
      maxSide: 4096,
      maxPixels: 8_388_608,
      maxCount: 500,
      maxTotalBytes: 100 * 1_048_576,
      types: ['png', 'jpeg', 'gif', 'webp'],
    })
    const next = await listImages(editor, `?limit=1&cursor=${page.nextCursor ?? ''}`)
    expect([next.items.map((image) => image.id), next.nextCursor]).toEqual([[first.id], null])
    await expectError(await editor.http.get('/v1/admin/images?cursor=zz'), 400, 'validation_failed')
  })
})

describe('image routes: deletion', () => {
  it('deletes an unused image, records it and refuses a malformed id', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const bytes = testPng()
    await uploaded(editor, bytes)
    expect((await removeImage(editor, bytes)).status).toBe(204)
    expect(await objects.has(objectKey(bytes))).toBe(false)
    const entry = (await auditEntries(test)).find((item) => item.action === 'image.delete')
    expect(entry?.details).toEqual({ bytes: bytes.length, forced: false })
    await expectError(await removeImage(editor, bytes), 404, 'not_found')
    await expectError(await editor.http.delete('/v1/admin/images/ABC'), 400, 'validation_failed')
    await expectError(await removeImage(editor, bytes, 'yes'), 400, 'validation_failed')
  })

  it('refuses to delete an image named by a draft, a live snapshot or a paused campaign, but not by an archived one', async () => {
    await start({ environment: { AYUMI_PUBLISH_APPROVAL: 'off' } })
    const publisher = await addOperator(test, 'publisher')
    const bytes = testPng()
    await uploaded(publisher, bytes)
    const draft = await createDraft(publisher, namingDefinition(bytes, 'css'))
    const blocked = await expectError(await removeImage(publisher, bytes), 409, 'image_in_use')
    expect(blocked.error.details).toEqual([{ path: 'campaigns', message: draft.id }])

    const published = await actOk(publisher, draft, 'publish')
    const paused = await actOk(publisher, published, 'pause')
    await expectError(await removeImage(publisher, bytes), 409, 'image_in_use')
    const cleared = await update(publisher, paused, { definition: withHtml(paused, '<p>Hello</p>') })
    expect(cleared.status).toBe(200)
    const onlySnapshot = (await readJson<{ campaign: Campaign }>(cleared)).campaign
    await expectError(await removeImage(publisher, bytes), 409, 'image_in_use')
    await actOk(publisher, onlySnapshot, 'archive')
    expect((await removeImage(publisher, bytes)).status).toBe(204)
  })

  it('reads the content of a campaign record stored without the list of images', async () => {
    await start()
    const editor = await addOperator(test, 'editor')
    const bytes = testPng()
    await uploaded(editor, bytes)
    const draft = await createDraft(editor, namingDefinition(bytes))
    const key = keys.campaign(draft.id)
    const doc = await test.store.get<{
      campaign: { definition: { variants: { content: Record<string, unknown> }[] } }
    }>(key.pk, key.sk)
    if (doc === null) throw new Error('the campaign record is missing')
    const variants = doc.data.campaign.definition.variants
    expect(variants[0]?.content.images).toEqual([testImageId(bytes)])
    for (const variant of variants) delete variant.content.images
    await test.store.put({ ...key, data: doc.data }, { ifVersion: doc.version })
    await expectError(await removeImage(editor, bytes), 409, 'image_in_use')
  })
})

describe('image routes: forced deletion', () => {
  it('needs campaign:archive and recent authentication, keeps the campaign live and blocks it afterwards', async () => {
    await start({ environment: { AYUMI_PUBLISH_APPROVAL: 'off' } })
    const editor = await addOperator(test, 'editor')
    const stale = await addOperator(test, 'publisher', { authenticatedAt: null })
    const publisher = await addOperator(test, 'publisher')
    const bytes = testPng()
    await uploaded(publisher, bytes)
    const draft = await createDraft(publisher, namingDefinition(bytes))
    const published = await actOk(publisher, draft, 'publish')

    await expectError(await removeImage(editor, bytes, 'true'), 403, 'forbidden')
    await expectError(await removeImage(stale, bytes, 'true'), 403, 'reauth_required')
    expect((await removeImage(publisher, bytes, 'true')).status).toBe(204)
    const entry = (await auditEntries(test)).find(
      (item) => item.action === 'image.delete' && item.outcome === 'success',
    )
    expect(entry?.details).toEqual({ bytes: bytes.length, forced: true, campaigns: draft.id })

    const live = (await test.deps.liveSet.get()).campaigns.map((campaign) => campaign.campaignId)
    expect(live).toEqual([draft.id])
    const paused = await actOk(publisher, published, 'pause')
    const republish = await expectError(await act(publisher, paused, 'publish'), 400, 'validation_failed')
    expect(republish.error.details).toEqual([{ path: 'images', message: testImageId(bytes) }])
    await expectError(await upload(publisher, bytes), 409, 'image_in_use')

    const cleared = await update(publisher, paused, { definition: withHtml(paused, '<p>Hello</p>') })
    expect(cleared.status).toBe(200)
    const republished = await actOk(
      publisher,
      (await readJson<{ campaign: Campaign }>(cleared)).campaign,
      'publish',
    )
    expect(republished.status).toBe('published')
    expect((await upload(publisher, bytes)).status).toBe(201)
  })
})

describe('content that names uploaded images (5.7)', () => {
  it('refuses to create, update, duplicate or import content that names an image that is not stored', async () => {
    await start()
    const editor = await addOperator(test, 'owner')
    const bytes = testPng()
    const id = testImageId(bytes)
    for (const where of ['html', 'css'] as const) {
      const created = await editor.http.post(
        '/v1/admin/campaigns',
        campaignInput({ definition: namingDefinition(bytes, where) }),
      )
      expect((await expectError(created, 400, 'validation_failed')).error.details).toEqual([
        { path: 'images', message: id },
      ])
    }
    const escapedId = `%${id.charCodeAt(0).toString(16)}${id.slice(1)}`
    const escaped = variantInput({
      html: `<img src="${test.config.publicUrl}/images/${escapedId}.png" alt="">`,
    })
    const sneaky = await editor.http.post(
      '/v1/admin/campaigns',
      campaignInput({ definition: { variants: [escaped] } }),
    )
    await expectError(sneaky, 400, 'validation_failed')
    const draft = await createDraft(editor)
    await expectError(
      await update(editor, draft, { definition: withHtml(draft, `<img src="${imageUrl(bytes)}" alt="">`) }),
      400,
      'validation_failed',
    )

    await uploaded(editor, bytes)
    const named = await createDraft(editor, namingDefinition(bytes))
    const key = keys.image(id)
    await test.store.delete(key.pk, key.sk)
    await expectError(
      await editor.http.post(`/v1/admin/campaigns/${named.id}/duplicate`, {}),
      400,
      'validation_failed',
    )

    const bundle = {
      format: 'ayumi-import',
      version: 1,
      generatedAt: '2026-11-01T00:00:00.000Z',
      segments: [],
      campaigns: [
        {
          name: 'Imported',
          definition: {
            ...named.definition,
            variants: named.definition.variants.map(({ id: _id, ...rest }) => rest),
          },
        },
      ],
    }
    const imported = await editor.http.post('/v1/admin/import', bundle)
    expect(imported.status).toBe(200)
    const result = await readJson<{ campaigns: { problems: { path: string; message: string }[] }[] }>(
      imported,
    )
    expect(result.campaigns[0]?.problems).toEqual([{ path: 'images', message: id }])
  })

  it('refuses to submit, approve or publish content whose image is gone, and to upload the image afterwards', async () => {
    await start({ environment: { AYUMI_PUBLISH_APPROVAL: 'required' } })
    const editor = await addOperator(test, 'editor')
    const reviewer = await addOperator(test, 'publisher')
    await addOperator(test, 'publisher')
    const bytes = testPng()
    await uploaded(editor, bytes)
    const draft = await createDraft(editor, namingDefinition(bytes))
    const submitted = await actOk(editor, draft, 'submit')
    const key = keys.image(testImageId(bytes))
    await test.store.delete(key.pk, key.sk)

    const approve = await expectError(await act(reviewer, submitted, 'approve'), 400, 'validation_failed')
    expect(approve.error.details).toEqual([{ path: 'images', message: testImageId(bytes) }])
    const other = await createDraft(editor, {}, 'Other')
    await test.store.put({
      ...keys.image(testImageId(bytes)),
      data: {
        name: 'x',
        type: 'png',
        state: 'pending',
        stateAt: test.clock.now(),
        bytes: bytes.length,
        width: 2,
        height: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
        createdBy: editor.id,
      },
    })
    await expectError(
      await update(editor, other, { definition: withHtml(other, `<img src="${imageUrl(bytes)}" alt="">`) }),
      400,
      'validation_failed',
    )
    await test.store.delete(key.pk, key.sk)
    await expectError(await upload(editor, bytes), 409, 'image_in_use')
  })
})
