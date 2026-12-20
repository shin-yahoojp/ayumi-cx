import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import {
  API_VERSION,
  ConfigError,
  KNOWN_VARIABLES,
  describeConfig,
  environmentSecretValues,
  environmentViolations,
  loadConfig,
  loadWebManifest,
  parseConfig,
  parseWebManifest,
  startupViolations,
} from '../../src/kernel/config/index.js'
import type { Config, ConfigViolation } from '../../src/kernel/config/index.js'
import type { SecretValues } from '../../src/kernel/ports/secrets.js'
import {
  TEST_CLIENT_KEYS,
  TEST_SECRET_VALUES,
  createTestConfig,
  createTestEnvironment,
  testPasswordHash,
  testSecret,
} from '../support/config.js'

function violationsOf(overrides: Record<string, string | undefined>): readonly ConfigViolation[] {
  const result = parseConfig(createTestEnvironment(overrides))
  return result.ok ? [] : result.violations
}

function expectMalformed(variable: string, value: string): void {
  const violations = violationsOf({ [variable]: value })
  expect(violations, `${variable}=${value}`).toHaveLength(1)
  expect(violations[0]).toMatchObject({ variable, problem: 'malformed' })
  expect(JSON.stringify(violations)).not.toContain(value.length > 3 ? value : '\u0000')
}

const CLOUD_ENVIRONMENT = {
  AYUMI_CLOUD: 'gcp',
  AYUMI_PUBLIC_URL: 'https://ayumi.example.com',
  AYUMI_STORAGE: 'firestore',
  AYUMI_FIRESTORE_DATABASE: 'ayumi-prod',
  AYUMI_ALLOWED_ORIGINS: 'https://shop.example.com',
}

