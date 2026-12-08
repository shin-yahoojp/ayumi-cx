import { describe, expect, it } from 'vitest'
import {
  armIdSchema,
  apiKeyIdSchema,
  auditEntryIdSchema,
  campaignIdSchema,
  clientIdSchema,
  clientKeySchema,
  operatorIdSchema,
  operatorSessionIdSchema,
  profileIdSchema,
  segmentIdSchema,
  ulidSchema,
  userKeySchema,
  variantIdSchema,
} from '../../src/model/ids.js'
import {
  basisPointsSchema,
  countSchema,
  customEventNameSchema,
  dateSchema,
  dayKeySchema,
  descriptionSchema,
  emailSchema,
  eventTimestampSchema,
  httpUrlSchema,
  ianaTimezoneSchema,
  nameSchema,
  numberValueSchema,
  pageTitleSchema,
  profileInputSchema,
  profilePropertiesSchema,
  propertiesSchema,
  propertyKeySchema,
  screenNameSchema,
  sha256HexSchema,
  storedPropertiesSchema,
  storedScreenNameSchema,
  storedTitleSchema,
  storedUrlSchema,
  timestampSchema,
  timezoneSchema,
  userIdSchema,
  versionSchema,
} from '../../src/model/values.js'
import { hasControlCharacter } from '../../src/conventions/text.js'
import { ULID, USER_KEY, VISITOR_ID, accepts, fromJson, loadVectors, rejects } from './helpers.js'

describe('timestampSchema', () => {
  it.each([
    '2026-12-01T09:30:00.000Z',
    '1970-01-01T00:00:00.000Z',
    '2024-02-29T23:59:59.999Z',
    '0000-01-01T00:00:00.000Z',
    '9999-12-31T23:59:59.999Z',
  ])('accepts %s', (text) => {
    expect(accepts(timestampSchema, text)).toBe(text)
  })

  it.each([
    '2026-12-01T09:30:00Z',
    '2026-12-01T09:30:00.00Z',
    '2026-12-01T09:30:00.0000Z',
    '2026-12-01T09:30:00.000+00:00',
    '2026-12-01T09:30:00.000z',
    '2026-12-01t09:30:00.000Z',
    '2026-12-01 09:30:00.000Z',
    ' 2026-12-01T09:30:00.000Z',
    '2026-12-01T09:30:00.000Z ',
    '2026-02-30T00:00:00.000Z',
    '2026-02-29T00:00:00.000Z',
    '2026-13-01T00:00:00.000Z',
    '2026-00-10T00:00:00.000Z',
    '2026-01-00T00:00:00.000Z',
    '2026-01-01T24:00:00.000Z',
    '2026-01-01T23:60:00.000Z',
    '2026-01-01T23:59:60.000Z',
    '+002026-12-01T09:30:00.000Z',
    '２０２６-12-01T09:30:00.000Z',
    '',
  ])('rejects %s', (text) => {
    rejects(timestampSchema, text)
  })

  it('rejects values that are not strings', () => {
    rejects(timestampSchema, 1796117400000)
    rejects(timestampSchema, new Date(0))
    rejects(timestampSchema, null)
  })

  it('accepts every timestamp of the conformance vectors', () => {
    const vectors = loadVectors('timestamps.json')
    expect(vectors.length).toBeGreaterThan(0)
    for (const vector of vectors) accepts(timestampSchema, vector.expected)
  })
})

describe('eventTimestampSchema', () => {
  it('accepts timestamps that fit thirteen digits of epoch milliseconds', () => {
    accepts(eventTimestampSchema, '1970-01-01T00:00:00.000Z')
    accepts(eventTimestampSchema, '2286-11-20T17:46:39.999Z')
  })

  it('rejects one millisecond beyond either end', () => {
    rejects(eventTimestampSchema, '2286-11-20T17:46:40.000Z')
    rejects(eventTimestampSchema, '1969-12-31T23:59:59.999Z')
  })
})

describe('dates and day keys', () => {
  it('accepts real calendar days', () => {
    accepts(dateSchema, '2026-12-01')
    accepts(dateSchema, '2024-02-29')
    accepts(dayKeySchema, '20261201')
    accepts(dayKeySchema, '20240229')
  })

  it('rejects impossible days and other formats', () => {
    for (const text of ['2026-02-29', '2026-13-01', '2026-1-1', '20261201', '2026-12-01T00:00:00.000Z', '']) {
      rejects(dateSchema, text)
    }
    for (const text of ['20260229', '20261301', '2026-12-01', '2026121', '202612011', '']) {
      rejects(dayKeySchema, text)
    }
  })
})

