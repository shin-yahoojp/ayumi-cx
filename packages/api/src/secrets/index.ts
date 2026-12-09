import { deriveKeys, deriveTokenKey, importSecretKey } from '@ayumi-cx/core'
import type { DerivedKeys } from '@ayumi-cx/core'
import { ConfigError, SECRET_VARIABLES, environmentSecretValues } from '../kernel/config/config.js'
import type { Config } from '../kernel/config/config.js'
import { assertStartup, splitSecret } from '../kernel/config/startup.js'
import type { SecretName, SecretSource, SecretValues } from '../kernel/ports/secrets.js'
import { createSsmSecretSource } from './aws-ssm.js'

const INSPECT = Symbol.for('nodejs.util.inspect.custom')
const PRINTABLE_FORM = '[secrets]'

export interface SecretMaterial {
  readonly keys: DerivedKeys
  readonly tokenKeys: readonly CryptoKey[]
  readonly identityKeys: readonly CryptoKey[]
  readonly edgeSecrets: readonly string[]
  readonly bootstrapPasswordHash: string | null
  readonly recoveryPasswordHash: string | null
  readonly oidcClientSecret: string | null
}

export class Secrets implements SecretMaterial {
  readonly #material: SecretMaterial

  constructor(material: SecretMaterial) {
    this.#material = Object.freeze({
      ...material,
      tokenKeys: Object.freeze([...material.tokenKeys]),
      identityKeys: Object.freeze([...material.identityKeys]),
      edgeSecrets: Object.freeze([...material.edgeSecrets]),
    })
  }

  get keys(): DerivedKeys {
    return this.#material.keys
  }

  get tokenKeys(): readonly CryptoKey[] {
    return this.#material.tokenKeys
  }

  get identityKeys(): readonly CryptoKey[] {
    return this.#material.identityKeys
  }

  get edgeSecrets(): readonly string[] {
    return this.#material.edgeSecrets
  }

  get bootstrapPasswordHash(): string | null {
    return this.#material.bootstrapPasswordHash
  }

  get recoveryPasswordHash(): string | null {
    return this.#material.recoveryPasswordHash
  }

  get oidcClientSecret(): string | null {
    return this.#material.oidcClientSecret
  }

  toJSON(): string {
    return PRINTABLE_FORM
  }

  toString(): string {
    return PRINTABLE_FORM
  }

  [INSPECT](): string {
    return PRINTABLE_FORM
  }
}

export function createEnvironmentSecretSource(config: Config): SecretSource {
  return Object.freeze({
    provider: 'env',
    read: () => Promise.resolve(environmentSecretValues(config)),
  })
}

export function secretSourceFor(config: Config): SecretSource {
  if (config.secretsProvider === 'env') return createEnvironmentSecretSource(config)
  if (config.secretsPrefix !== null) return createSsmSecretSource({ prefix: config.secretsPrefix })
  throw new ConfigError([
    {
      variable: 'AYUMI_SECRETS_PROVIDER',
      problem: 'malformed',
      message: 'names a secret store that this build does not include',
    },
  ])
}

function requireSecret(values: SecretValues, name: SecretName): string {
  const value = values[name]
  if (value !== undefined) return value
  throw new ConfigError([{ variable: SECRET_VARIABLES[name], problem: 'missing', message: 'is required' }])
}

function parts(values: SecretValues, name: SecretName): string[] {
  const value = values[name]
  return value === undefined ? [] : splitSecret(name, value)
}

export async function deriveSecrets(config: Config, values: SecretValues): Promise<Secrets> {
  const keys = await deriveKeys(requireSecret(values, 'master'), config.env)
  requireSecret(values, 'token')
  const tokenKeys = await Promise.all(
    parts(values, 'token').map((secret) => deriveTokenKey(secret, config.env)),
  )
  const identityKeys = await Promise.all(parts(values, 'identity').map((secret) => importSecretKey(secret)))
  return new Secrets({
    keys,
    tokenKeys,
    identityKeys,
    edgeSecrets: parts(values, 'edge'),
    bootstrapPasswordHash: values.bootstrapPasswordHash ?? null,
    recoveryPasswordHash: values.recoveryPasswordHash ?? null,
    oidcClientSecret: values.oidcClientSecret ?? null,
  })
}

export async function loadSecrets(
  config: Config,
  source: SecretSource = secretSourceFor(config),
): Promise<Secrets> {
  const values = await source.read()
  assertStartup(config, values)
  return deriveSecrets(config, values)
}
