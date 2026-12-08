import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AuditEntry, WebClientManifest } from '@ayumi-cx/core'
import { afterAll, afterEach, describe } from 'vitest'
import { createMemoryStore } from '../../src/drivers/memory.js'
import { createSqliteStore } from '../../src/drivers/sqlite.js'
import type { DocumentStore } from '../../src/kernel/ports/document-store.js'
import { createCampaignsModule } from '../../src/modules/campaigns/index.js'
import { createIngestionModule } from '../../src/modules/ingestion/index.js'
import { createInsightsModule } from '../../src/modules/insights/index.js'
import {
  cookieValue,
  createAuthTestApplication,
  describeSession,
  deviceCookieName,
  enrollSecondFactor,
  fakePasswordHash,
  nextTestAddress,
  submitPassword,
} from '../support/auth.js'
import type { AuthSession, AuthTestApplication, AuthTestOverrides } from '../support/auth.js'
import { createFakeClock } from '../support/fake-clock.js'
import type { FakeClock } from '../support/fake-clock.js'
import type { CredentialRequests } from '../support/index.js'

export const OWNER_EMAIL = 'olivia.owner@example.com'
export const OWNER_PASSWORD = 'harbor-lantern-violet-71'

export const MANIFEST: WebClientManifest = {
  current: '1.2.0',
  files: {
    '1.2.0': {
      file: 'ayumi-1.2.0.js',
      integrity: `sha384-${Buffer.alloc(48, 7).toString('base64')}`,
      bytes: 9100,
      gzipBytes: 4100,
    },
  },
}

export type OpenJourney = (overrides?: AuthTestOverrides) => Promise<AuthTestApplication>

const directory = mkdtempSync(join(tmpdir(), 'ayumi-api-journeys-'))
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
      const path = join(directory, `journey-${String(process.pid)}-${String(files)}.sqlite`)
      return createSqliteStore({ path, clock })
    },
  },
]

// The whole application as compose builds it: the four modules and the real authenticators, with
// a first owner taken from the configuration. Only the password hasher is a fake.
export function describeJourney(title: string, define: (open: OpenJourney) => void): void {
  describe.each(DRIVERS)(`${title} ($name)`, (driver) => {
    const opened: DocumentStore[] = []

    afterEach(async () => {
      for (const store of opened.splice(0)) await store.close()
    })

    define(async (overrides = {}) => {
      const clock = createFakeClock()
      const store = driver.open(clock)
      opened.push(store)
      return createAuthTestApplication({
        ...overrides,
        clock,
        store,
        environment: { AYUMI_BOOTSTRAP_ADMIN_EMAIL: OWNER_EMAIL, ...overrides.environment },
        secrets: { bootstrapPasswordHash: fakePasswordHash(OWNER_PASSWORD), ...overrides.secrets },
        extraModules: (deps) => [
          createIngestionModule(deps),
          createCampaignsModule(deps),
          createInsightsModule(deps),
        ],
      })
    })
  })
}

export interface SignedIn {
  readonly session: AuthSession
  readonly http: CredentialRequests
  readonly totpSecret: string | null
}

export async function ok<T>(response: Response, status = 200): Promise<T> {
  if (response.status !== status) {
    throw new Error(`expected ${String(status)}, got ${String(response.status)}: ${await response.text()}`)
  }
  return (await response.json()) as T
}

export async function codeOf(response: Response): Promise<string | null> {
  if (response.status < 400) return null
  return ((await response.json()) as { error: { code: string } }).error.code
}

export async function signInWithEnrollment(
  test: AuthTestApplication,
  email: string,
  password: string,
): Promise<SignedIn> {
  const step = await submitPassword(test, email, password, { address: nextTestAddress() })
  if (step.token === null) throw new Error(`sign-in answered ${String(step.response.status)}`)
  const pending = await describeSession(test, step.token, step.device)
  if (pending.state === 'full') return { session: pending, http: test.operator(pending), totpSecret: null }
  if (pending.state !== 'pending_enrollment') throw new Error('this operator already has a second factor')
  const enrolled = await enrollSecondFactor(test, pending)
  return { session: enrolled.session, http: test.operator(enrolled.session), totpSecret: enrolled.secret }
}

export interface Invited {
  readonly operatorId: string
  readonly email: string
  readonly password: string
  readonly device: string | null
}

export async function inviteAndRedeem(
  test: AuthTestApplication,
  inviter: SignedIn,
  email: string,
  role: string,
  password: string,
): Promise<Invited> {
  const invited = await inviter.http.post('/v1/admin/operators/invitations', { email, role })
  if (invited.status !== 200 && invited.status !== 201) {
    throw new Error(`invitation answered ${String(invited.status)}: ${await invited.text()}`)
  }
  const { operator, token } = (await invited.json()) as { operator: { id: string }; token: string }
  const bindings = { socketAddress: nextTestAddress() }
  const inspected = await test.anonymous().post('/v1/admin/auth/token/inspect', { token }, { bindings })
  const described = await ok<{ kind: string; email: string }>(inspected)
  if (described.kind !== 'invitation' || described.email !== email) throw new Error('unexpected token')
  const redeemed = await test
    .anonymous()
    .post('/v1/admin/auth/token/redeem', { token, password }, { bindings })
  await ok<{ email: string }>(redeemed)
  return { operatorId: operator.id, email, password, device: cookieValue(redeemed, deviceCookieName(test)) }
}

export async function auditTrail(test: AuthTestApplication): Promise<AuditEntry[]> {
  const entries: AuditEntry[] = []
  let cursor: string | undefined
  do {
    const page = await test.deps.auditLog.list(
      {},
      cursor === undefined ? { limit: 100 } : { limit: 100, cursor },
    )
    entries.push(...page.items)
    cursor = page.cursor ?? undefined
  } while (cursor !== undefined)
  return entries.reverse()
}
