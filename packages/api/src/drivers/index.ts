import { ConfigError } from '../kernel/config/config.js'
import type { Config } from '../kernel/config/config.js'
import { systemClock } from '../kernel/ports/clock.js'
import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentStore } from '../kernel/ports/document-store.js'
import type { IdentityIssuer } from '../kernel/ports/identity-issuer.js'
import type { ObjectStore } from '../kernel/ports/object-store.js'
import { systemRandom } from '../kernel/ports/random.js'
import type { Random } from '../kernel/ports/random.js'
import { createMemoryStore } from './memory.js'
import { createMemoryObjectStore } from './object-memory.js'
import { createHttpIdentityIssuer } from './oidc-http.js'

export interface OpenStoreOptions {
  clock?: Clock
}

function missingDriver(): ConfigError {
  return new ConfigError([
    {
      variable: 'AYUMI_STORAGE',
      problem: 'malformed',
      message: 'names a storage driver that this build does not include',
    },
  ])
}

export async function openStore(
  config: Pick<Config, 'storage' | 'region'>,
  options: OpenStoreOptions = {},
): Promise<DocumentStore> {
  const clock = options.clock ?? systemClock
  const storage = config.storage
  switch (storage.kind) {
    case 'memory':
      return createMemoryStore({ clock })
    case 'sqlite': {
      const { createSqliteStore } = await import('./sqlite.js')
      return createSqliteStore({ path: storage.path, clock })
    }
    case 'dynamodb': {
      const { openDynamoStore } = await import('./dynamodb.js')
      return openDynamoStore({ table: storage.table, region: config.region }, clock)
    }
    case 'firestore': {
      const { openFirestoreStore } = await import('./firestore.js')
      return openFirestoreStore({ database: storage.database, collection: storage.collection }, clock)
    }
    case 'cosmosdb': {
      const { openCosmosStore } = await import('./cosmosdb.js')
      return openCosmosStore(
        { endpoint: storage.endpoint, database: storage.database, container: storage.container },
        clock,
      )
    }
    default:
      throw missingDriver()
  }
}

export interface OpenObjectStoreOptions {
  random?: Random
}

export async function openObjectStore(
  config: Pick<Config, 'objectStorage' | 'region'>,
  options: OpenObjectStoreOptions = {},
): Promise<ObjectStore | null> {
  const storage = config.objectStorage
  switch (storage.kind) {
    case 'none':
      return null
    case 'memory':
      return createMemoryObjectStore()
    case 'directory': {
      const { openDirectoryObjectStore } = await import('./object-directory.js')
      return openDirectoryObjectStore({ path: storage.path, random: options.random ?? systemRandom })
    }
    case 's3': {
      const { openS3ObjectStore } = await import('./object-s3.js')
      return openS3ObjectStore(storage.bucket, config.region)
    }
    case 'gcs': {
      const { openGcsObjectStore } = await import('./object-gcs.js')
      return openGcsObjectStore(storage.bucket)
    }
    case 'azure-blob': {
      const { openAzureBlobObjectStore } = await import('./object-azure-blob.js')
      return openAzureBlobObjectStore(storage.endpoint, storage.container)
    }
  }
}

// SEC-27: the issuer is reached over https; http only on a loopback host under the local relaxations.
export function openIdentityIssuer(
  config: Config,
  clientSecret: string | null,
  options: { readonly clock?: Clock } = {},
): IdentityIssuer | null {
  if (config.oidc === null || clientSecret === null) return null
  return createHttpIdentityIssuer({
    issuer: config.oidc.issuer,
    clientId: config.oidc.clientId,
    clientSecret,
    allowLoopbackHttp: config.localRelaxations,
    clock: options.clock ?? systemClock,
  })
}