describe('identifiers', () => {
  const prefixed = [
    ['cmp', campaignIdSchema],
    ['var', variantIdSchema],
    ['seg', segmentIdSchema],
    ['opr', operatorIdSchema],
    ['key', apiKeyIdSchema],
    ['ses', operatorSessionIdSchema],
    ['aud', auditEntryIdSchema],
  ] as const

  it.each(prefixed)('accepts %s_<ulid> and nothing else', (prefix, schema) => {
    accepts(schema, `${prefix}_${ULID}`)
    accepts(schema, `${prefix}_7zzzzzzzzzzzzzzzzzzzzzzzzz`)
    rejects(schema, `${prefix}_${ULID.toUpperCase()}`)
    rejects(schema, `${prefix}_${ULID.slice(1)}`)
    rejects(schema, `${prefix}_${ULID}0`)
    rejects(schema, `${prefix}_8${ULID.slice(1)}`)
    rejects(schema, `${prefix}_${ULID.slice(0, 25)}i`)
    rejects(schema, `${prefix}_${ULID.slice(0, 25)}l`)
    rejects(schema, `${prefix}_${ULID.slice(0, 25)}o`)
    rejects(schema, `${prefix}_${ULID.slice(0, 25)}u`)
    rejects(schema, `${prefix}${ULID}`)
    rejects(schema, `xyz_${ULID}`)
    rejects(schema, ULID)
    rejects(schema, `${prefix}_${ULID}\n`)
  })

  it('keeps the prefixes apart', () => {
    rejects(campaignIdSchema, `var_${ULID}`)
    rejects(variantIdSchema, `cmp_${ULID}`)
  })

  it('accepts a bare ULID', () => {
    accepts(ulidSchema, ULID)
    rejects(ulidSchema, `key_${ULID}`)
  })

  it('bounds client identifiers to 16-64 characters of a-z, 0-9 and hyphen', () => {
    accepts(clientIdSchema, VISITOR_ID)
    accepts(clientIdSchema, 'a'.repeat(16))
    accepts(clientIdSchema, 'a'.repeat(64))
    rejects(clientIdSchema, 'a'.repeat(15))
    rejects(clientIdSchema, 'a'.repeat(65))
    rejects(clientIdSchema, VISITOR_ID.toUpperCase())
    rejects(clientIdSchema, `${'a'.repeat(15)}_`)
    rejects(clientIdSchema, `${'a'.repeat(16)}\n`)
  })

  it('accepts both kinds of profile id', () => {
    accepts(profileIdSchema, `v:${VISITOR_ID}`)
    accepts(profileIdSchema, `u:${USER_KEY}`)
    accepts(userKeySchema, USER_KEY)
    rejects(profileIdSchema, VISITOR_ID)
    rejects(profileIdSchema, `x:${VISITOR_ID}`)
    rejects(profileIdSchema, `u:${VISITOR_ID}`)
    rejects(profileIdSchema, `v:${USER_KEY}`)
    rejects(profileIdSchema, `u:k2.${'A'.repeat(43)}`)
    rejects(profileIdSchema, `u:k1.${'A'.repeat(42)}`)
    rejects(profileIdSchema, `u:k1.${'A'.repeat(44)}`)
    rejects(userKeySchema, `k1.${'A'.repeat(42)}=`)
  })

  it('accepts client keys of the documented form', () => {
    for (const platform of ['web', 'ios', 'android']) {
      accepts(clientKeySchema, `ck_${platform}_${'0123456789abcdef'.repeat(2)}`)
    }
    rejects(clientKeySchema, `ck_server_${'0'.repeat(32)}`)
    rejects(clientKeySchema, `ck_flutter_${'0'.repeat(32)}`)
    rejects(clientKeySchema, `ck_web_${'0'.repeat(31)}`)
    rejects(clientKeySchema, `ck_web_${'0'.repeat(33)}`)
    rejects(clientKeySchema, `ck_web_${'A'.repeat(32)}`)
  })

  it('accepts a variant id or the holdout as an arm', () => {
    accepts(armIdSchema, `var_${ULID}`)
    accepts(armIdSchema, 'holdout')
    rejects(armIdSchema, 'control')
    rejects(armIdSchema, `cmp_${ULID}`)
  })
})

