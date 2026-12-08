import { z } from 'zod'
import { afterEach, describe, expect, it } from 'vitest'
import { exceedsJsonDepth, parseJsonBytes } from '../../src/kernel/http/body.js'
import {
  ApiError,
  apiError,
  rateLimited,
  validationFailed,
  zodDetails,
} from '../../src/kernel/http/errors.js'
import {
  hasContentEncoding,
  isJsonMedia,
  isPublicBodyMedia,
  parseMediaType,
} from '../../src/kernel/http/media.js'
import { ClientAddress, normalizeAddress } from '../../src/kernel/http/address.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { createProbeModule } from './probe.js'

let open: TestApplication[] = []

async function start(): Promise<TestApplication> {
  const test = await createTestApplication({ modules: [createProbeModule()] })
  open.push(test)
  return test
}

afterEach(async () => {
  await Promise.all(open.map((test) => test.close()))
  open = []
})

describe('ApiError', () => {
  it('carries the status of its code and a fixed message', () => {
    const error = apiError('segment_in_use', [{ path: 'campaigns.0', message: 'uses the segment' }])
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({
      code: 'segment_in_use',
      status: 409,
      message: 'The segment is used by a campaign.',
      details: [{ path: 'campaigns.0', message: 'uses the segment' }],
      retryAfterSeconds: null,
    })
  })

  it('always gives rate_limited a whole number of seconds of at least 1', () => {
    expect(new ApiError('rate_limited').retryAfterSeconds).toBe(1)
    expect(rateLimited(0).retryAfterSeconds).toBe(1)
    expect(rateLimited(-5).retryAfterSeconds).toBe(1)
    expect(rateLimited(2.1).retryAfterSeconds).toBe(3)
    expect(rateLimited(Number.NaN).retryAfterSeconds).toBe(1)
    expect(rateLimited(10 ** 9).retryAfterSeconds).toBe(86_400)
    expect(new ApiError('forbidden', { retryAfterSeconds: 9 }).retryAfterSeconds).toBeNull()
  })

  it('caps the number and the length of details', () => {
    const many = Array.from({ length: 80 }, (_, n) => ({ path: `p${n}`, message: 'm'.repeat(500) }))
    const error = apiError('validation_failed', many)
    expect(error.details).toHaveLength(50)
    expect(error.details[0]?.message).toHaveLength(200)
    expect(validationFailed('p'.repeat(600), 'm').details[0]?.path).toHaveLength(256)
    expect(Object.isFrozen(error.details)).toBe(true)
  })
})

describe('zodDetails', () => {
  it('describes each kind of issue with a fixed text', () => {
    const schema = z.strictObject({
      text: z.string().min(2).max(4),
      count: z.int().min(1),
      choice: z.enum(['a', 'b']),
      format: z.string().regex(/^[a-z]+$/),
      either: z.union([z.string(), z.number()]),
      list: z.array(z.strictObject({ n: z.number() })),
      step: z.number().multipleOf(5),
      refined: z.string().refine((value) => value === 'ok', { error: 'must say ok' }),
    })
    const result = schema.safeParse({
      text: 'too long text',
      count: 0,
      choice: 'SECRET-CHOICE',
      format: 'SECRET FORMAT',
      either: { secret: true },
      list: [{ n: 1 }, { n: 'SECRET-N', surprise: 1 }],
      step: 7,
      refined: 'SECRET-REFINED',
      unknownSecretField: 1,
    })
    expect(result.success).toBe(false)
    const details = result.success ? [] : zodDetails(result.error)
    expect(details).toEqual([
      { path: 'text', message: 'is too large or too long' },
      { path: 'count', message: 'is too small or too short' },
      { path: 'choice', message: 'is not one of the allowed values' },
      { path: 'format', message: 'does not have the required format' },
      { path: 'either', message: 'does not match any allowed form' },
      { path: 'list.1.n', message: 'is missing or has the wrong type' },
      { path: 'list.1', message: 'has fields that are not known' },
      { path: 'step', message: 'is not a multiple of the required step' },
      { path: 'refined', message: 'must say ok' },
      { path: '', message: 'has fields that are not known' },
    ])
    expect(JSON.stringify(details)).not.toMatch(/SECRET|surprise|unknownSecretField/)
  })

  it('masks path segments that are not plain identifiers and adds a prefix', () => {
    const schema = z.record(z.string(), z.number())
    const result = schema.safeParse({ 'user@example.com': 'x', ok_key: 'x', '<script>': 'x' })
    const details = result.success ? [] : zodDetails(result.error, 'properties')
    expect(details.map((detail) => detail.path)).toEqual([
      'properties.*',
      'properties.ok_key',
      'properties.*',
    ])
  })

  it('returns at most 50 details', () => {
    const result = z.array(z.number()).safeParse(Array.from({ length: 500 }, () => 'x'))
    expect(result.success ? [] : zodDetails(result.error)).toHaveLength(50)
  })
})

