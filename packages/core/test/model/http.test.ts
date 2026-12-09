import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  integritySchema,
  installationSnippetOptionsSchema,
  installationSnippetSchema,
  webClientManifestSchema,
} from '../../src/model/clients.js'
import {
  ERROR_CODES,
  cursorSchema,
  dateRangeQuerySchema,
  dateSpanDays,
  errorCodeSchema,
  errorResponseSchema,
  errorStatus,
  itemsSchema,
  pageQuerySchema,
  pageSchema,
  queryBooleanSchema,
  queryIntSchema,
  querySchema,
} from '../../src/model/http.js'
import type { Page } from '../../src/model/http.js'
import { accepts, fromJson, rejects, rejectsUnknownKey, without } from './helpers.js'

const DOCUMENTED: Record<number, string[]> = {
  400: ['invalid_json', 'validation_failed'],
  401: ['unauthenticated', 'invalid_client_key', 'invalid_api_key'],
  403: [
    'forbidden',
    'origin_not_allowed',
    'platform_mismatch',
    'csrf_failed',
    'mfa_required',
    'mfa_enrollment_required',
    'reauth_required',
    'edge_required',
    'address_not_allowed',
  ],
  404: ['not_found'],
  409: [
    'version_conflict',
    'invalid_state',
    'approval_required',
    'self_approval',
    'review_outdated',
    'segment_in_use',
    'image_in_use',
    'already_exists',
    'last_owner',
    'limit_exceeded',
  ],
  413: ['payload_too_large'],
  415: ['unsupported_media_type'],
  429: ['rate_limited'],
  500: ['internal_error'],
  503: ['unavailable'],
}

describe('error codes', () => {
  it('are exactly the documented codes with their HTTP status', () => {
    const documented = Object.entries(DOCUMENTED).flatMap(([status, codes]) =>
      codes.map((code) => [code, Number(status)] as const),
    )
    expect([...ERROR_CODES].sort()).toEqual(documented.map(([code]) => code).sort())
    for (const [code, status] of documented) {
      expect(errorStatus(accepts(errorCodeSchema, code))).toBe(status)
    }
    rejects(errorCodeSchema, 'teapot')
  })

  it('accepts the error envelope', () => {
    const body = {
      error: {
        code: 'validation_failed',
        message: 'The request is not valid.',
        details: [{ path: 'definition.variants', message: 'at most 5 variants' }],
        requestId: 'req-123',
      },
    }
    rejectsUnknownKey(errorResponseSchema, body)
    accepts(errorResponseSchema, { error: without(body.error, 'details') })
    accepts(errorResponseSchema, { error: { ...body.error, code: 'code_of_a_later_version' } })
    rejects(errorResponseSchema, { error: { ...body.error, extra: 1 } })
    rejects(errorResponseSchema, { error: { ...body.error, code: 'Not A Code' } })
    rejects(errorResponseSchema, { error: { ...body.error, message: '' } })
    rejects(errorResponseSchema, { error: without(body.error, 'requestId') })
    rejects(errorResponseSchema, { error: { ...body.error, details: [{ path: 'a' }] } })
    rejects(errorResponseSchema, {
      error: { ...body.error, details: [{ path: 'a', message: 'b', value: 'secret' }] },
    })
  })
})

describe('pages', () => {
  const page = pageSchema(z.strictObject({ id: z.string() }))

  it('wraps items and the cursor', () => {
    const parsed: Page<{ id: string }> = accepts(page, { items: [{ id: 'a' }], nextCursor: 'opaque' })
    expect(parsed.items).toHaveLength(1)
    accepts(page, { items: [], nextCursor: null })
    rejectsUnknownKey(page, { items: [], nextCursor: null })
    rejects(page, { items: [] })
    rejects(page, { items: [{ id: 1 }], nextCursor: null })
    rejects(page, { items: Array.from({ length: 101 }, () => ({ id: 'a' })), nextCursor: null })
    accepts(page, { items: Array.from({ length: 100 }, () => ({ id: 'a' })), nextCursor: null })
  })

  it('bounds a plain list', () => {
    const list = itemsSchema(z.number(), 2)
    rejectsUnknownKey(list, { items: [1, 2] })
    rejects(list, { items: [1, 2, 3] })
  })

  it('bounds the cursor', () => {
    accepts(cursorSchema, 'c'.repeat(1024))
    rejects(cursorSchema, 'c'.repeat(1025))
    rejects(cursorSchema, '')
  })

  it('reads limit and cursor from a query string', () => {
    expect(accepts(pageQuerySchema, {})).toEqual({ limit: 50 })
    expect(accepts(pageQuerySchema, { limit: '1', cursor: 'abc' })).toEqual({ limit: 1, cursor: 'abc' })
    expect(accepts(pageQuerySchema, { limit: '100' })).toEqual({ limit: 100 })
    expect(accepts(pageQuerySchema, { limit: 25 })).toEqual({ limit: 25 })
    expect(accepts(pageQuerySchema, { limit: '', cursor: '' })).toEqual({ limit: 50 })
    for (const limit of ['0', '101', '-1', '1.5', '1e1', ' 5', '05', 'ten', 0, 101, 1.5]) {
      rejects(pageQuerySchema, { limit })
    }
    rejects(pageQuerySchema, { limit: '10', offset: '5' })
    rejects(pageQuerySchema, fromJson('{"__proto__":"x"}'))
    rejects(pageQuerySchema, null)
  })
})

