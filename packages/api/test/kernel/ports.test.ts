import { inspect } from 'node:util'
import {
  createIdentityProof,
  signDecisionToken,
  buildDecisionTokenPayload,
  verifyDecisionToken,
  verifyIdentityProof,
} from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { ConfigError } from '../../src/kernel/config/config.js'
import { epochSeconds, systemClock } from '../../src/kernel/ports/clock.js'
import { REDACTED, createLogger, describeError, standardOutputSink } from '../../src/kernel/ports/logger.js'
import type { LogLevel } from '../../src/kernel/ports/logger.js'
import {
  createId,
  createRequestId,
  createSecretToken,
  createUlid,
  requireRandomLength,
  systemRandom,
} from '../../src/kernel/ports/random.js'
import {
  createEnvironmentSecretSource,
  deriveSecrets,
  loadSecrets,
  secretSourceFor,
} from '../../src/secrets/index.js'
import {
  TEST_SECRET_VALUES,
  createFakeClock,
  createSeededRandom,
  createTestConfig,
  testPasswordHash,
  testSecret,
} from '../support/index.js'

describe('clock and randomness', () => {
  it('reads the system time in milliseconds', () => {
    const before = Date.now()
    const now = systemClock.now()
    expect(now).toBeGreaterThanOrEqual(before)
    expect(now).toBeLessThanOrEqual(Date.now())
    expect(epochSeconds(createFakeClock(1_999))).toBe(1)
  })

  it('draws system random bytes of the requested length', () => {
    const one = systemRandom.bytes(32)
    const two = systemRandom.bytes(32)
    expect(one).toHaveLength(32)
    expect(Buffer.from(one).equals(Buffer.from(two))).toBe(false)
    expect(systemRandom.bytes(65_536)).toHaveLength(65_536)
  })

  it.each([0, -1, 1.5, 65_537, Number.NaN])('refuses %s random bytes', (length) => {
    expect(() => requireRandomLength(length)).toThrow(RangeError)
    expect(() => systemRandom.bytes(length)).toThrow(RangeError)
    expect(() => createSeededRandom().bytes(length)).toThrow(RangeError)
  })

  it('builds identifiers from the clock and the random source', () => {
    const clock = createFakeClock()
    const random = createSeededRandom(7)
    const first = createUlid(clock, random)
    const second = createUlid(clock, random)
    expect(first).toMatch(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/)
    expect(second.slice(0, 10)).toBe(first.slice(0, 10))
    expect(second).not.toBe(first)
    clock.advance(1)
    expect(createUlid(clock, random) > second).toBe(true)
    expect(createId('cmp', clock, random)).toMatch(/^cmp_[0-9a-hjkmnp-tv-z]{26}$/)
    expect(createRequestId(clock, random)).toMatch(/^req_[0-9a-hjkmnp-tv-z]{26}$/)
    expect(createSecretToken(random)).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('repeats the same sequence for the same seed', () => {
    const sequence = (seed: number): string => Buffer.from(createSeededRandom(seed).bytes(64)).toString('hex')
    expect(sequence(1)).toBe(sequence(1))
    expect(sequence(1)).not.toBe(sequence(2))
    expect(new Set(createSeededRandom(1).bytes(4096)).size).toBeGreaterThan(200)
  })
})

describe('logger', () => {
  function capture(level: LogLevel, redact?: string[]) {
    const lines: string[] = []
    const clock = createFakeClock()
    const logger = createLogger({
      level,
      clock,
      sink: { write: (line) => lines.push(line) },
      ...(redact ? { redact } : {}),
    })
    return {
      logger,
      lines,
      clock,
      entries: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
    }
  }

  it('writes one JSON object per entry with time, level and event first', () => {
    const { logger, lines } = capture('debug')
    logger.info('request', { status: 200, route: '/v1/health', cached: false, note: null })
    expect(lines).toEqual([
      '{"time":"2026-12-01T00:00:00.000Z","level":"info","event":"request","status":200,"route":"/v1/health","cached":false,"note":null}',
    ])
  })

  it.each([
    ['debug', ['debug', 'info', 'warn', 'error']],
    ['info', ['info', 'warn', 'error']],
    ['warn', ['warn', 'error']],
    ['error', ['error']],
  ] as const)('at level %s writes %j', (level, expected) => {
    const { logger, entries } = capture(level)
    logger.debug('e')
    logger.info('e')
    logger.warn('e')
    logger.error('e')
    expect(entries().map((entry) => entry.level)).toEqual(expected)
  })

  it.each([
    'password',
    'newPassword',
    'token',
    'sessionToken',
    'csrf_token',
    'authorization',
    'Authorization-Header',
    'cookie',
    'setCookie',
    'secret',
    'edgeSecret',
    'body',
    'requestBody',
    'clientAddress',
    'remote_address',
    'ip',
    'visitorId',
    'visitor_id',
    'userId',
    'userKey',
    'profileId',
    'email',
    'apiKey',
    'clientKey',
    'proof',
    'query',
    'queryString',
    'url',
    'path',
    'code',
    'key',
    'hash',
    'message',
    'origin',
    'referrer',
    'handle',
    'credentialToken',
  ])('redacts the field %s', (field) => {
    const { logger, lines } = capture('info')
    logger.info('e', { [field]: 'sensitive-value', status: 200 })
    expect(lines[0]).not.toContain('sensitive-value')
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ [field]: REDACTED, status: 200 })
  })

  it('redacts the names given in its options and keeps ordinary fields', () => {
    const { logger, entries } = capture('info', ['Campaign-Name'])
    logger.info('e', {
      campaignName: 'spring',
      campaign_name: 'spring',
      route: '/v1/x',
      durationMs: 3,
      errorCode: 'forbidden',
    })
    expect(entries()[0]).toMatchObject({
      campaignName: REDACTED,
      campaign_name: REDACTED,
      route: '/v1/x',
      durationMs: 3,
      errorCode: 'forbidden',
    })
  })

  it('replaces values that are not scalars, drops undefined and maps non-finite numbers to null', () => {
    const { logger, lines } = capture('info')
    logger.info('e', {
      object: { visitorId: 'v-1' } as never,
      list: ['a'] as never,
      big: 10n as never,
      missing: undefined,
      nan: Number.NaN,
      infinite: Number.POSITIVE_INFINITY,
    })
    expect(JSON.parse(lines[0] ?? '{}')).toEqual({
      time: '2026-12-01T00:00:00.000Z',
      level: 'info',
      event: 'e',
      object: REDACTED,
      list: REDACTED,
      big: REDACTED,
      nan: null,
      infinite: null,
    })
    expect(lines[0]).not.toContain('v-1')
  })

  it('cannot be made to overwrite time, level or event, or to set a prototype', () => {
    const { logger, entries } = capture('info')
    const fields = JSON.parse(
      '{"time":"x","level":"x","event":"x","__proto__":"x","constructor":"x","status":1}',
    ) as Record<string, string>
    logger.warn('real', fields)
    expect(entries()[0]).toEqual({
      time: '2026-12-01T00:00:00.000Z',
      level: 'warn',
      event: 'real',
      status: 1,
    })
  })

  it('truncates long strings and limits the number of fields', () => {
    const { logger, entries } = capture('info')
    const many = Object.fromEntries(Array.from({ length: 100 }, (_, n) => [`field${n}`, n]))
    logger.info('e'.repeat(1000), { long: 'x'.repeat(1000) })
    logger.info('e', many)
    expect(String(entries()[0]?.event)).toHaveLength(512)
    expect(String(entries()[0]?.long)).toHaveLength(512)
    expect(Object.keys(entries()[1] ?? {})).toHaveLength(32)
  })

  it('keeps one entry on one line', () => {
    const { logger, lines } = capture('info')
    logger.info('line\nbreak', { note: 'a\r\nb c' })
    expect(lines[0]).not.toMatch(/[\r\n]/)
  })

  it('binds fields to a child logger, which redacts them as well', () => {
    const { logger, entries } = capture('info')
    const child = logger.child({ requestId: 'req_1', token: 'sensitive-value' }).child({ module: 'auth' })
    child.info('e', { status: 1, requestId: 'req_2' })
    logger.info('parent')
    expect(entries()).toEqual([
      {
        time: '2026-12-01T00:00:00.000Z',
        level: 'info',
        event: 'e',
        requestId: 'req_2',
        token: REDACTED,
        module: 'auth',
        status: 1,
      },
      { time: '2026-12-01T00:00:00.000Z', level: 'info', event: 'parent' },
    ])
  })

  it('describes an error by class and call sites without its message', () => {
    class StoreFailure extends Error {
      override readonly name = 'StoreFailure'
    }
    const described = describeError(new StoreFailure('visitor 1234 at /private/path'))
    expect(described.errorName).toBe('StoreFailure')
    expect(String(described.errorStack)).toContain('ports.test.ts')
    expect(JSON.stringify(described)).not.toContain('1234')
    expect(String(described.errorStack).split(' | ').length).toBeLessThanOrEqual(8)
    expect(describeError('text')).toEqual({ errorName: 'string' })
    expect(describeError(null)).toEqual({ errorName: 'object' })
  })

  it('offers standard output as a sink', () => {
    expect(typeof standardOutputSink.write).toBe('function')
  })
})