describe('parseConfig', () => {
  it('reads the smallest valid environment and applies every default', () => {
    const config = loadConfig({
      AYUMI_ENV: 'dev',
      AYUMI_ENV_KIND: 'development',
      AYUMI_CLOUD: 'local',
      AYUMI_PUBLIC_URL: 'http://localhost:8787',
      AYUMI_STORAGE: 'memory',
      AYUMI_EDGE: 'none',
    })
    expect(config).toEqual({
      env: 'dev',
      envKind: 'development',
      cloud: 'local',
      region: null,
      publicUrl: 'http://localhost:8787',
      secureTransport: false,
      loopback: true,
      localRelaxations: true,
      host: '127.0.0.1',
      port: 8787,
      storage: { kind: 'memory' },
      objectStorage: { kind: 'none' },
      imageTotalBytes: 104_857_600,
      clientKeys: {},
      allowedOrigins: [],
      identityVerification: 'required',
      edge: 'none',
      clientAddressHeader: null,
      trustedProxyHops: 0,
      adminAllowedAddresses: [],
      secretsProvider: 'env',
      secretsPrefix: null,
      bootstrapAdminEmail: null,
      recoveryOwnerEmail: null,
      mfa: 'required',
      publishApproval: 'required',
      timezone: 'UTC',
      eventRetentionDays: 180,
      profileRetentionDays: 395,
      counterShards: 4,
      liveFeed: true,
      piiKeys: [],
      piiPlainKeys: [],
      urlQueryAllowlist: ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'],
      urlPathRedact: [],
      assetOrigins: [],
      linkSchemes: [],
      allowHttpLinks: false,
      staticDir: null,
      webManifestPath: null,
      logLevel: 'info',
      oidc: null,
      email: null,
      passwordSignIn: true,
      push: null,
      export: null,
    } satisfies Config)
  })

  it('reads every variable', () => {
    const config = createTestConfig({
      AYUMI_ENV: 'prod-eu1',
      AYUMI_ENV_KIND: 'production',
      AYUMI_CLOUD: 'azure',
      AYUMI_REGION: 'japaneast',
      AYUMI_PUBLIC_URL: 'https://ayumi.example.com',
      AYUMI_HOST: '::',
      PORT: '9000',
      AYUMI_STORAGE: 'cosmosdb',
      AYUMI_COSMOS_ENDPOINT: 'https://account.documents.example.com:443/',
      AYUMI_COSMOS_DATABASE: 'ayumi',
      AYUMI_COSMOS_CONTAINER: 'documents',
      AYUMI_ALLOWED_ORIGINS:
        'https://shop.example.com, https://www.example.org:8443,https://shop.example.com',
      AYUMI_IDENTITY_VERIFICATION: 'unverified',
      AYUMI_EDGE: 'required',
      AYUMI_EDGE_SECRET: `${testSecret(4)},${testSecret(5)}`,
      AYUMI_CLIENT_ADDRESS_HEADER: 'X-Edge-Client-Address',
      AYUMI_TRUSTED_PROXY_HOPS: '5',
      AYUMI_ADMIN_ALLOWED_ADDRESSES: '203.0.113.0/24, 2001:db8::/32,203.0.113.0/24',
      AYUMI_SECRETS_PROVIDER: 'env',
      AYUMI_SECRETS_PREFIX: '/ayumi/prod',
      AYUMI_BOOTSTRAP_ADMIN_EMAIL: ' Owner@Example.com ',
      AYUMI_RECOVERY_OWNER_EMAIL: 'second@example.com',
      AYUMI_MFA: 'optional',
      AYUMI_PUBLISH_APPROVAL: 'off',
      AYUMI_TIMEZONE: 'Asia/Tokyo',
      AYUMI_EVENT_RETENTION_DAYS: '1',
      AYUMI_PROFILE_RETENTION_DAYS: '3650',
      AYUMI_COUNTER_SHARDS: '16',
      AYUMI_LIVE_FEED: 'off',
      AYUMI_PII_KEYS: 'nickname,pet_name',
      AYUMI_PII_PLAIN_KEYS: 'city',
      AYUMI_URL_QUERY_ALLOWLIST: 'q,page',
      AYUMI_URL_PATH_REDACT: '/orders/*,/users/?/profile',
      AYUMI_ASSET_ORIGINS: 'https://images.example.com',
      AYUMI_LINK_SCHEMES: 'exampleapp,example-app+v2',
      AYUMI_ALLOW_HTTP_LINKS: 'true',
      AYUMI_STATIC_DIR: '/app/static',
      AYUMI_WEB_MANIFEST: '/app/manifest.json',
      AYUMI_LOG_LEVEL: 'debug',
    })
    expect(config).toMatchObject({
      env: 'prod-eu1',
      envKind: 'production',
      cloud: 'azure',
      region: 'japaneast',
      publicUrl: 'https://ayumi.example.com',
      secureTransport: true,
      loopback: false,
      localRelaxations: false,
      host: '::',
      port: 9000,
      storage: {
        kind: 'cosmosdb',
        endpoint: 'https://account.documents.example.com:443/',
        database: 'ayumi',
        container: 'documents',
      },
      clientKeys: TEST_CLIENT_KEYS,
      allowedOrigins: ['https://shop.example.com', 'https://www.example.org:8443'],
      identityVerification: 'unverified',
      edge: 'required',
      clientAddressHeader: 'x-edge-client-address',
      trustedProxyHops: 5,
      adminAllowedAddresses: ['203.0.113.0/24', '2001:db8::/32'],
      secretsPrefix: '/ayumi/prod',
      bootstrapAdminEmail: 'owner@example.com',
      recoveryOwnerEmail: 'second@example.com',
      mfa: 'optional',
      publishApproval: 'off',
      timezone: 'Asia/Tokyo',
      eventRetentionDays: 1,
      profileRetentionDays: 3650,
      counterShards: 16,
      liveFeed: false,
      piiKeys: ['nickname', 'pet_name'],
      piiPlainKeys: ['city'],
      urlQueryAllowlist: ['q', 'page'],
      urlPathRedact: ['/orders/*', '/users/?/profile'],
      assetOrigins: ['https://images.example.com'],
      linkSchemes: ['exampleapp', 'example-app+v2'],
      allowHttpLinks: true,
      staticDir: '/app/static',
      webManifestPath: '/app/manifest.json',
      logLevel: 'debug',
    })
  })

  it('knows 87 variables besides PORT', () => {
    expect(KNOWN_VARIABLES.size).toBe(87)
    expect([...KNOWN_VARIABLES].every((name) => name.startsWith('AYUMI_'))).toBe(true)
  })

  it('reports every missing required variable at once', () => {
    const result = parseConfig({})
    expect(result.ok).toBe(false)
    expect(
      result.ok ? [] : result.violations.map((violation) => [violation.variable, violation.problem]),
    ).toEqual([
      ['AYUMI_ENV', 'missing'],
      ['AYUMI_ENV_KIND', 'missing'],
      ['AYUMI_CLOUD', 'missing'],
      ['AYUMI_PUBLIC_URL', 'missing'],
      ['AYUMI_STORAGE', 'missing'],
      ['AYUMI_EDGE', 'missing'],
    ])
  })

  it.each(['AYUMI_ENV', 'AYUMI_ENV_KIND', 'AYUMI_CLOUD', 'AYUMI_PUBLIC_URL', 'AYUMI_STORAGE', 'AYUMI_EDGE'])(
    'treats an empty %s as missing',
    (variable) => {
      expect(violationsOf({ [variable]: '' })).toEqual([
        { variable, problem: 'missing', message: 'is required' },
      ])
    },
  )

  it.each([
    ['sqlite', 'AYUMI_SQLITE_PATH'],
    ['dynamodb', 'AYUMI_DYNAMODB_TABLE'],
    ['firestore', 'AYUMI_FIRESTORE_DATABASE'],
    ['cosmosdb', 'AYUMI_COSMOS_ENDPOINT'],
    ['cosmosdb', 'AYUMI_COSMOS_DATABASE'],
    ['cosmosdb', 'AYUMI_COSMOS_CONTAINER'],
  ])('requires the location of the %s storage: %s', (storage, variable) => {
    expect(violationsOf({ AYUMI_STORAGE: storage }).map((violation) => violation.variable)).toContain(
      variable,
    )
  })

  it('reads the location of each storage', () => {
    expect(
      createTestConfig({ AYUMI_STORAGE: 'sqlite', AYUMI_SQLITE_PATH: './data/ayumi.sqlite' }).storage,
    ).toEqual({
      kind: 'sqlite',
      path: './data/ayumi.sqlite',
    })
    expect(
      createTestConfig({ AYUMI_STORAGE: 'dynamodb', AYUMI_DYNAMODB_TABLE: 'ayumi-prod' }).storage,
    ).toEqual({
      kind: 'dynamodb',
      table: 'ayumi-prod',
    })
    expect(
      createTestConfig({ AYUMI_STORAGE: 'firestore', AYUMI_FIRESTORE_DATABASE: 'ayumi-prod' }).storage,
    ).toEqual({
      kind: 'firestore',
      database: 'ayumi-prod',
      collection: 'ayumi',
    })
    expect(
      createTestConfig({
        AYUMI_STORAGE: 'firestore',
        AYUMI_FIRESTORE_DATABASE: '(default)',
        AYUMI_FIRESTORE_COLLECTION: 'documents',
      }).storage,
    ).toEqual({ kind: 'firestore', database: '(default)', collection: 'documents' })
  })

  it('rejects unknown AYUMI_ variables and ignores other variables', () => {
    const violations = violationsOf({
      AYUMI_DEBUG: '1',
      AYUMI_: 'x',
      ayumi_lower: 'x',
      PATH: '/usr/bin',
      SECRETS_REVISION: '3',
    })
    expect(violations.map((violation) => [violation.variable, violation.problem])).toEqual([
      ['AYUMI_DEBUG', 'unknown'],
      ['AYUMI_', 'unknown'],
    ])
  })

  it('treats a client key for the Flutter client as an unknown variable', () => {
    const violations = violationsOf({ AYUMI_CLIENT_KEY_FLUTTER: `ck_flutter_${'3d'.repeat(16)}` })
    expect(violations.map((violation) => [violation.variable, violation.problem])).toEqual([
      ['AYUMI_CLIENT_KEY_FLUTTER', 'unknown'],
    ])
  })

  it('does not treat inherited properties of the environment object as variables', () => {
    const inherited = Object.create({ AYUMI_STORAGE: 'memory', AYUMI_UNKNOWN: '1' }) as Record<string, string>
    Object.assign(inherited, createTestEnvironment({ AYUMI_STORAGE: undefined }))
    const result = parseConfig(inherited)
    expect(result.ok ? [] : result.violations.map((violation) => violation.variable)).toEqual([
      'AYUMI_STORAGE',
    ])
  })

  it.each([
    ['AYUMI_ENV', ['Prod', 'p', '-prod', 'prod-', 'a'.repeat(17), 'pro_d', 'prod\n']],
    ['AYUMI_ENV_KIND', ['prod', 'PRODUCTION']],
    ['AYUMI_CLOUD', ['onprem', 'AWS']],
    ['AYUMI_REGION', ['ap northeast', 'a'.repeat(65), 'region;drop']],
    [
      'AYUMI_PUBLIC_URL',
      [
        'localhost:8787',
        'http://localhost:8787/',
        'https://ayumi.example.com/admin',
        'https://AYUMI.example.com',
        'https://ayumi.example.com:443',
        'https://user@ayumi.example.com',
        'https://*.example.com',
        'ftp://ayumi.example.com',
        'https://ayumi.example.com?x=1',
      ],
    ],
    ['AYUMI_HOST', ['local host', 'host/path', 'a'.repeat(254)]],
    ['PORT', ['-1', '65536', '80.5', '0x50', '08787', 'http', '1e3']],
    ['AYUMI_STORAGE', ['postgres', 'Memory']],
    ['AYUMI_EDGE', ['on', 'true', 'optional']],
    ['AYUMI_IDENTITY_VERIFICATION', ['off', 'optional']],
    ['AYUMI_CLIENT_ADDRESS_HEADER', ['x client', 'x:client', 'a'.repeat(65), 'x_client']],
    ['AYUMI_TRUSTED_PROXY_HOPS', ['6', '-1', '1.5', 'one']],
    [
      'AYUMI_ADMIN_ALLOWED_ADDRESSES',
      [
        '203.0.113.7',
        '203.0.113.7/24',
        '203.0.113.0/33',
        '2001:db8::1/64',
        '2001:db8::/129',
        '0.0.0.0/0,,::/0',
        '0.0.0.0/0,',
        '010.0.0.0/8',
        '::ffff:192.0.2.0/120',
        'any',
        '*',
      ],
    ],
    ['AYUMI_SECRETS_PROVIDER', ['vault', 'aws']],
    ['AYUMI_SECRETS_PREFIX', ['ayumi/prod', '/ayumi/prod/', '/ayumi//prod', '/ayumi/pr od', '/']],
    ['AYUMI_BOOTSTRAP_ADMIN_EMAIL', ['owner', 'owner@', 'a b@example.com']],
    ['AYUMI_RECOVERY_OWNER_EMAIL', ['owner', '@example.com']],
    ['AYUMI_MFA', ['off', 'on']],
    ['AYUMI_PUBLISH_APPROVAL', ['on', 'optional']],
    ['AYUMI_TIMEZONE', ['Tokyo/Asia', 'JST+9', 'Asia/Atlantis']],
    ['AYUMI_EVENT_RETENTION_DAYS', ['0', '3651', '30d', '1.5']],
    ['AYUMI_PROFILE_RETENTION_DAYS', ['29', '3651', 'year']],
    ['AYUMI_COUNTER_SHARDS', ['0', '17', 'four']],
    ['AYUMI_LIVE_FEED', ['true', 'ON', '1']],
    ['AYUMI_PII_KEYS', ['first name', 'a,,b', 'a,', '1st', '__proto__,ok', 'k'.repeat(65)]],
    ['AYUMI_PII_PLAIN_KEYS', ['a-b', 'constructor']],
    ['AYUMI_URL_QUERY_ALLOWLIST', ['a b', 'q,,page', 'q'.repeat(65)]],
    ['AYUMI_URL_PATH_REDACT', ['/orders/ *', '/a,,/b', `/${'p'.repeat(512)}`]],
    [
      'AYUMI_ALLOWED_ORIGINS',
      [
        '*',
        'https://*.example.com',
        'https://shop.example.com/',
        'https://shop.example.com/path',
        'shop.example.com',
        'https://Shop.example.com',
        'https://shop.example.com:443',
        'null',
        'https://shop.example.com,*',
        'https://shop.example.com,,https://www.example.org',
        'chrome-extension://abcdefghijklmnop',
      ],
    ],
    [
      'AYUMI_ASSET_ORIGINS',
      ['https://*.example.com', 'https://images.example.com/img', 'images.example.com'],
    ],
    [
      'AYUMI_LINK_SCHEMES',
      [
        'javascript',
        'data',
        'vbscript',
        'blob',
        'file',
        'about',
        'intent',
        'content',
        'filesystem',
        'view-source',
        'http',
        'https',
        'ws',
        'wss',
        'ftp',
        'mailto',
        'tel',
        'ExampleApp',
        'a',
        '1app',
        'app:',
        `a${'b'.repeat(32)}`,
        'exampleapp,javascript',
      ],
    ],
    ['AYUMI_ALLOW_HTTP_LINKS', ['1', 'yes', 'TRUE']],
    ['AYUMI_STATIC_DIR', ['/app/\u0000static', 'a'.repeat(1025)]],
    ['AYUMI_WEB_MANIFEST', ['/app/\nmanifest.json']],
    ['AYUMI_LOG_LEVEL', ['trace', 'INFO']],
    [
      'AYUMI_CLIENT_KEY_WEB',
      [TEST_CLIENT_KEYS.ios, 'ck_web_123', `ck_web_${'0A'.repeat(16)}`, `ck_web_${'0a'.repeat(17)}`],
    ],
    ['AYUMI_CLIENT_KEY_IOS', [TEST_CLIENT_KEYS.web]],
    ['AYUMI_CLIENT_KEY_ANDROID', [TEST_CLIENT_KEYS.ios, `ck_flutter_${'2c'.repeat(16)}`]],
  ])('rejects malformed values of %s without repeating them', (variable, values) => {
    for (const value of values) expectMalformed(variable, value)
  })

  it.each([
    ['AYUMI_SQLITE_PATH', 'sqlite', 'data\u0001.sqlite'],
    ['AYUMI_DYNAMODB_TABLE', 'dynamodb', 'table name'],
    ['AYUMI_FIRESTORE_DATABASE', 'firestore', 'data/base'],
    ['AYUMI_FIRESTORE_COLLECTION', 'firestore', 'a/b'],
    ['AYUMI_COSMOS_ENDPOINT', 'cosmosdb', 'http://account.documents.example.com/'],
    ['AYUMI_COSMOS_ENDPOINT', 'cosmosdb', 'https://account.documents.example.com/dbs'],
    ['AYUMI_COSMOS_ENDPOINT', 'cosmosdb', 'https://key@account.documents.example.com/'],
    ['AYUMI_COSMOS_DATABASE', 'cosmosdb', 'a b'],
    ['AYUMI_COSMOS_CONTAINER', 'cosmosdb', 'a?b'],
  ])('rejects a malformed %s', (variable, storage, value) => {
    const violations = violationsOf({
      AYUMI_STORAGE: storage,
      AYUMI_SQLITE_PATH: 'ayumi.sqlite',
      AYUMI_DYNAMODB_TABLE: 'ayumi',
      AYUMI_FIRESTORE_DATABASE: 'ayumi',
      AYUMI_COSMOS_ENDPOINT: 'https://account.documents.example.com/',
      AYUMI_COSMOS_DATABASE: 'ayumi',
      AYUMI_COSMOS_CONTAINER: 'documents',
      [variable]: value,
    })
    expect(violations.map((violation) => [violation.variable, violation.problem])).toEqual([
      [variable, 'malformed'],
    ])
  })

  it('rejects a value longer than 8192 characters', () => {
    expectMalformed(
      'AYUMI_URL_PATH_REDACT',
      Array.from({ length: 90 }, (_, n) => `/${String(n).padStart(100, 'p')}`).join(','),
    )
  })

  it('accepts lists with up to the documented number of entries and one more is malformed', () => {
    const origins = (count: number): string =>
      Array.from({ length: count }, (_, n) => `https://s${n}.example.com`).join(',')
    expect(createTestConfig({ AYUMI_ALLOWED_ORIGINS: origins(100) }).allowedOrigins).toHaveLength(100)
    expectMalformed('AYUMI_ALLOWED_ORIGINS', origins(101))
    expect(createTestConfig({ AYUMI_ASSET_ORIGINS: origins(50) }).assetOrigins).toHaveLength(50)
    expectMalformed('AYUMI_ASSET_ORIGINS', origins(51))
    const ranges = (count: number): string =>
      Array.from({ length: count }, (_, n) => `192.0.2.${n}/32`).join(',')
    expect(
      createTestConfig({ AYUMI_ADMIN_ALLOWED_ADDRESSES: ranges(50) }).adminAllowedAddresses,
    ).toHaveLength(50)
    expectMalformed('AYUMI_ADMIN_ALLOWED_ADDRESSES', ranges(51))
  })

  it('reads an empty list variable as an empty list, also where the default is not empty', () => {
    const config = createTestConfig({
      AYUMI_URL_QUERY_ALLOWLIST: '',
      AYUMI_ALLOWED_ORIGINS: '',
      AYUMI_LINK_SCHEMES: '',
      AYUMI_ADMIN_ALLOWED_ADDRESSES: '',
    })
    expect(config.adminAllowedAddresses).toEqual([])
    expect(config.urlQueryAllowlist).toEqual([])
    expect(config.allowedOrigins).toEqual([])
    expect(config.linkSchemes).toEqual([])
  })

  it('reads single sign-on and the password sign-in switch', () => {
    const config = createTestConfig({
      AYUMI_OIDC_ISSUER: 'https://id.example.com/tenant/',
      AYUMI_OIDC_CLIENT_ID: 'ayumi-console',
      AYUMI_OIDC_ALLOWED_DOMAINS: 'example.com, corp.example.org,example.com',
      AYUMI_PASSWORD_SIGN_IN: 'off',
    })
    expect(config.oidc).toEqual({
      issuer: 'https://id.example.com/tenant/',
      clientId: 'ayumi-console',
      allowedDomains: ['example.com', 'corp.example.org'],
    })
    expect(config.passwordSignIn).toBe(false)
    expect(describeConfig(config)).toMatchObject({ singleSignOn: true, passwordSignIn: false })
    expect(JSON.stringify(describeConfig(config))).not.toContain('id.example.com')
  })

  it.each([
    'https://ID.example.com',
    'https://id.example.com?tenant=1',
    'https://id.example.com#top',
    'https://user@id.example.com',
    'ftp://id.example.com',
    'https://id.example.com/a/../b',
    'id.example.com',
    `https://id.example.com/${'a'.repeat(240)}`,
  ])('refuses the issuer %s', (issuer) => {
    expect(violationsOf({ AYUMI_OIDC_ISSUER: issuer, AYUMI_OIDC_CLIENT_ID: 'ayumi' })).toEqual([
      expect.objectContaining({ variable: 'AYUMI_OIDC_ISSUER', problem: 'malformed' }),
    ])
  })

  it('refuses a malformed client id, domain list or switch and single sign-on settings that come alone', () => {
    const sso = { AYUMI_OIDC_ISSUER: 'https://id.example.com', AYUMI_OIDC_CLIENT_ID: 'ayumi' }
    expect(violationsOf({ ...sso, AYUMI_OIDC_CLIENT_ID: 'with space' })[0]).toMatchObject({
      variable: 'AYUMI_OIDC_CLIENT_ID',
      problem: 'malformed',
    })
    expect(violationsOf({ ...sso, AYUMI_OIDC_ALLOWED_DOMAINS: 'Example.com' })[0]).toMatchObject({
      variable: 'AYUMI_OIDC_ALLOWED_DOMAINS',
      problem: 'malformed',
    })
    const domains = Array.from({ length: 51 }, (_, index) => `d${String(index)}.example.com`).join(',')
    expect(violationsOf({ ...sso, AYUMI_OIDC_ALLOWED_DOMAINS: domains })).toHaveLength(1)
    expect(violationsOf({ AYUMI_PASSWORD_SIGN_IN: 'no' })[0]).toMatchObject({ problem: 'malformed' })
    expect(violationsOf({ AYUMI_OIDC_ISSUER: sso.AYUMI_OIDC_ISSUER })[0]).toMatchObject({
      variable: 'AYUMI_OIDC_ISSUER',
      problem: 'conflict',
    })
    expect(violationsOf({ AYUMI_OIDC_CLIENT_ID: 'ayumi' })[0]).toMatchObject({ problem: 'conflict' })
    expect(violationsOf({ AYUMI_OIDC_ALLOWED_DOMAINS: 'example.com' })[0]).toMatchObject({
      problem: 'conflict',
    })
  })

  it('treats empty optional scalars as unset', () => {
    const config = createTestConfig({
      AYUMI_REGION: '',
      AYUMI_MFA: '',
      AYUMI_BOOTSTRAP_ADMIN_EMAIL: '',
      PORT: '',
    })
    expect(config).toMatchObject({ region: null, mfa: 'required', bootstrapAdminEmail: null, port: 8787 })
  })

  it('listens on every interface by default outside a local environment', () => {
    expect(createTestConfig(CLOUD_ENVIRONMENT).host).toBe('0.0.0.0')
    expect(createTestConfig().host).toBe('127.0.0.1')
  })

  it('derives the manifest path from the static directory unless one is named', () => {
    expect(createTestConfig({ AYUMI_STATIC_DIR: '/app/static' }).webManifestPath).toBe(
      '/app/static/ayumi-manifest.json',
    )
    expect(createTestConfig({ AYUMI_WEB_MANIFEST: '/var/task/ayumi-manifest.json' })).toMatchObject({
      staticDir: null,
      webManifestPath: '/var/task/ayumi-manifest.json',
    })
  })

  it.each([
    ['http://localhost:8787', 'local', true, true],
    ['http://127.0.0.1:8787', 'local', true, true],
    ['http://[::1]:8787', 'local', true, true],
    ['http://localhost:8787', 'aws', true, false],
    ['https://localhost.example.com', 'local', false, false],
    ['http://192.168.1.20:8787', 'local', false, false],
    ['http://127.0.0.2:8787', 'local', false, false],
  ])('for %s on %s: loopback %s, local relaxations %s', (publicUrl, cloud, loopback, localRelaxations) => {
    expect(createTestConfig({ AYUMI_PUBLIC_URL: publicUrl, AYUMI_CLOUD: cloud })).toMatchObject({
      loopback,
      localRelaxations,
    })
  })

  it('returns a deeply frozen object', () => {
    const config = createTestConfig()
    expect(Object.isFrozen(config)).toBe(true)
    expect(Object.isFrozen(config.allowedOrigins)).toBe(true)
    expect(Object.isFrozen(config.clientKeys)).toBe(true)
    expect(Object.isFrozen(config.storage)).toBe(true)
    expect(() => {
      ;(config.allowedOrigins as string[]).push('https://evil.example.com')
    }).toThrow(TypeError)
  })

  it('keeps every secret out of the printable forms of the configuration', () => {
    const hash = testPasswordHash()
    const variables = createTestEnvironment({
      AYUMI_EDGE_SECRET: testSecret(9),
      AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH: hash,
      AYUMI_RECOVERY_PASSWORD_HASH: testPasswordHash('C'),
    })
    const config = loadConfig(variables)
    const printed = [
      JSON.stringify(config),
      inspect(config, { depth: 10, showHidden: true }),
      JSON.stringify(describeConfig(config)),
    ]
    for (const name of [
      'AYUMI_MASTER_SECRET',
      'AYUMI_TOKEN_SECRET',
      'AYUMI_IDENTITY_SECRET',
      'AYUMI_EDGE_SECRET',
      'AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH',
      'AYUMI_RECOVERY_PASSWORD_HASH',
    ]) {
      const value = variables[name] ?? 'missing'
      for (const text of printed) expect(text).not.toContain(value)
    }
    expect(environmentSecretValues(config)).toEqual({
      master: variables.AYUMI_MASTER_SECRET,
      token: variables.AYUMI_TOKEN_SECRET,
      identity: variables.AYUMI_IDENTITY_SECRET,
      edge: variables.AYUMI_EDGE_SECRET,
      bootstrapPasswordHash: variables.AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH,
      recoveryPasswordHash: variables.AYUMI_RECOVERY_PASSWORD_HASH,
    })
  })

  it('describes the configuration without addresses, keys or origins', () => {
    const config = createTestConfig({
      AYUMI_BOOTSTRAP_ADMIN_EMAIL: 'owner@example.com',
      AYUMI_ADMIN_ALLOWED_ADDRESSES: '203.0.113.0/24,2001:db8::/32',
    })
    const text = JSON.stringify(describeConfig(config))
    expect(text).toContain(API_VERSION)
    expect(text).not.toContain('203.0.113.0')
    expect(text).not.toContain('2001:db8')
    expect(describeConfig(config)).toMatchObject({ adminAllowedAddressCount: 2 })
    expect(text).not.toContain('owner@example.com')
    expect(text).not.toContain(TEST_CLIENT_KEYS.web)
    expect(text).not.toContain('shop.example.com')
    expect(describeConfig(config)).toMatchObject({
      platforms: 'android,ios,web',
      allowedOriginCount: 2,
    })
  })

  it('refuses secret variables next to the secret store provider', () => {
    const violations = violationsOf({
      AYUMI_SECRETS_PROVIDER: 'aws-ssm',
      AYUMI_SECRETS_PREFIX: '/ayumi/prod',
    })
    expect(violations.map((violation) => [violation.variable, violation.problem])).toEqual([
      ['AYUMI_MASTER_SECRET', 'conflict'],
      ['AYUMI_TOKEN_SECRET', 'conflict'],
      ['AYUMI_IDENTITY_SECRET', 'conflict'],
    ])
  })

  it('requires the parameter prefix with the secret store provider', () => {
    const violations = violationsOf({
      AYUMI_SECRETS_PROVIDER: 'aws-ssm',
      AYUMI_MASTER_SECRET: undefined,
      AYUMI_TOKEN_SECRET: undefined,
      AYUMI_IDENTITY_SECRET: undefined,
    })
    expect(violations.map((violation) => [violation.variable, violation.problem])).toEqual([
      ['AYUMI_SECRETS_PREFIX', 'missing'],
    ])
  })

  it('throws one error that names every violation and no value', () => {
    let thrown: unknown
    try {
      loadConfig(
        createTestEnvironment({ AYUMI_ENV: 'Not Valid', AYUMI_MFA: 'sometimes', AYUMI_EXTRA: 'surprise' }),
      )
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(ConfigError)
    const error = thrown as ConfigError
    expect(error.violations.map((violation) => violation.variable)).toEqual([
      'AYUMI_EXTRA',
      'AYUMI_ENV',
      'AYUMI_MFA',
    ])
    expect(error.message).toContain('AYUMI_ENV has a value that is not accepted')
    expect(error.message).not.toContain('Not Valid')
    expect(error.message).not.toContain('sometimes')
    expect(error.message).not.toContain('surprise')
  })
})

describe('startupViolations', () => {
  const secrets: SecretValues = TEST_SECRET_VALUES

  function check(
    overrides: Record<string, string | undefined>,
    values: SecretValues = secrets,
  ): [string, string][] {
    return startupViolations(createTestConfig(overrides), values).map((violation) => [
      violation.variable,
      violation.problem,
    ])
  }

  it('accepts the local test environment', () => {
    expect(check({})).toEqual([])
  })

  it('accepts a complete cloud environment', () => {
    expect(
      check(
        { ...CLOUD_ENVIRONMENT, AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'x-client-address' },
        { ...secrets, edge: `${testSecret(7)},${testSecret(8)}`, token: `${testSecret(2)},${testSecret(6)}` },
      ),
    ).toEqual([])
  })

  it('requires admin address ranges in an environment of the kind production, also under the local relaxations', () => {
    expect(check({ AYUMI_ENV_KIND: 'production' })).toEqual([['AYUMI_ADMIN_ALLOWED_ADDRESSES', 'missing']])
    expect(check({ AYUMI_ENV_KIND: 'production', AYUMI_ADMIN_ALLOWED_ADDRESSES: '' })).toEqual([
      ['AYUMI_ADMIN_ALLOWED_ADDRESSES', 'missing'],
    ])
    expect(check({ AYUMI_ENV_KIND: 'production', AYUMI_ADMIN_ALLOWED_ADDRESSES: '0.0.0.0/0,::/0' })).toEqual(
      [],
    )
    expect(check({ AYUMI_ENV_KIND: 'production', AYUMI_ADMIN_ALLOWED_ADDRESSES: '203.0.113.0/24' })).toEqual(
      [],
    )
    const cloud = { ...CLOUD_ENVIRONMENT, AYUMI_ENV_KIND: 'production' }
    expect(check(cloud)).toEqual([['AYUMI_ADMIN_ALLOWED_ADDRESSES', 'missing']])
  })

  it.each(['staging', 'test', 'development'])(
    'leaves the admin address ranges optional for the kind %s',
    (kind) => {
      expect(check({ AYUMI_ENV_KIND: kind })).toEqual([])
      expect(check({ ...CLOUD_ENVIRONMENT, AYUMI_ENV_KIND: kind })).toEqual([])
    },
  )

  it('requires the master and the token secret', () => {
    expect(check({}, { identity: secrets.identity })).toEqual([
      ['AYUMI_MASTER_SECRET', 'missing'],
      ['AYUMI_TOKEN_SECRET', 'missing'],
    ])
  })

  it('requires an identity secret only while identity verification is required', () => {
    const { master, token } = secrets
    expect(check({}, { master, token })).toEqual([['AYUMI_IDENTITY_SECRET', 'missing']])
    expect(check({ AYUMI_IDENTITY_VERIFICATION: 'unverified' }, { master, token })).toEqual([])
  })

  it('requires an edge secret and a client-address header while the edge is required', () => {
    expect(check({ AYUMI_EDGE: 'required' })).toEqual([
      ['AYUMI_EDGE_SECRET', 'missing'],
      ['AYUMI_CLIENT_ADDRESS_HEADER', 'missing'],
    ])
    expect(check({ AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'x-client-address' })).toEqual([
      ['AYUMI_EDGE_SECRET', 'missing'],
    ])
    expect(check({ AYUMI_EDGE: 'required' }, { ...secrets, edge: testSecret(7) })).toEqual([
      ['AYUMI_CLIENT_ADDRESS_HEADER', 'missing'],
    ])
  })

  it.each(['master', 'token', 'identity', 'edge'] as const)(
    'refuses a %s secret of fewer than 32 bytes',
    (name) => {
      expect(check({}, { ...secrets, [name]: testSecret(1, 31) })).toEqual([
        [`AYUMI_${name.toUpperCase()}_SECRET`, 'weak_secret'],
      ])
      expect(check({}, { ...secrets, [name]: testSecret(1, 32) })).toEqual([])
      expect(check({}, { ...secrets, [name]: testSecret(1, 64) })).toEqual([])
    },
  )

  it.each(['token', 'identity', 'edge'] as const)('checks both parts of a rotating %s secret', (name) => {
    const variable = `AYUMI_${name.toUpperCase()}_SECRET`
    expect(check({}, { ...secrets, [name]: `${testSecret(1)},${testSecret(2)}` })).toEqual([])
    expect(check({}, { ...secrets, [name]: `${testSecret(1)},${testSecret(2, 16)}` })).toEqual([
      [variable, 'weak_secret'],
    ])
    expect(check({}, { ...secrets, [name]: `${testSecret(1, 8)},${testSecret(2)}` })).toEqual([
      [variable, 'weak_secret'],
    ])
    expect(check({}, { ...secrets, [name]: `${testSecret(1)},` })).toEqual([[variable, 'malformed']])
    expect(check({}, { ...secrets, [name]: `${testSecret(1)},${testSecret(2)},${testSecret(3)}` })).toEqual([
      [variable, 'malformed'],
    ])
  })

  it('does not accept a second master secret', () => {
    expect(check({}, { ...secrets, master: `${testSecret(1)},${testSecret(2)}` })).toEqual([
      ['AYUMI_MASTER_SECRET', 'malformed'],
    ])
  })

  it.each([
    ['base64url', Buffer.alloc(32, 0xfb).toString('base64url')],
    ['missing padding', testSecret(1, 32).replace(/=+$/, '')],
    ['white space', ` ${testSecret(1)}`],
    ['plain text', 'correct horse battery staple correct horse'],
    ['more than 1024 characters', testSecret(1, 1200)],
  ])('refuses a secret in %s', (_label, value) => {
    const violations = startupViolations(createTestConfig(), { ...secrets, master: value })
    expect(violations.map((violation) => [violation.variable, violation.problem])).toEqual([
      ['AYUMI_MASTER_SECRET', 'malformed'],
    ])
    expect(JSON.stringify(violations)).not.toContain(value.trim())
  })

  it('checks the format of the password hashes and requires one with each address', () => {
    const hash = testPasswordHash()
    expect(check({ AYUMI_BOOTSTRAP_ADMIN_EMAIL: 'owner@example.com' })).toEqual([
      ['AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH', 'missing'],
    ])
    expect(check({ AYUMI_RECOVERY_OWNER_EMAIL: 'owner@example.com' })).toEqual([
      ['AYUMI_RECOVERY_PASSWORD_HASH', 'missing'],
    ])
    expect(
      check(
        { AYUMI_BOOTSTRAP_ADMIN_EMAIL: 'owner@example.com', AYUMI_RECOVERY_OWNER_EMAIL: 'owner@example.com' },
        { ...secrets, bootstrapPasswordHash: hash, recoveryPasswordHash: hash },
      ),
    ).toEqual([])
    expect(check({}, { ...secrets, bootstrapPasswordHash: hash })).toEqual([])
    expect(
      check(
        {},
        {
          ...secrets,
          bootstrapPasswordHash: 'plain-password',
          recoveryPasswordHash: hash.replace('17', '10'),
        },
      ),
    ).toEqual([
      ['AYUMI_BOOTSTRAP_ADMIN_PASSWORD_HASH', 'malformed'],
      ['AYUMI_RECOVERY_PASSWORD_HASH', 'malformed'],
    ])
  })

  it.each([
    ['a public URL without TLS', { AYUMI_PUBLIC_URL: 'http://ayumi.example.com' }, 'AYUMI_PUBLIC_URL'],
    [
      'an allowed origin without TLS',
      { AYUMI_ALLOWED_ORIGINS: 'https://a.example.com,http://b.example.com' },
      'AYUMI_ALLOWED_ORIGINS',
    ],
    [
      'an asset origin without TLS',
      { AYUMI_ASSET_ORIGINS: 'http://images.example.com' },
      'AYUMI_ASSET_ORIGINS',
    ],
    ['http links', { AYUMI_ALLOW_HTTP_LINKS: 'true' }, 'AYUMI_ALLOW_HTTP_LINKS'],
    ['memory storage', { AYUMI_STORAGE: 'memory' }, 'AYUMI_STORAGE'],
    ['sqlite storage', { AYUMI_STORAGE: 'sqlite', AYUMI_SQLITE_PATH: '/data/ayumi.sqlite' }, 'AYUMI_STORAGE'],
  ])('refuses %s in a cloud', (_label, overrides, variable) => {
    expect(check({ ...CLOUD_ENVIRONMENT, ...overrides })).toEqual([[variable, 'insecure']])
  })

  it('applies the local relaxations only on a loopback address of a local environment', () => {
    const relaxed = {
      AYUMI_ALLOWED_ORIGINS: 'http://localhost:3000',
      AYUMI_ASSET_ORIGINS: 'http://localhost:9000',
      AYUMI_ALLOW_HTTP_LINKS: 'true',
      AYUMI_STORAGE: 'memory',
    }
    expect(check({ ...relaxed, AYUMI_PUBLIC_URL: 'http://127.0.0.1:8787' })).toEqual([])
    expect(check({ ...relaxed, AYUMI_PUBLIC_URL: 'http://192.168.1.20:8787' })).toEqual([
      ['AYUMI_PUBLIC_URL', 'insecure'],
      ['AYUMI_ALLOWED_ORIGINS', 'insecure'],
      ['AYUMI_ASSET_ORIGINS', 'insecure'],
      ['AYUMI_ALLOW_HTTP_LINKS', 'insecure'],
      ['AYUMI_STORAGE', 'insecure'],
    ])
    expect(check({ ...relaxed, AYUMI_CLOUD: 'azure' }).map(([variable]) => variable)).toEqual([
      'AYUMI_PUBLIC_URL',
      'AYUMI_ALLOWED_ORIGINS',
      'AYUMI_ASSET_ORIGINS',
      'AYUMI_ALLOW_HTTP_LINKS',
      'AYUMI_STORAGE',
    ])
  })

  it('requires the issuer, the client id and the client secret of single sign-on together', () => {
    const sso = { AYUMI_OIDC_ISSUER: 'https://id.example.com', AYUMI_OIDC_CLIENT_ID: 'ayumi-console' }
    const withSecret = { ...secrets, oidcClientSecret: 'client-secret-0123' }
    expect(check(sso, withSecret)).toEqual([])
    expect(check(sso)).toEqual([['AYUMI_OIDC_CLIENT_SECRET', 'missing']])
    expect(check({}, withSecret)).toEqual([['AYUMI_OIDC_CLIENT_SECRET', 'conflict']])
    expect(check(sso, { ...secrets, oidcClientSecret: 'with space' })).toEqual([
      ['AYUMI_OIDC_CLIENT_SECRET', 'malformed'],
    ])
    expect(check(sso, { ...secrets, oidcClientSecret: 'x'.repeat(513) })).toEqual([
      ['AYUMI_OIDC_CLIENT_SECRET', 'malformed'],
    ])
    expect(check({ ...sso, AYUMI_PASSWORD_SIGN_IN: 'off' }, withSecret)).toEqual([])
    expect(check({ AYUMI_PASSWORD_SIGN_IN: 'off' })).toEqual([['AYUMI_PASSWORD_SIGN_IN', 'conflict']])
  })

  it('accepts an http issuer only on a loopback host under the local relaxations', () => {
    const withSecret = { ...secrets, oidcClientSecret: 'client-secret-0123' }
    const local = { AYUMI_OIDC_ISSUER: 'http://127.0.0.1:9100', AYUMI_OIDC_CLIENT_ID: 'ayumi' }
    expect(check(local, withSecret)).toEqual([])
    expect(check({ ...local, AYUMI_OIDC_ISSUER: 'http://id.example.com' }, withSecret)).toEqual([
      ['AYUMI_OIDC_ISSUER', 'insecure'],
    ])
    expect(check({ ...CLOUD_ENVIRONMENT, ...local }, withSecret)).toEqual([['AYUMI_OIDC_ISSUER', 'insecure']])
    expect(
      check(
        { ...CLOUD_ENVIRONMENT, ...local, AYUMI_OIDC_ISSUER: 'https://id.example.com/tenant/v2.0' },
        withSecret,
      ),
    ).toEqual([])
  })

  it('allows sqlite in a local environment that is not on a loopback address', () => {
    expect(
      check({
        AYUMI_PUBLIC_URL: 'https://ayumi.example.com',
        AYUMI_ALLOWED_ORIGINS: '',
        AYUMI_STORAGE: 'sqlite',
        AYUMI_SQLITE_PATH: '/data/ayumi.sqlite',
      }),
    ).toEqual([])
  })

  it('returns the parse violations or the start-up violations of an environment', () => {
    expect(
      environmentViolations(createTestEnvironment({ AYUMI_ENV: undefined }), environmentSecretValues),
    ).toEqual([{ variable: 'AYUMI_ENV', problem: 'missing', message: 'is required' }])
    expect(
      environmentViolations(
        createTestEnvironment({ AYUMI_MASTER_SECRET: testSecret(1, 16), AYUMI_EDGE: 'required' }),
        environmentSecretValues,
      ).map((violation) => violation.variable),
    ).toEqual(['AYUMI_EDGE_SECRET', 'AYUMI_CLIENT_ADDRESS_HEADER', 'AYUMI_MASTER_SECRET'])
    expect(environmentViolations(createTestEnvironment(), environmentSecretValues)).toEqual([])
  })
})

describe('object storage settings', () => {
  it('has no object store and a total of 100 MiB by default', () => {
    const config = createTestConfig()
    expect(config.objectStorage).toEqual({ kind: 'none' })
    expect(config.imageTotalBytes).toBe(100 * 1_048_576)
  })

  it('reads the location of each object store', () => {
    expect(createTestConfig({ AYUMI_OBJECT_STORAGE: 'memory' }).objectStorage).toEqual({ kind: 'memory' })
    expect(
      createTestConfig({ AYUMI_OBJECT_STORAGE: 'directory', AYUMI_OBJECT_DIR: './environments/dev/objects' })
        .objectStorage,
    ).toEqual({ kind: 'directory', path: './environments/dev/objects' })
    expect(
      createTestConfig({ AYUMI_OBJECT_STORAGE: 's3', AYUMI_S3_BUCKET: 'ayumi-prod-uploads-1a2b' })
        .objectStorage,
    ).toEqual({ kind: 's3', bucket: 'ayumi-prod-uploads-1a2b' })
    expect(
      createTestConfig({ AYUMI_OBJECT_STORAGE: 'gcs', AYUMI_GCS_BUCKET: 'ayumi-prod-uploads-1a2b' })
        .objectStorage,
    ).toEqual({ kind: 'gcs', bucket: 'ayumi-prod-uploads-1a2b' })
    expect(
      createTestConfig({
        AYUMI_OBJECT_STORAGE: 'azure-blob',
        AYUMI_BLOB_ENDPOINT: 'https://ayumiprod1a2b.blob.example.net/',
        AYUMI_BLOB_CONTAINER: 'uploads',
      }).objectStorage,
    ).toEqual({
      kind: 'azure-blob',
      endpoint: 'https://ayumiprod1a2b.blob.example.net/',
      container: 'uploads',
    })
  })

  it.each([
    ['directory', 'AYUMI_OBJECT_DIR'],
    ['s3', 'AYUMI_S3_BUCKET'],
    ['gcs', 'AYUMI_GCS_BUCKET'],
    ['azure-blob', 'AYUMI_BLOB_ENDPOINT'],
    ['azure-blob', 'AYUMI_BLOB_CONTAINER'],
  ])('requires the location of the %s object store: %s', (kind, variable) => {
    expect(violationsOf({ AYUMI_OBJECT_STORAGE: kind })).toContainEqual(
      expect.objectContaining({ variable, problem: 'missing' }),
    )
  })

  it('accepts the blob endpoint with and without the final slash only', () => {
    const base = { AYUMI_OBJECT_STORAGE: 'azure-blob', AYUMI_BLOB_CONTAINER: 'uploads' }
    for (const endpoint of ['https://account.blob.example.net', 'https://account.blob.example.net/']) {
      expect(violationsOf({ ...base, AYUMI_BLOB_ENDPOINT: endpoint })).toEqual([])
    }
    for (const endpoint of [
      'https://account.blob.example.net/uploads',
      'https://account.blob.example.net/?sv=1',
      'https://account.blob.example.net/#x',
      'http://account.blob.example.net/',
    ]) {
      expect(violationsOf({ ...base, AYUMI_BLOB_ENDPOINT: endpoint })).toEqual([
        expect.objectContaining({ variable: 'AYUMI_BLOB_ENDPOINT', problem: 'malformed' }),
      ])
    }
  })

  it('accepts a total from 0 to 1000 MiB', () => {
    expect(createTestConfig({ AYUMI_IMAGE_TOTAL_MB: '0' }).imageTotalBytes).toBe(0)
    expect(createTestConfig({ AYUMI_IMAGE_TOTAL_MB: '1000' }).imageTotalBytes).toBe(1000 * 1_048_576)
    expectMalformed('AYUMI_IMAGE_TOTAL_MB', '1001')
    expectMalformed('AYUMI_IMAGE_TOTAL_MB', '-1')
    expectMalformed('AYUMI_OBJECT_STORAGE', 'ftp')
    expect(violationsOf({ AYUMI_OBJECT_STORAGE: 's3', AYUMI_S3_BUCKET: 'Upper_Case' })).toEqual([
      expect.objectContaining({ variable: 'AYUMI_S3_BUCKET', problem: 'malformed' }),
    ])
  })

  it('refuses a memory object store outside the local relaxations and a directory in a cloud', () => {
    const cloud = { ...CLOUD_ENVIRONMENT }
    const kinds = (overrides: Record<string, string>): [string, string][] =>
      startupViolations(createTestConfig({ ...cloud, ...overrides }), TEST_SECRET_VALUES)
        .filter((violation) => violation.variable === 'AYUMI_OBJECT_STORAGE')
        .map((violation) => [violation.variable, violation.problem])
    expect(kinds({ AYUMI_OBJECT_STORAGE: 'memory' })).toEqual([['AYUMI_OBJECT_STORAGE', 'insecure']])
    expect(kinds({ AYUMI_OBJECT_STORAGE: 'directory', AYUMI_OBJECT_DIR: '/data/objects' })).toEqual([
      ['AYUMI_OBJECT_STORAGE', 'insecure'],
    ])
    expect(kinds({ AYUMI_OBJECT_STORAGE: 'gcs', AYUMI_GCS_BUCKET: 'ayumi-uploads' })).toEqual([])
    const local = startupViolations(createTestConfig({ AYUMI_OBJECT_STORAGE: 'memory' }), TEST_SECRET_VALUES)
    expect(local).toEqual([])
  })
})

describe('web client manifest', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ayumi-api-manifest-'))
  const integrity = `sha384-${'A'.repeat(64)}`
  const manifest = {
    current: '1.2.0',
    files: {
      '1.1.0': { file: 'ayumi-1.1.0.js', integrity, bytes: 20_000, gzipBytes: 7_000 },
      '1.2.0': { file: 'ayumi-1.2.0.js', integrity, bytes: 21_000, gzipBytes: 7_500 },
    },
  }

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  function write(name: string, content: string): string {
    const path = join(directory, name)
    writeFileSync(path, content)
    return path
  }

  it('answers null when no manifest is configured', async () => {
    expect(await loadWebManifest(createTestConfig())).toBeNull()
  })

  it('reads the manifest named by the variable', async () => {
    const path = write('named.json', JSON.stringify(manifest))
    expect(await loadWebManifest(createTestConfig({ AYUMI_WEB_MANIFEST: path }))).toEqual(manifest)
  })

  it('reads the manifest of the static directory', async () => {
    write('ayumi-manifest.json', JSON.stringify(manifest))
    const loaded = await loadWebManifest(createTestConfig({ AYUMI_STATIC_DIR: directory }))
    expect(loaded?.current).toBe('1.2.0')
    expect(Object.getPrototypeOf(loaded?.files)).toBeNull()
  })

  it.each([
    ['a missing file', undefined],
    ['text that is not JSON', '{"current":'],
    ['a manifest whose current release is not recorded', JSON.stringify({ ...manifest, current: '9.9.9' })],
    [
      'a release whose file is not named after its version',
      JSON.stringify({
        current: '1.2.0',
        files: { '1.2.0': { ...manifest.files['1.2.0'], file: 'other.js' } },
      }),
    ],
    ['an unknown field', JSON.stringify({ ...manifest, extra: true })],
    ['a file larger than 1 MiB', JSON.stringify({ ...manifest, padding: 'x'.repeat(1_048_576) })],
  ])('refuses %s', async (label, content) => {
    const path =
      content === undefined ? join(directory, 'absent.json') : write(`bad-${label.length}.json`, content)
    const error: unknown = await loadWebManifest(createTestConfig({ AYUMI_WEB_MANIFEST: path })).catch(
      (thrown: unknown) => thrown,
    )
    expect(error).toBeInstanceOf(ConfigError)
    expect((error as ConfigError).violations[0]?.variable).toBe('AYUMI_WEB_MANIFEST')
    expect((error as ConfigError).message).not.toContain(directory)
  })

  it('refuses a directory', async () => {
    await expect(loadWebManifest(createTestConfig({ AYUMI_WEB_MANIFEST: directory }))).rejects.toBeInstanceOf(
      ConfigError,
    )
  })

  it('calls a named manifest that does not exist missing, not malformed', async () => {
    const path = join(directory, 'absent.json')
    const error: unknown = await loadWebManifest(createTestConfig({ AYUMI_WEB_MANIFEST: path })).catch(
      (thrown: unknown) => thrown,
    )
    expect((error as ConfigError).violations).toEqual([
      { variable: 'AYUMI_WEB_MANIFEST', problem: 'missing', message: 'names a file that does not exist' },
    ])
  })

  it('names the static directory when it holds no manifest', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'ayumi-api-no-manifest-'))
    try {
      const error: unknown = await loadWebManifest(createTestConfig({ AYUMI_STATIC_DIR: empty })).catch(
        (thrown: unknown) => thrown,
      )
      expect((error as ConfigError).violations).toEqual([
        {
          variable: 'AYUMI_STATIC_DIR',
          problem: 'missing',
          message: 'names a directory without ayumi-manifest.json, the release manifest of the web client',
        },
      ])
      expect((error as ConfigError).message).not.toContain(empty)
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })

  it('keeps calling a manifest that exists and cannot be parsed malformed', async () => {
    const path = write('broken.json', '{')
    const error: unknown = await loadWebManifest(createTestConfig({ AYUMI_WEB_MANIFEST: path })).catch(
      (thrown: unknown) => thrown,
    )
    expect((error as ConfigError).violations[0]?.problem).toBe('malformed')
  })

  it('parses manifest text', () => {
    expect(parseWebManifest(JSON.stringify(manifest)).files['1.1.0']?.bytes).toBe(20_000)
    expect(() => parseWebManifest('[]')).toThrow(ConfigError)
  })
})