describe('JSON bodies', () => {
  const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text)

  it('parses objects, arrays and scalars', () => {
    expect(parseJsonBytes(encode('{"a":[1,{"b":null}]}'))).toEqual({ a: [1, { b: null }] })
    expect(parseJsonBytes(encode(' 7 '))).toBe(7)
  })

  it('keeps __proto__ as an own property and never touches a prototype', () => {
    const parsed = parseJsonBytes(
      encode('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}'),
    ) as object
    expect(Object.hasOwn(parsed, '__proto__')).toBe(true)
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it('counts nesting outside strings only', () => {
    expect(exceedsJsonDepth('[[[]]]', 3)).toBe(false)
    expect(exceedsJsonDepth('[[[[]]]]', 3)).toBe(true)
    expect(exceedsJsonDepth('{"a":"[[[[[[{{{{"}', 1)).toBe(false)
    expect(exceedsJsonDepth('{"a":"\\"[[[[","b":"\\\\"}', 1)).toBe(false)
    expect(exceedsJsonDepth('{"a\\\\":[[]]}', 2)).toBe(true)
    expect(exceedsJsonDepth('[[],[],[[]]]', 2)).toBe(true)
    expect(exceedsJsonDepth('[[],[],[]]', 2)).toBe(false)
    expect(exceedsJsonDepth(`${'['.repeat(16)}${']'.repeat(16)}`)).toBe(false)
    expect(exceedsJsonDepth(`${'{"a":'.repeat(17)}1${'}'.repeat(17)}`)).toBe(true)
  })
})

describe('media types', () => {
  it('parses the type and the character set', () => {
    expect(parseMediaType('Application/JSON ; Charset="UTF-8"; x=y')).toEqual({
      type: 'application/json',
      utf8: true,
    })
    expect(parseMediaType('text/plain; charset=latin1')).toEqual({ type: 'text/plain', utf8: false })
    expect(parseMediaType(null)).toBeNull()
    expect(parseMediaType('')).toBeNull()
    expect(parseMediaType(';charset=utf-8')).toBeNull()
    expect(parseMediaType('a'.repeat(257))).toBeNull()
  })

  it('classifies bodies', () => {
    expect(isJsonMedia('application/json')).toBe(true)
    expect(isJsonMedia('text/plain')).toBe(false)
    expect(isJsonMedia('application/json+ld')).toBe(false)
    expect(isPublicBodyMedia('text/plain;charset=UTF-8')).toBe(true)
    expect(isPublicBodyMedia('text/plain;charset=utf-16')).toBe(false)
    expect(hasContentEncoding(undefined)).toBe(false)
    expect(hasContentEncoding(' Identity ')).toBe(false)
    expect(hasContentEncoding('gzip')).toBe(true)
  })
})

describe('client address value', () => {
  it('never prints the address', () => {
    const address = new ClientAddress('203.0.113.7', new Uint8Array(32))
    expect(`${String(address)}|${JSON.stringify({ address })}|${address.toString()}`).not.toContain('203')
    expect(address.reveal()).toBe('203.0.113.7')
    expect(Object.keys(address)).toEqual(['limiterKey'])
  })

  it('normalizes addresses', () => {
    expect(normalizeAddress('203.0.113.7')).toBe('203.0.113.7')
    expect(normalizeAddress('2001:db8:aaaa:bbbb:1:2:3:4')).toBe('2001:db8:aaaa:bbbb::/64')
    expect(normalizeAddress('2001:db8::')).toBe('2001:db8:0:0::/64')
    expect(normalizeAddress(null)).toBeNull()
    expect(normalizeAddress('::ffff:999.1.1.1')).toBeNull()
    expect(normalizeAddress('[2001:db8::1')).toBeNull()
  })
})

describe('response helpers', () => {
  it('parseBody returns the parsed value or a validation error with paths', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    const created = await operator.post('/v1/admin/segments', {
      name: 'spring',
      tags: ['a'],
      nested: { count: 3 },
    })
    expect(created.status).toBe(201)
    expect(await created.json()).toEqual({ name: 'spring', tags: ['a'], nested: { count: 3 } })
    const rejected = await operator.post('/v1/admin/segments', {
      name: 'far-too-long-name',
      tags: ['a', 'zzz'],
      nested: { count: 10, more: 1 },
      other: 1,
    })
    const text = await rejected.text()
    expect(JSON.parse(text).error).toMatchObject({
      code: 'validation_failed',
      details: [
        { path: 'name', message: 'is too large or too long' },
        { path: 'tags.1', message: 'is not one of the allowed values' },
        { path: 'nested.count', message: 'is too large or too long' },
        { path: 'nested', message: 'has fields that are not known' },
        { path: '', message: 'has fields that are not known' },
      ],
    })
    expect(text).not.toMatch(/far-too-long-name|zzz|more|other/)
  })

  it('parsePageQuery applies the default limit and the bounds of the list convention', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    const query = async (params: Record<string, string>): Promise<unknown> => {
      const response = await operator.get('/v1/admin/campaigns', { query: params })
      const body = (await response.json()) as { query?: unknown; error?: { code: string } }
      return body.query ?? body.error?.code
    }
    expect(await query({})).toEqual({ limit: 50 })
    expect(await query({ limit: '1' })).toEqual({ limit: 1 })
    expect(await query({ limit: '100', cursor: 'abc' })).toEqual({ limit: 100, cursor: 'abc' })
    expect(await query({ limit: '' })).toEqual({ limit: 50 })
    const refused: Record<string, string>[] = [
      { limit: '0' },
      { limit: '101' },
      { limit: '1.5' },
      { limit: 'ten' },
      { limit: '-1' },
      { cursor: 'c'.repeat(1025) },
      { page: '2' },
    ]
    for (const params of refused) {
      expect(await query(params), JSON.stringify(params)).toBe('validation_failed')
    }
    const page = (await (await operator.get('/v1/admin/campaigns')).json()) as {
      items: unknown[]
      nextCursor: unknown
    }
    expect([page.items, page.nextCursor]).toEqual([['operator'], null])
  })

  it('parseQuery refuses repeated, reserved and too many parameters', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    const codeOf = async (search: string): Promise<unknown> => {
      const response = await operator.get(`/v1/admin/segments${search}`)
      const body = (await response.json()) as { error?: { code: string }; q?: string }
      return body.error?.code ?? body
    }
    expect(await codeOf('?q=abc')).toEqual({ q: 'abc' })
    expect(await codeOf('')).toEqual({})
    expect(await codeOf('?q=a&q=b')).toBe('validation_failed')
    expect(await codeOf('?__proto__=x')).toBe('validation_failed')
    expect(await codeOf('?constructor=x')).toBe('validation_failed')
    expect(await codeOf('?q=toolong')).toBe('validation_failed')
    expect(await codeOf('?other=1')).toBe('validation_failed')
    expect(await codeOf(`?${Array.from({ length: 33 }, (_, n) => `p${n}=1`).join('&')}`)).toBe(
      'validation_failed',
    )
    expect(({} as { x?: string }).x).toBeUndefined()
  })

  it('parseParam validates a path parameter and names it in the error', async () => {
    const test = await start()
    const operator = test.operator(await test.signIn())
    const id = 'cmp_01jdqz4x8f000000000000000a'
    expect(await (await operator.get(`/v1/admin/campaigns/${id}`)).json()).toEqual({ id })
    const rejected = await operator.get('/v1/admin/campaigns/not%20an%20id')
    expect(((await rejected.json()) as { error: { details: unknown[] } }).error.details).toEqual([
      { path: 'id', message: 'does not have the required format' },
    ])
  })

  it('noContent answers 204 without a body and with the fixed headers', async () => {
    const test = await start()
    const response = await test.operator(await test.signIn()).delete('/v1/admin/segments/seg_1')
    expect(response.status).toBe(204)
    expect(await response.text()).toBe('')
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})