describe('numbers', () => {
  it('accepts finite doubles and integers up to 2^53 - 1', () => {
    for (const value of [0, -1, 1.5, 9_007_199_254_740_991, -9_007_199_254_740_991, 5e-324]) {
      accepts(numberValueSchema, value)
    }
  })

  it('rejects non-finite numbers and integers beyond the limit', () => {
    for (const value of [
      Number.NaN,
      Infinity,
      -Infinity,
      9_007_199_254_740_992,
      -9_007_199_254_740_992,
      1e300,
    ]) {
      rejects(numberValueSchema, value)
    }
    rejects(numberValueSchema, '1')
    rejects(numberValueSchema, true)
  })

  it('bounds counts, versions and basis points', () => {
    accepts(countSchema, 0)
    rejects(countSchema, -1)
    rejects(countSchema, 0.5)
    accepts(versionSchema, 1)
    rejects(versionSchema, 0)
    rejects(versionSchema, 1.5)
    accepts(basisPointsSchema, 0)
    accepts(basisPointsSchema, 10_000)
    rejects(basisPointsSchema, 10_001)
    rejects(basisPointsSchema, -1)
    rejects(basisPointsSchema, 0.5)
  })
})

describe('names and strings', () => {
  it('validates property keys', () => {
    accepts(propertyKeySchema, 'plan')
    accepts(propertyKeySchema, '_a1')
    accepts(propertyKeySchema, `a${'b'.repeat(63)}`)
    rejects(propertyKeySchema, `a${'b'.repeat(64)}`)
    rejects(propertyKeySchema, '1a')
    rejects(propertyKeySchema, 'a-b')
    rejects(propertyKeySchema, '')
    rejects(propertyKeySchema, '__proto__')
    rejects(propertyKeySchema, 'constructor')
    rejects(propertyKeySchema, 'prototype')
  })

  it('validates custom event names', () => {
    accepts(customEventNameSchema, 'purchase')
    accepts(customEventNameSchema, 'cart.add:item-1_x')
    accepts(customEventNameSchema, `a${'b'.repeat(63)}`)
    rejects(customEventNameSchema, `a${'b'.repeat(64)}`)
    rejects(customEventNameSchema, '1purchase')
    rejects(customEventNameSchema, '_purchase')
    rejects(customEventNameSchema, 'pur chase')
    rejects(customEventNameSchema, '')
  })

  it('reserves the ayumi prefix in any ASCII case', () => {
    for (const name of ['ayumi', 'ayumi_event', 'Ayumi.x', 'AYUMI:x', 'aYuMiX']) {
      const result = customEventNameSchema.safeParse(name)
      expect(result.success).toBe(false)
      expect(result.error?.issues).toHaveLength(1)
      expect(result.error?.issues[0]).toMatchObject({ code: 'custom', params: { reason: 'reserved_name' } })
    }
    accepts(customEventNameSchema, 'ayum')
    accepts(customEventNameSchema, 'my_ayumi')
  })

  it('trims user ids and bounds them to 1-256 units without control characters', () => {
    expect(accepts(userIdSchema, '  user-123\n')).toBe('user-123')
    accepts(userIdSchema, 'u')
    accepts(userIdSchema, 'u'.repeat(256))
    expect(accepts(userIdSchema, ` ${'u'.repeat(256)} `)).toHaveLength(256)
    rejects(userIdSchema, 'u'.repeat(257))
    rejects(userIdSchema, '')
    rejects(userIdSchema, '   ')
    rejects(userIdSchema, 'a\u0000b')
    rejects(userIdSchema, 'a\u007fb')
    rejects(userIdSchema, 'a\u009fb')
    rejects(userIdSchema, 123)
  })

  it('accepts http and https URLs of at most 2048 units', () => {
    accepts(httpUrlSchema, 'https://example.com/a?b=c#d')
    accepts(httpUrlSchema, 'http://example.org')
    const prefix = 'https://example.com/'
    accepts(httpUrlSchema, prefix + 'a'.repeat(2048 - prefix.length))
    rejects(httpUrlSchema, prefix + 'a'.repeat(2049 - prefix.length))
    const scriptUrl = ['java', 'script:alert(1)'].join('')
    for (const url of ['ftp://example.com/', scriptUrl, 'data:text/html,x', '/relative', 'example.com', '']) {
      rejects(httpUrlSchema, url)
    }
  })

  it('bounds page titles and screen names', () => {
    accepts(pageTitleSchema, '')
    accepts(pageTitleSchema, 't'.repeat(256))
    rejects(pageTitleSchema, 't'.repeat(257))
    accepts(screenNameSchema, 'Home')
    accepts(screenNameSchema, 's'.repeat(128))
    rejects(screenNameSchema, 's'.repeat(129))
    rejects(screenNameSchema, '')
    rejects(screenNameSchema, 'a\tb')
  })

  it('trims display names and rejects blank ones and control characters', () => {
    const schema = nameSchema(5)
    expect(accepts(schema, '  abc  ')).toBe('abc')
    accepts(schema, 'abcde')
    rejects(schema, 'abcdef')
    rejects(schema, '   ')
    rejects(schema, 'a\u0007b')
    accepts(descriptionSchema, 'd'.repeat(500))
    rejects(descriptionSchema, 'd'.repeat(501))
  })

  it('validates time zone names and SHA-256 digests', () => {
    accepts(timezoneSchema, 'Asia/Tokyo')
    accepts(timezoneSchema, 'UTC')
    accepts(timezoneSchema, 'America/Argentina/Buenos_Aires')
    accepts(timezoneSchema, 'Etc/GMT+9')
    rejects(timezoneSchema, '')
    rejects(timezoneSchema, 'Asia/')
    rejects(timezoneSchema, 'Asia Tokyo')
    rejects(timezoneSchema, `A/${'b'.repeat(63)}`)
    accepts(sha256HexSchema, 'a'.repeat(64))
    rejects(sha256HexSchema, 'a'.repeat(63))
    rejects(sha256HexSchema, 'A'.repeat(64))
    rejects(sha256HexSchema, 'g'.repeat(64))
  })

  it('detects control characters exactly in the documented ranges', () => {
    expect(hasControlCharacter('plain text')).toBe(false)
    expect(hasControlCharacter(' ~ ')).toBe(false)
    for (const unit of [0x00, 0x1f, 0x7f, 0x80, 0x9f]) {
      expect(hasControlCharacter(`a${String.fromCharCode(unit)}b`)).toBe(true)
    }
  })
})