describe('push settings', () => {
  const AUDIENCE =
    '//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/ayumi-pool/providers/ayumi-aws'
  const SERVICE_ACCOUNT = 'ayumi-push@example-project.iam.gserviceaccount.com'
  const problems = (overrides: Record<string, string | undefined>): string[][] =>
    violationsOf(overrides).map((violation) => [violation.variable, violation.problem])

  it('stays off without a project and refuses its other variables', () => {
    const result = parseConfig(createTestEnvironment())
    expect(result.ok && result.config.push).toBeNull()
    expect(problems({ AYUMI_PUSH_CREDENTIALS: 'gcp' })).toEqual([['AYUMI_PUSH_CREDENTIALS', 'conflict']])
  })

  it('reads the defaults for gcp', () => {
    const result = parseConfig(
      createTestEnvironment({ AYUMI_PUSH_FCM_PROJECT_ID: 'example-push', AYUMI_PUSH_CREDENTIALS: 'gcp' }),
    )
    expect(result.ok && result.config.push).toEqual({
      projectId: 'example-push',
      credentials: 'gcp',
      wifAudience: null,
      wifServiceAccount: null,
      azureTokenAudience: null,
      maxDevices: 200_000,
      dailyLimit: 50_000,
      tickMinutes: 1,
      concurrency: 20,
      fcmOrigin: 'https://fcm.googleapis.com',
      stsOrigin: 'https://sts.googleapis.com',
      iamOrigin: 'https://iamcredentials.googleapis.com',
    })
  })

  it('needs the federation settings for aws and azure', () => {
    const base = { AYUMI_PUSH_FCM_PROJECT_ID: 'example-push' }
    expect(problems({ ...base })).toEqual([['AYUMI_PUSH_CREDENTIALS', 'missing']])
    expect(problems({ ...base, AYUMI_PUSH_CREDENTIALS: 'aws' })).toEqual([
      ['AYUMI_PUSH_WIF_AUDIENCE', 'missing'],
    ])
    expect(problems({ ...base, AYUMI_PUSH_CREDENTIALS: 'azure', AYUMI_PUSH_WIF_AUDIENCE: AUDIENCE })).toEqual(
      [['AYUMI_PUSH_AZURE_TOKEN_AUDIENCE', 'missing']],
    )
    expect(
      problems({ ...base, AYUMI_PUSH_CREDENTIALS: 'gcp', AYUMI_PUSH_WIF_SERVICE_ACCOUNT: SERVICE_ACCOUNT }),
    ).toEqual([['AYUMI_PUSH_WIF_SERVICE_ACCOUNT', 'conflict']])
    expect(
      problems({
        ...base,
        AYUMI_PUSH_CREDENTIALS: 'aws',
        AYUMI_PUSH_WIF_AUDIENCE: AUDIENCE,
        AYUMI_PUSH_AZURE_TOKEN_AUDIENCE: 'api://ayumi-push',
      }),
    ).toEqual([['AYUMI_PUSH_AZURE_TOKEN_AUDIENCE', 'conflict']])
  })

  it('refuses a key file, a cloud mismatch and malformed values', () => {
    const base = { AYUMI_PUSH_FCM_PROJECT_ID: 'example-push', AYUMI_PUSH_CREDENTIALS: 'gcp' }
    expect(problems({ ...base, GOOGLE_APPLICATION_CREDENTIALS: '/keys/example.json' })).toEqual([
      ['GOOGLE_APPLICATION_CREDENTIALS', 'conflict'],
    ])
    expect(problems({ ...base, AYUMI_CLOUD: 'aws' })).toContainEqual(['AYUMI_PUSH_CREDENTIALS', 'conflict'])
    expect(problems({ ...base, AYUMI_PUSH_FCM_PROJECT_ID: 'Example_Project' })).toEqual([
      ['AYUMI_PUSH_FCM_PROJECT_ID', 'malformed'],
    ])
    expect(problems({ ...base, AYUMI_PUSH_DAILY_LIMIT: '1000001' })).toEqual([
      ['AYUMI_PUSH_DAILY_LIMIT', 'malformed'],
    ])
    expect(problems({ ...base, AYUMI_PUSH_TICK_MINUTES: '16' })).toEqual([
      ['AYUMI_PUSH_TICK_MINUTES', 'malformed'],
    ])
    expect(
      problems({ ...base, AYUMI_PUSH_CREDENTIALS: 'aws', AYUMI_PUSH_WIF_AUDIENCE: '//iam.googleapis.com/x' }),
    ).toContainEqual(['AYUMI_PUSH_WIF_AUDIENCE', 'malformed'])
  })

  it('allows another origin only on a loopback host of a local environment', () => {
    const base = { AYUMI_PUSH_FCM_PROJECT_ID: 'example-push', AYUMI_PUSH_CREDENTIALS: 'gcp' }
    const local = parseConfig(
      createTestEnvironment({ ...base, AYUMI_PUSH_FCM_ORIGIN: 'http://127.0.0.1:4100' }),
    )
    expect(local.ok && local.config.push?.fcmOrigin).toBe('http://127.0.0.1:4100')
    expect(problems({ ...base, AYUMI_PUSH_FCM_ORIGIN: 'https://push.example.com' })).toEqual([
      ['AYUMI_PUSH_FCM_ORIGIN', 'insecure'],
    ])
  })
})

