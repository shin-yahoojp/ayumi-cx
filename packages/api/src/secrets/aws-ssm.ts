import type { GetParametersCommandOutput } from '@aws-sdk/client-ssm'
import { TransientStoreError } from '../kernel/ports/document-store.js'
import { systemRandom } from '../kernel/ports/random.js'
import type { Random } from '../kernel/ports/random.js'
import type { SecretName, SecretSource, SecretValues } from '../kernel/ports/secrets.js'
import { DEFAULT_RETRY_POLICY, RetryableFailure, createRetrier, realSleep } from '../drivers/retry.js'
import type { RetryPolicy, Sleep } from '../drivers/retry.js'

export const SSM_PARAMETER_NAMES: Readonly<Record<SecretName, string>> = Object.freeze({
  master: 'master-secret',
  token: 'token-secret',
  identity: 'identity-secret',
  edge: 'edge-secret',
  bootstrapPasswordHash: 'bootstrap-admin-password-hash',
  recoveryPasswordHash: 'recovery-password-hash',
  oidcClientSecret: 'oidc-client-secret',
})

export interface ParameterRequest {
  readonly names: readonly string[]
}

export type ParameterReader = (request: ParameterRequest) => Promise<GetParametersCommandOutput>

export interface SsmSecretSourceOptions {
  readonly prefix: string
  readonly read?: ParameterReader
  readonly random?: Random
  readonly sleep?: Sleep
  readonly retry?: RetryPolicy
}

const RETRYABLE: readonly string[] = [
  'ThrottlingException',
  'InternalServerError',
  'InternalServerErrorException',
  'ServiceUnavailable',
  'TimeoutError',
  'RequestTimeout',
]

export class SecretStoreError extends Error {
  override readonly name = 'SecretStoreError'

  constructor(options?: { cause?: unknown }) {
    super('the secrets could not be read from the secret store', options)
  }
}

async function sdkReader(): Promise<ParameterReader> {
  const { GetParametersCommand, SSMClient } = await import('@aws-sdk/client-ssm')
  const client = new SSMClient({ maxAttempts: 1 })
  return (request) =>
    client.send(new GetParametersCommand({ Names: [...request.names], WithDecryption: true }))
}

function classify(error: unknown): unknown {
  const name = error instanceof Error ? error.name : ''
  if (RETRYABLE.includes(name)) return new RetryableFailure({ cause: error })
  return new SecretStoreError({ cause: error })
}

function parameterPath(prefix: string, name: string): string {
  return `${prefix}/${name}`
}

function collect(prefix: string, output: GetParametersCommandOutput): SecretValues {
  const byPath = new Map<string, string>()
  for (const parameter of output.Parameters ?? []) {
    if (typeof parameter.Name === 'string' && typeof parameter.Value === 'string')
      byPath.set(parameter.Name, parameter.Value)
  }
  const values: Partial<Record<SecretName, string>> = {}
  for (const [secret, name] of Object.entries(SSM_PARAMETER_NAMES) as [SecretName, string][]) {
    const value = byPath.get(parameterPath(prefix, name))
    if (value !== undefined && value.trim() !== '') values[secret] = value.trim()
  }
  return Object.freeze(values)
}

export function createSsmSecretSource(options: SsmSecretSourceOptions): SecretSource {
  const retrier = createRetrier(
    options.retry ?? DEFAULT_RETRY_POLICY,
    options.random ?? systemRandom,
    options.sleep ?? realSleep,
  )
  const names = Object.values(SSM_PARAMETER_NAMES).map((name) => parameterPath(options.prefix, name))
  let cached: Promise<SecretValues> | null = null

  async function load(): Promise<SecretValues> {
    const read = options.read ?? (await sdkReader())
    try {
      const output = await retrier.run(() => read({ names }), classify)
      return collect(options.prefix, output)
    } catch (error) {
      if (error instanceof TransientStoreError) throw new SecretStoreError({ cause: error.cause })
      throw error
    }
  }

  function read(): Promise<SecretValues> {
    cached ??= load().catch((error: unknown) => {
      cached = null
      throw error
    })
    return cached
  }

  return Object.freeze({ provider: 'aws-ssm', read })
}
