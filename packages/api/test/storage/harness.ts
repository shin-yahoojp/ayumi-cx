import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe } from 'vitest'
import { createMemoryStore } from '../../src/drivers/memory.js'
import { createSqliteStore } from '../../src/drivers/sqlite.js'
import type { Config } from '../../src/kernel/config/config.js'
import type { DocumentStore } from '../../src/kernel/ports/document-store.js'
import { deriveSecrets } from '../../src/secrets/index.js'
import type { Secrets } from '../../src/secrets/index.js'
import { TEST_SECRET_VALUES, createTestConfig } from '../support/config.js'
import type { EnvironmentOverrides } from '../support/config.js'
import { createFakeClock } from '../support/fake-clock.js'
import type { FakeClock } from '../support/fake-clock.js'
import { createInstrumentedStore } from '../support/instrumented-store.js'
import type { InstrumentedStore } from '../support/instrumented-store.js'
import { createSeededRandom } from '../support/seeded-random.js'
import type { SeededRandom } from '../support/seeded-random.js'

export interface StorageHarness {
  readonly store: InstrumentedStore
  readonly clock: FakeClock
  readonly random: SeededRandom
  readonly config: Config
  readonly secrets: Secrets
}

export type OpenHarness = (environment?: EnvironmentOverrides) => Promise<StorageHarness>

const directory = mkdtempSync(join(tmpdir(), 'ayumi-api-storage-'))
let files = 0

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

const DRIVERS: readonly { name: string; open: (clock: FakeClock) => DocumentStore }[] = [
  { name: 'memory', open: (clock) => createMemoryStore({ clock }) },
  {
    name: 'sqlite',
    open: (clock) => {
      files += 1
      return createSqliteStore({ path: join(directory, `store-${process.pid}-${files}.sqlite`), clock })
    },
  },
]

export function describeEachStore(title: string, define: (open: OpenHarness) => void): void {
  describe.each(DRIVERS)(`${title} ($name)`, (driver) => {
    const opened: DocumentStore[] = []

    afterEach(async () => {
      for (const store of opened.splice(0)) await store.close()
    })

    define(async (environment) => {
      const clock = createFakeClock()
      const inner = driver.open(clock)
      opened.push(inner)
      const config = createTestConfig(environment)
      return {
        store: createInstrumentedStore(inner),
        clock,
        random: createSeededRandom(),
        config,
        secrets: await deriveSecrets(config, TEST_SECRET_VALUES),
      }
    })
  })
}