describe('query helpers', () => {
  it('reads integers strictly', () => {
    const schema = queryIntSchema(1, 999_999)
    expect(accepts(schema, '42')).toBe(42)
    expect(accepts(schema, 42)).toBe(42)
    for (const value of ['', '042', '+42', '4 2', '0x2a', '42abc', '1000000', true, null])
      rejects(schema, value)
  })

  it('reads booleans strictly', () => {
    expect(accepts(queryBooleanSchema, 'true')).toBe(true)
    expect(accepts(queryBooleanSchema, 'false')).toBe(false)
    expect(accepts(queryBooleanSchema, true)).toBe(true)
    for (const value of ['1', '0', 'yes', 'TRUE', '', 1]) rejects(queryBooleanSchema, value)
  })

  it('treats empty values as absent and rejects unknown parameters', () => {
    const schema = querySchema({ q: z.string().min(1).optional() })
    expect(accepts(schema, { q: '' })).toEqual({})
    expect(accepts(schema, { q: 'a' })).toEqual({ q: 'a' })
    rejects(schema, { q: 'a', other: 'b' })
    rejects(schema, 'q=a')
  })

  it('validates date ranges', () => {
    expect(accepts(dateRangeQuerySchema, {})).toEqual({})
    accepts(dateRangeQuerySchema, { from: '2026-12-01' })
    accepts(dateRangeQuerySchema, { from: '2026-12-01', to: '2026-12-01' })
    accepts(dateRangeQuerySchema, { from: '2026-09-01', to: '2026-12-02' })
    rejects(dateRangeQuerySchema, { from: '2026-09-01', to: '2026-12-03' })
    rejects(dateRangeQuerySchema, { from: '2026-12-02', to: '2026-12-01' })
    rejects(dateRangeQuerySchema, { from: '20261201' })
    rejects(dateRangeQuerySchema, { from: '2026-02-30' })
    rejects(dateRangeQuerySchema, { from: '2026-12-01', until: '2026-12-02' })
    expect(dateSpanDays('2026-09-01', '2026-12-02')).toBe(92)
    expect(dateSpanDays('2026-12-01', '2026-12-01')).toBe(0)
  })
})

describe('web client manifest and installation snippets', () => {
  const integrity = `sha384-${'A'.repeat(64)}`
  const release = { file: 'ayumi-1.2.0.js', integrity, bytes: 15_000, gzipBytes: 5_100 }
  const manifest = {
    current: '1.2.0',
    files: { '1.2.0': release, '1.1.0': { ...release, file: 'ayumi-1.1.0.js' } },
  }

  it('accepts a manifest and parses the releases without a prototype', () => {
    const parsed = accepts(webClientManifestSchema, manifest)
    expect(Object.getPrototypeOf(parsed.files)).toBeNull()
    expect(Object.keys(parsed.files)).toEqual(['1.2.0', '1.1.0'])
    rejectsUnknownKey(webClientManifestSchema, manifest)
  })

  it('requires the current version among the releases and file names that follow from the version', () => {
    rejects(webClientManifestSchema, { ...manifest, current: '2.0.0' })
    rejects(webClientManifestSchema, { current: '1.2.0', files: {} })
    rejects(webClientManifestSchema, {
      current: '1.2.0',
      files: { '1.2.0': { ...release, file: 'ayumi-9.9.9.js' } },
    })
    rejects(webClientManifestSchema, { current: 'toString', files: manifest.files })
    rejects(webClientManifestSchema, { current: 'latest', files: { latest: release } })
  })

  it('validates every release', () => {
    const withRelease = (value: unknown): unknown => ({ current: '1.2.0', files: { '1.2.0': value } })
    rejects(webClientManifestSchema, withRelease({ ...release, integrity: 'sha256-abc' }))
    rejects(webClientManifestSchema, withRelease({ ...release, integrity: `sha384-${'A'.repeat(63)}` }))
    rejects(webClientManifestSchema, withRelease({ ...release, bytes: 0 }))
    rejects(webClientManifestSchema, withRelease({ ...release, gzipBytes: 1.5 }))
    rejects(webClientManifestSchema, withRelease({ ...release, extra: 1 }))
    rejects(webClientManifestSchema, withRelease(without(release, 'gzipBytes')))
    for (const key of ['__proto__', 'prototype', 'constructor']) {
      rejects(webClientManifestSchema, {
        current: '1.2.0',
        files: fromJson(`{"1.2.0":${JSON.stringify(release)},"${key}":${JSON.stringify(release)}}`),
      })
    }
    accepts(integritySchema, `sha384-${'+/'.repeat(32)}`)
  })

  it('accepts the options and the result of an installation snippet', () => {
    const options = {
      endpoint: 'https://ayumi.example.com',
      clientKeys: { web: `ck_web_${'0'.repeat(32)}`, ios: `ck_ios_${'0'.repeat(32)}` },
      webClient: { url: 'https://ayumi.example.com/ayumi-1.2.0.js', integrity },
    }
    rejectsUnknownKey(installationSnippetOptionsSchema, options)
    accepts(installationSnippetOptionsSchema, without(options, 'webClient'))
    accepts(installationSnippetOptionsSchema, { ...options, clientKeys: {} })
    rejects(installationSnippetOptionsSchema, { ...options, endpoint: 'ayumi.example.com' })
    rejects(installationSnippetOptionsSchema, { ...options, clientKeys: { web: 'secret' } })
    rejects(installationSnippetOptionsSchema, {
      ...options,
      clientKeys: { flutter: `ck_ios_${'0'.repeat(32)}` },
    })
    rejects(installationSnippetOptionsSchema, without(options, 'clientKeys'))
    rejects(installationSnippetOptionsSchema, { ...options, webClient: { url: options.webClient.url } })
    const snippet = { fileName: 'snippet.html', language: 'html', code: '<script></script>' }
    rejectsUnknownKey(installationSnippetSchema, snippet)
    rejects(installationSnippetSchema, { ...snippet, code: '' })
  })
})