describe('subscriber email configuration', () => {
  const base = { AYUMI_EMAIL_FROM: 'news@example.org', AYUMI_EMAIL_MONTHLY_LIMIT: '100' }
  it('requires an explicit cap, a single sender and a fixed transport for the cloud', () => {
    expect(violationsOf({ AYUMI_EMAIL_FROM: 'one@example.org' })).toContainEqual(
      expect.objectContaining({ variable: 'AYUMI_EMAIL_MONTHLY_LIMIT' }),
    )
    expect(violationsOf({ ...base, AYUMI_EMAIL_FROM: 'a@example.org,b@example.org' })).toContainEqual(
      expect.objectContaining({ variable: 'AYUMI_EMAIL_FROM' }),
    )
    expect(violationsOf({ ...base, AYUMI_EMAIL_SMTP_HOST: 'relay.example.org' })).toContainEqual(
      expect.objectContaining({ variable: 'AYUMI_EMAIL_SMTP_HOST' }),
    )
    expect(
      violationsOf({
        ...base,
        ...CLOUD_ENVIRONMENT,
        AYUMI_EMAIL_SMTP_HOST: 'relay.example.org',
        AYUMI_EMAIL_SMTP_PORT: '25',
      }),
    ).toContainEqual(expect.objectContaining({ variable: 'AYUMI_EMAIL_SMTP_PORT' }))
    expect(
      violationsOf({ ...base, AYUMI_CLOUD: 'azure', AYUMI_EMAIL_AZURE_ENDPOINT: 'https://mail.example.org' }),
    ).toContainEqual(expect.objectContaining({ variable: 'AYUMI_EMAIL_AZURE_ENDPOINT' }))
  })
})