describe('secrets', () => {
  const visitorId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

  it('derives every key from the environment source', async () => {
    const config = createTestConfig()
    const secrets = await loadSecrets(config)
    expect(Object.keys(secrets.keys).sort()).toEqual([
      'assign',
      'audit',
      'auditTarget',
      'csrf',
      'export',
      'field',
      'handle',
      'meta',
      'property',
      'pushField',
      'pushIndex',
      'pushReceipt',
      'sso',
      'throttle',
      'user',
    ])
    expect(secrets.tokenKeys).toHaveLength(1)
    expect(secrets.identityKeys).toHaveLength(1)
    expect(secrets.edgeSecrets).toEqual([])
    expect(secrets.bootstrapPasswordHash).toBeNull()
    expect(secrets.recoveryPasswordHash).toBeNull()
    for (const key of [...Object.values(secrets.keys), ...secrets.tokenKeys, ...secrets.identityKeys]) {
      expect((key as CryptoKey).extractable).toBe(false)
    }
  })

  it('keeps both parts of rotating secrets, current first', async () => {
    const config = createTestConfig({ AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'x-client' })
    const secrets = await deriveSecrets(config, {
      master: testSecret(1),
      token: `${testSecret(2)},${testSecret(4)}`,
      identity: `${testSecret(3)},${testSecret(5)}`,
      edge: `${testSecret(6)},${testSecret(7)}`,
      bootstrapPasswordHash: testPasswordHash(),
      recoveryPasswordHash: testPasswordHash('C'),
    })
    expect(secrets.tokenKeys).toHaveLength(2)
    expect(secrets.identityKeys).toHaveLength(2)
    expect(secrets.edgeSecrets).toEqual([testSecret(6), testSecret(7)])
    expect(secrets.bootstrapPasswordHash).toBe(testPasswordHash())
    expect(secrets.recoveryPasswordHash).toBe(testPasswordHash('C'))

    const old = await deriveSecrets(config, {
      master: testSecret(1),
      token: testSecret(4),
      identity: testSecret(5),
    })
    const [oldTokenKey] = old.tokenKeys
    const payload = await buildDecisionTokenPayload({
      campaignId: 'cmp_1',
      variantId: 'var_1',
      revision: 1,
      visitorId,
      issuedAt: 0,
    })
    const token = await signDecisionToken(oldTokenKey as CryptoKey, payload)
    expect((await verifyDecisionToken(secrets.tokenKeys, token, { visitorId, now: 1 })).ok).toBe(true)
    expect((await verifyDecisionToken(secrets.tokenKeys.slice(0, 1), token, { visitorId, now: 1 })).ok).toBe(
      false,
    )

    const proof = await createIdentityProof(testSecret(5), {
      environment: config.env,
      userId: 'user-1',
      expiry: 3600,
    })
    const context = { environment: config.env, userId: 'user-1', visitorId, now: 1_000 }
    expect((await verifyIdentityProof(secrets.identityKeys, proof, context)).ok).toBe(true)
    expect((await verifyIdentityProof(secrets.identityKeys.slice(0, 1), proof, context)).ok).toBe(false)
  })

  it('derives different keys for another environment and another master secret', async () => {
    const sign = async (env: string, master: string): Promise<string> => {
      const secrets = await deriveSecrets(createTestConfig({ AYUMI_ENV: env }), {
        ...TEST_SECRET_VALUES,
        master,
      })
      const signature = await crypto.subtle.sign('HMAC', secrets.keys.csrf, new TextEncoder().encode('ses_1'))
      return Buffer.from(signature).toString('hex')
    }
    const base = await sign('test', testSecret(1))
    expect(await sign('test', testSecret(1))).toBe(base)
    expect(await sign('other', testSecret(1))).not.toBe(base)
    expect(await sign('test', testSecret(9))).not.toBe(base)
  })

  it('never prints its content', async () => {
    const config = createTestConfig()
    const secrets = await deriveSecrets(config, {
      ...TEST_SECRET_VALUES,
      edge: testSecret(6),
      bootstrapPasswordHash: testPasswordHash(),
    })
    const printed = [
      JSON.stringify(secrets),
      JSON.stringify({ secrets }),
      inspect(secrets, { depth: 5, showHidden: true }),
      String(secrets),
    ]
    for (const text of printed) {
      expect(text).toContain('[secrets]')
      expect(text).not.toContain(testSecret(6))
      expect(text).not.toContain('scrypt')
    }
    expect(Object.keys(secrets)).toEqual([])
    expect(Object.isFrozen(secrets.edgeSecrets)).toBe(true)
  })

  it('runs the start-up checks before it derives anything', async () => {
    const weak = createTestConfig({ AYUMI_MASTER_SECRET: testSecret(1, 16) })
    const error: unknown = await loadSecrets(weak).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(ConfigError)
    expect((error as ConfigError).violations).toEqual([
      { variable: 'AYUMI_MASTER_SECRET', problem: 'weak_secret', message: 'decodes to fewer than 32 bytes' },
    ])
    expect((error as ConfigError).message).not.toContain(testSecret(1, 16))

    const cloud = createTestConfig({
      AYUMI_CLOUD: 'gcp',
      AYUMI_PUBLIC_URL: 'https://ayumi.example.com',
      AYUMI_ALLOWED_ORIGINS: '',
    })
    await expect(loadSecrets(cloud)).rejects.toMatchObject({
      violations: [{ variable: 'AYUMI_STORAGE', problem: 'insecure' }],
    })
    await expect(loadSecrets(createTestConfig({ AYUMI_IDENTITY_SECRET: undefined }))).rejects.toBeInstanceOf(
      ConfigError,
    )
  })

  it('refuses to derive without the master or the token secret', async () => {
    const config = createTestConfig()
    await expect(deriveSecrets(config, { token: testSecret(2) })).rejects.toMatchObject({
      violations: [{ variable: 'AYUMI_MASTER_SECRET', problem: 'missing' }],
    })
    await expect(deriveSecrets(config, { master: testSecret(1) })).rejects.toMatchObject({
      violations: [{ variable: 'AYUMI_TOKEN_SECRET', problem: 'missing' }],
    })
  })

  it('reads from another source when one is given', async () => {
    const config = createTestConfig({
      AYUMI_MASTER_SECRET: undefined,
      AYUMI_TOKEN_SECRET: undefined,
      AYUMI_IDENTITY_SECRET: undefined,
    })
    await expect(loadSecrets(config)).rejects.toBeInstanceOf(ConfigError)
    const secrets = await loadSecrets(config, {
      provider: 'fake',
      read: () => Promise.resolve(TEST_SECRET_VALUES),
    })
    expect(secrets.tokenKeys).toHaveLength(1)
  })

  it('selects the source by provider', async () => {
    const env = createTestConfig()
    expect(secretSourceFor(env).provider).toBe('env')
    expect(await createEnvironmentSecretSource(env).read()).toEqual(TEST_SECRET_VALUES)
    const store = createTestConfig({
      AYUMI_SECRETS_PROVIDER: 'aws-ssm',
      AYUMI_SECRETS_PREFIX: '/ayumi/test',
      AYUMI_MASTER_SECRET: undefined,
      AYUMI_TOKEN_SECRET: undefined,
      AYUMI_IDENTITY_SECRET: undefined,
    })
    expect(secretSourceFor(store).provider).toBe('aws-ssm')
  })
})
