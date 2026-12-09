import type { GetParametersCommandOutput } from '@aws-sdk/client-ssm'
import { describe, expect, it } from 'vitest'
import { ConfigError } from '../../src/kernel/config/config.js'
import { SecretStoreError, createSsmSecretSource } from '../../src/secrets/aws-ssm.js'
import type { ParameterRequest } from '../../src/secrets/aws-ssm.js'
import { loadSecrets, secretSourceFor } from '../../src/secrets/index.js'
import { createTestConfig, testPasswordHash, testSecret } from '../support/config.js'

const PREFIX = '/ayumi/prod'

function output(parameters: Record<string, string>, invalid: string[] = []): GetParametersCommandOutput {
  return {
    $metadata: {},
    Parameters: Object.entries(parameters).map(([Name, Value]) => ({ Name, Value, Type: 'SecureString' })),
    InvalidParameters: invalid,
  }
}

function failure(name: string): Error {
  return Object.assign(new Error(`simulated ${name}`), { name })
}

const COMPLETE = {
  [`${PREFIX}/master-secret`]: testSecret(1),
  [`${PREFIX}/token-secret`]: `${testSecret(2)},${testSecret(4)}`,
  [`${PREFIX}/identity-secret`]: testSecret(3),
  [`${PREFIX}/edge-secret`]: `${testSecret(5)},${testSecret(6)}`,
  [`${PREFIX}/bootstrap-admin-password-hash`]: testPasswordHash(),
}

describe('aws-ssm secret source', () => {
  it('reads the seven parameters under the prefix with decryption, once', async () => {
    const requests: ParameterRequest[] = []
    const source = createSsmSecretSource({
      prefix: PREFIX,
      read: (request) => {
        requests.push(request)
        return Promise.resolve(output(COMPLETE, [`${PREFIX}/recovery-password-hash`]))
      },
    })
    const values = await source.read()
    await source.read()
    expect(requests).toHaveLength(1)
    expect(requests[0]?.names).toEqual([
      `${PREFIX}/master-secret`,
      `${PREFIX}/token-secret`,
      `${PREFIX}/identity-secret`,
      `${PREFIX}/edge-secret`,
      `${PREFIX}/bootstrap-admin-password-hash`,
      `${PREFIX}/recovery-password-hash`,
      `${PREFIX}/oidc-client-secret`,
    ])
    expect(values).toEqual({
      master: testSecret(1),
      token: `${testSecret(2)},${testSecret(4)}`,
      identity: testSecret(3),
      edge: `${testSecret(5)},${testSecret(6)}`,
      bootstrapPasswordHash: testPasswordHash(),
    })
    expect(source.provider).toBe('aws-ssm')
  })

  it('ignores parameters outside the prefix', async () => {
    const source = createSsmSecretSource({
      prefix: PREFIX,
      read: () => Promise.resolve(output({ '/other/master-secret': testSecret(9) })),
    })
    expect(await source.read()).toEqual({})
  })

  it('retries throttling and then succeeds', async () => {
    let calls = 0
    const source = createSsmSecretSource({
      prefix: PREFIX,
      sleep: () => Promise.resolve(),
      read: () => {
        calls += 1
        return calls < 3 ? Promise.reject(failure('ThrottlingException')) : Promise.resolve(output(COMPLETE))
      },
    })
    expect((await source.read()).master).toBe(testSecret(1))
    expect(calls).toBe(3)
  })

  it('fails without the values or the store message when access is denied, and reads again next time', async () => {
    let calls = 0
    const source = createSsmSecretSource({
      prefix: PREFIX,
      sleep: () => Promise.resolve(),
      read: () => {
        calls += 1
        return calls === 1
          ? Promise.reject(failure('AccessDeniedException'))
          : Promise.resolve(output(COMPLETE))
      },
    })
    const error = await source.read().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SecretStoreError)
    expect((error as Error).message).not.toContain('AccessDenied')
    expect((await source.read()).identity).toBe(testSecret(3))
  })

  it('gives up after bounded retries', async () => {
    let calls = 0
    const source = createSsmSecretSource({
      prefix: PREFIX,
      sleep: () => Promise.resolve(),
      read: () => {
        calls += 1
        return Promise.reject(failure('ThrottlingException'))
      },
    })
    await expect(source.read()).rejects.toBeInstanceOf(SecretStoreError)
    expect(calls).toBe(5)
  })

  it('is selected by AYUMI_SECRETS_PROVIDER=aws-ssm and feeds the start-up checks', async () => {
    const config = createTestConfig({
      AYUMI_SECRETS_PROVIDER: 'aws-ssm',
      AYUMI_SECRETS_PREFIX: PREFIX,
      AYUMI_MASTER_SECRET: undefined,
      AYUMI_TOKEN_SECRET: undefined,
      AYUMI_IDENTITY_SECRET: undefined,
    })
    expect(secretSourceFor(config).provider).toBe('aws-ssm')
    const missingToken = createSsmSecretSource({
      prefix: PREFIX,
      read: () => Promise.resolve(output({ [`${PREFIX}/master-secret`]: testSecret(1) })),
    })
    await expect(loadSecrets(config, missingToken)).rejects.toBeInstanceOf(ConfigError)
    const complete = createSsmSecretSource({ prefix: PREFIX, read: () => Promise.resolve(output(COMPLETE)) })
    const secrets = await loadSecrets(config, complete)
    expect(secrets.tokenKeys).toHaveLength(2)
    expect(secrets.edgeSecrets).toEqual([testSecret(5), testSecret(6)])
    expect(String(secrets)).toBe('[secrets]')
  })
})