function manyKeys(count: number): Record<string, number> {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${index}`, index]))
}

describe('property maps', () => {
  it('accepts event properties up to every limit', () => {
    const parsed = accepts(propertiesSchema, { plan: 'pro', count: 3, ratio: 0.5, active: true })
    expect(Object.getPrototypeOf(parsed)).toBeNull()
    accepts(propertiesSchema, {})
    accepts(propertiesSchema, manyKeys(32))
    accepts(propertiesSchema, { text: 'x'.repeat(1024) })
  })

  it('rejects event properties one over each limit', () => {
    rejects(propertiesSchema, manyKeys(33))
    rejects(propertiesSchema, { text: 'x'.repeat(1025) })
    rejects(propertiesSchema, { big: 9_007_199_254_740_992 })
    rejects(propertiesSchema, { nested: { a: 1 } })
    rejects(propertiesSchema, { list: [1] })
    rejects(propertiesSchema, { 'bad-key': 1 })
    rejects(propertiesSchema, { hashedValue: { hashed: 'x' } })
  })

  it('accepts profile input up to every limit and rejects one over', () => {
    accepts(profileInputSchema, manyKeys(50))
    rejects(profileInputSchema, manyKeys(51))
    accepts(profileInputSchema, { text: 'x'.repeat(256) })
    rejects(profileInputSchema, { text: 'x'.repeat(257) })
    rejects(profileInputSchema, { email: { hashed: 'k1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } })
  })

  it('accepts hashed values only in stored profile properties', () => {
    const parsed = accepts(profilePropertiesSchema, {
      email: { hashed: 'k1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      plan: 'pro',
      age: 30,
    })
    expect(Object.getPrototypeOf(parsed)).toBeNull()
    accepts(profilePropertiesSchema, manyKeys(50))
    rejects(profilePropertiesSchema, manyKeys(51))
    accepts(profilePropertiesSchema, { text: 'x'.repeat(1024) })
    rejects(profilePropertiesSchema, { text: 'x'.repeat(1025) })
    rejects(profilePropertiesSchema, {
      email: { hashed: 'k1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', extra: 1 },
    })
    rejects(profilePropertiesSchema, { email: { hashed: '' } })
    rejects(profilePropertiesSchema, { plan: null })
  })

  it('gives stored event properties room for redaction markers, and no tolerance for null', () => {
    const parsed = accepts(storedPropertiesSchema, { text: 'x'.repeat(4096), count: 1 })
    expect(Object.getPrototypeOf(parsed)).toBeNull()
    rejects(storedPropertiesSchema, { text: 'x'.repeat(4097) })
    rejects(storedPropertiesSchema, manyKeys(33))
    rejects(storedPropertiesSchema, { coupon: null })
    rejects(storedPropertiesSchema, { email: { hashed: 'k1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } })
  })

  it.each(['__proto__', 'prototype', 'constructor'])('rejects the key %s in every map', (key) => {
    const input = fromJson(`{"${key}":"x"}`)
    rejects(propertiesSchema, input)
    rejects(profileInputSchema, input)
    rejects(profilePropertiesSchema, input)
    rejects(storedPropertiesSchema, input)
  })

  it('validates e-mail addresses and lower-cases them', () => {
    expect(accepts(emailSchema, '  Ada@Example.COM ')).toBe('ada@example.com')
    accepts(emailSchema, `${'a'.repeat(64)}@example.com`)
    rejects(emailSchema, `${'a'.repeat(65)}@example.com`)
    accepts(emailSchema, `a@${'b'.repeat(248)}.org`)
    rejects(emailSchema, `a@${'b'.repeat(249)}.org`)
    for (const text of [
      '',
      'ada',
      'ada@',
      '@example.com',
      'ada@example',
      'ada@@example.com',
      'a da@example.com',
    ]) {
      rejects(emailSchema, text)
    }
    for (const text of [
      'ada@.example.com',
      'ada@example.com.',
      'ada@example..com',
      'ada@exa\u0000mple.com',
    ]) {
      rejects(emailSchema, text)
    }
  })

  it('bounds stored URLs, titles and screen names with the same room', () => {
    const prefix = 'https://example.com/'
    accepts(storedUrlSchema, prefix + 'a'.repeat(8192 - prefix.length))
    rejects(storedUrlSchema, prefix + 'a'.repeat(8193 - prefix.length))
    rejects(storedUrlSchema, 'ftp://example.com/')
    accepts(storedTitleSchema, 't'.repeat(1024))
    rejects(storedTitleSchema, 't'.repeat(1025))
    accepts(storedScreenNameSchema, 's'.repeat(512))
    rejects(storedScreenNameSchema, 's'.repeat(513))
    rejects(storedScreenNameSchema, '')
  })

  it('accepts only time zones the runtime knows as IANA names', () => {
    for (const zone of ['UTC', 'Asia/Tokyo', 'America/New_York']) accepts(ianaTimezoneSchema, zone)
    for (const zone of ['Mars/Olympus', '+09:00', '', 'Asia/Tokyo ', 'x'.repeat(65)])
      rejects(ianaTimezoneSchema, zone)
  })

  it('agrees with the conformance vectors for properties and profiles', () => {
    const vectors = loadVectors('validation.json').filter(
      (vector) => vector.input.kind === 'properties' || vector.input.kind === 'profile',
    )
    expect(vectors.length).toBeGreaterThan(10)
    for (const vector of vectors) {
      const schema = vector.input.kind === 'properties' ? propertiesSchema : profileInputSchema
      const expected = vector.expected as { valid: boolean; value?: Record<string, unknown> }
      const result = schema.safeParse(vector.input.value)
      expect(result.success, vector.name).toBe(expected.valid)
      if (result.success) expect({ ...result.data }, vector.name).toEqual(expected.value)
    }
  })

  it('agrees with the conformance vectors for event names, user ids and screen names', () => {
    const schemas = { eventName: customEventNameSchema, userId: userIdSchema, screenName: screenNameSchema }
    const vectors = loadVectors('validation.json')
    let checked = 0
    for (const vector of vectors) {
      const kind = vector.input.kind as string
      if (!(kind in schemas)) continue
      const expected = vector.expected as { valid: boolean; value?: string }
      const result = schemas[kind as keyof typeof schemas].safeParse(vector.input.value)
      if (kind === 'screenName' && expected.valid && expected.value !== vector.input.value) {
        expect(result.success, vector.name).toBe(false)
        continue
      }
      expect(result.success, vector.name).toBe(expected.valid)
      if (result.success && expected.value !== undefined)
        expect(result.data, vector.name).toBe(expected.value)
      checked += 1
    }
    expect(checked).toBeGreaterThan(10)
  })
})
