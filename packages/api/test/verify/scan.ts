import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createMemoryStore } from '../../src/drivers/memory.js'
import type { StoredDocument } from '../../src/kernel/ports/document-store.js'
import { createCampaignsModule } from '../../src/modules/campaigns/index.js'
import { createIngestionModule } from '../../src/modules/ingestion/index.js'
import { createInsightsModule } from '../../src/modules/insights/index.js'
import { createAuthTestApplication } from '../support/auth.js'
import type { AuthTestApplication, AuthTestOverrides } from '../support/auth.js'
import { createFakeClock } from '../support/fake-clock.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication, TestApplicationOverrides } from '../support/index.js'
import { createScannableStore } from '../support/scannable-store.js'

export interface Scanned<T> {
  readonly test: T
  documents(): Promise<StoredDocument<unknown>[]>
  everythingStored(): Promise<string>
}

function scanned<T>(test: T, dump: () => Promise<StoredDocument<unknown>[]>): Scanned<T> {
  return {
    test,
    documents: dump,
    everythingStored: async () => JSON.stringify(await dump()),
  }
}

export async function scannedApplication(
  overrides: TestApplicationOverrides = {},
): Promise<Scanned<TestApplication>> {
  const clock = createFakeClock()
  const store = createScannableStore(createMemoryStore({ clock }))
  return scanned(await createTestApplication({ ...overrides, clock, store }), () => store.dump())
}

export async function scannedAuthApplication(
  overrides: AuthTestOverrides = {},
): Promise<Scanned<AuthTestApplication>> {
  const clock = createFakeClock()
  const store = createScannableStore(createMemoryStore({ clock }))
  const test = await createAuthTestApplication({
    ...overrides,
    clock,
    store,
    extraModules: (deps) => [
      createIngestionModule(deps),
      createCampaignsModule(deps),
      createInsightsModule(deps),
    ],
  })
  return scanned(test, () => store.dump())
}

export const SOURCE_ROOT = join(import.meta.dirname, '..', '..', 'src')

export function sourceFiles(directory = SOURCE_ROOT): { path: string; text: string }[] {
  const found: { path: string; text: string }[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...sourceFiles(path))
    else if (entry.name.endsWith('.ts')) found.push({ path, text: readFileSync(path, 'utf8') })
  }
  return found
}
