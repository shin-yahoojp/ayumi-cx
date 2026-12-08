import { ConfigError } from '../kernel/config/config.js'
import type { Config } from '../kernel/config/config.js'
import { systemClock } from '../kernel/ports/clock.js'
import type { Clock } from '../kernel/ports/clock.js'
import type { DocumentStore } from '../kernel/ports/document-store.js'
import { createMemoryStore } from './memory.js'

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

export async function openStore(config: Config, options: OpenStoreOptions = {}): Promise<DocumentStore> {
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
