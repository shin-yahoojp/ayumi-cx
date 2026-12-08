import { loadConfig } from '../../src/kernel/config/config.js'
import type { Config, EnvironmentVariables } from '../../src/kernel/config/config.js'
import type { SecretValues } from '../../src/kernel/ports/secrets.js'

export function testSecret(fill: number, bytes = 32): string {
  return Buffer.alloc(bytes, fill).toString('base64')
}

export function testPasswordHash(fill = 'B'): string {
  return `scrypt.17.8.1.${'A'.repeat(22)}.${fill.repeat(42)}A`
}

export const TEST_CLIENT_KEYS = {
  web: `ck_web_${'0a'.repeat(16)}`,
  ios: `ck_ios_${'1b'.repeat(16)}`,
  android: `ck_android_${'2c'.repeat(16)}`,
} as const

export const TEST_PUBLIC_URL = 'http://localhost:8787'
export const TEST_WEB_ORIGIN = 'https://shop.example.com'
export const TEST_SECOND_ORIGIN = 'http://localhost:3000'

export const TEST_SECRET_VALUES: Required<Pick<SecretValues, 'master' | 'token' | 'identity'>> = {
  master: testSecret(1),
  token: testSecret(2),
  identity: testSecret(3),
}

export type EnvironmentOverrides = Record<string, string | undefined>

export function createTestEnvironment(overrides: EnvironmentOverrides = {}): EnvironmentVariables {
  const variables: Record<string, string | undefined> = {
    AYUMI_ENV: 'test',
    AYUMI_ENV_KIND: 'test',
    AYUMI_CLOUD: 'local',
    AYUMI_PUBLIC_URL: TEST_PUBLIC_URL,
    AYUMI_STORAGE: 'memory',
    AYUMI_EDGE: 'none',
    AYUMI_CLIENT_KEY_WEB: TEST_CLIENT_KEYS.web,
    AYUMI_CLIENT_KEY_IOS: TEST_CLIENT_KEYS.ios,
    AYUMI_CLIENT_KEY_ANDROID: TEST_CLIENT_KEYS.android,
    AYUMI_ALLOWED_ORIGINS: `${TEST_WEB_ORIGIN},${TEST_SECOND_ORIGIN}`,
    AYUMI_MASTER_SECRET: TEST_SECRET_VALUES.master,
    AYUMI_TOKEN_SECRET: TEST_SECRET_VALUES.token,
    AYUMI_IDENTITY_SECRET: TEST_SECRET_VALUES.identity,
    ...overrides,
  }
  return Object.fromEntries(Object.entries(variables).filter(([, value]) => value !== undefined))
}

export function createTestConfig(overrides: EnvironmentOverrides = {}): Config {
  return loadConfig(createTestEnvironment(overrides))
}
