import { createHash } from 'node:crypto'
import {
  formatTimestamp,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  hashSecretToken,
  sealTotpSecret,
  totpCode,
  totpStep,
} from '@ayumi-cx/core'
import type { Operator, Role, SessionState } from '@ayumi-cx/core'
import type { ApiModule } from '../../src/kernel/http/routes.js'
import { createId } from '../../src/kernel/ports/random.js'
import { cookieName } from '../../src/kernel/security/cookies.js'
import { createAuthModule, createAuthenticators } from '../../src/modules/auth/index.js'
import type { HashingLimits, PasswordHasher } from '../../src/modules/auth/index.js'
import type { ModuleDeps } from '../../src/modules/deps.js'
import type { OperatorCredentials } from '../../src/storage/operators.js'
import { createTestApplication } from './test-application.js'
import type { TestApplication, TestApplicationOverrides, TestSession } from './test-application.js'

export const TEST_PASSWORD = 'violet-harbor-lantern-42'
export const TOTP_STEP_MS = 30_000

export interface FakePasswordHasher extends PasswordHasher {
  readonly calls: ('hash' | 'verify' | 'dummy')[]
}

export function fakePasswordHash(password: string): string {
  return `fake.${createHash('sha256').update(password).digest('hex')}`
}

export function createFakePasswordHasher(): FakePasswordHasher {
  const calls: ('hash' | 'verify' | 'dummy')[] = []
  return {
    calls,
    hash(password): Promise<string> {
      calls.push('hash')
      return Promise.resolve(fakePasswordHash(password))
    },
    verify(password, hash): Promise<boolean> {
      calls.push('verify')
      return Promise.resolve(fakePasswordHash(password) === hash)
    },
    verifyDummy(): Promise<false> {
      calls.push('dummy')
      return Promise.resolve(false)
    },
  }
}

export interface AuthTestOverrides extends Omit<TestApplicationOverrides, 'modules' | 'authenticators'> {
  mfa?: 'required' | 'optional'
  hasher?: PasswordHasher
  hashingLimits?: HashingLimits
  extraModules?: (deps: ModuleDeps) => readonly ApiModule[]
}

export interface AuthTestApplication extends TestApplication {
  readonly hasher: PasswordHasher
}

export async function createAuthTestApplication(
  overrides: AuthTestOverrides = {},
): Promise<AuthTestApplication> {
  const { mfa, hasher: givenHasher, hashingLimits, extraModules, ...rest } = overrides
  const hasher = givenHasher ?? createFakePasswordHasher()
  const test = await createTestApplication({
    ...rest,
    environment: { AYUMI_MFA: mfa ?? 'optional', ...rest.environment },
    modules: (deps) => [
      createAuthModule(deps, { hasher, ...(hashingLimits === undefined ? {} : { hashingLimits }) }),
      ...(extraModules?.(deps) ?? []),
    ],
    authenticators: (deps) => createAuthenticators(deps),
  })
  return { ...test, hasher }
}

export interface SeedOperatorOptions {
  email?: string
  displayName?: string
  role?: Role
  status?: Operator['status']
  password?: string | null
  secondFactor?: boolean
}

export interface SeededOperator {
  readonly operator: Operator
  readonly email: string
  readonly password: string
  readonly totpSecret: string | null
  readonly recoveryCodes: readonly string[]
}

let seeded = 0
let addresses = 0

export function nextTestAddress(): string {
  addresses += 1
  return `198.51.${String(100 + (Math.floor(addresses / 250) % 100))}.${String((addresses % 250) + 1)}`
}

export async function seedOperator(
  test: AuthTestApplication,
  options: SeedOperatorOptions = {},
): Promise<SeededOperator> {
  seeded += 1
  const id = createId('opr', test.clock, test.random)
  const email = (options.email ?? `operator${String(seeded)}@example.com`).toLowerCase()
  const password = options.password === undefined ? TEST_PASSWORD : options.password
  const at = formatTimestamp(test.clock.now())
  const credentials: OperatorCredentials = { recoveryCodeHashes: [], trustedDevices: [] }
  if (password !== null) credentials.passwordHash = await test.hasher.hash(password)
  let totpSecret: string | null = null
  let recoveryCodes: string[] = []
  if (options.secondFactor === true) {
    totpSecret = generateTotpSecret(test.random.bytes(20))
    const sealed = await sealTotpSecret(test.secrets.keys.field, totpSecret, id, test.random.bytes(12))
    credentials.totp = { sealed, lastStep: null }
    recoveryCodes = generateRecoveryCodes(test.random.bytes(100))
    credentials.recoveryCodeHashes = await Promise.all(recoveryCodes.map((code) => hashRecoveryCode(code)))
  }
  const stored = await test.deps.repositories.operators.create(
    {
      id,
      email,
      displayName: options.displayName ?? `Operator ${String(seeded)}`,
      role: options.role ?? 'owner',
      status: options.status ?? 'active',
      mfaEnrolled: totpSecret !== null,
      createdAt: at,
      updatedAt: at,
      version: 0,
    },
    credentials,
  )
  return { operator: stored.operator, email, password: password ?? '', totpSecret, recoveryCodes }
}

export function currentTotpCode(test: AuthTestApplication, secret: string): Promise<string> {
  return totpCode(secret, totpStep(test.clock.now()))
}

// Moves the fake clock to the next time step first, because a step is accepted once per operator.
export function nextTotpCode(test: AuthTestApplication, secret: string): Promise<string> {
  test.clock.advance(TOTP_STEP_MS)
  return currentTotpCode(test, secret)
}

export function cookieValue(response: Response, name: string): string | null {
  for (const line of response.headers.getSetCookie()) {
    const [pair = ''] = line.split(';')
    const separator = pair.indexOf('=')
    if (separator > 0 && pair.slice(0, separator).trim() === name) return pair.slice(separator + 1).trim()
  }
  return null
}

export function cookieLine(response: Response, name: string): string | null {
  return response.headers.getSetCookie().find((line) => line.startsWith(`${name}=`)) ?? null
}

export interface AuthSession extends TestSession {
  readonly device: string | null
}

export interface SignInOptions {
  address?: string
  device?: string | null
  password?: string
  code?: string
}

export interface PasswordStep {
  readonly response: Response
  readonly state: SessionState | null
  readonly token: string | null
  readonly device: string | null
}

export function sessionCookieName(test: AuthTestApplication): string {
  return cookieName(test.config, 'session')
}

export function deviceCookieName(test: AuthTestApplication): string {
  return cookieName(test.config, 'device')
}

export function cookieHeader(test: AuthTestApplication, token: string | null, device: string | null): string {
  const parts: string[] = []
  if (token !== null) parts.push(`${sessionCookieName(test)}=${token}`)
  if (device !== null) parts.push(`${deviceCookieName(test)}=${device}`)
  return parts.join('; ')
}

export async function submitPassword(
  test: AuthTestApplication,
  email: string,
  password: string,
  options: { address?: string; device?: string | null } = {},
): Promise<PasswordStep> {
  const device = options.device ?? null
  const response = await test.anonymous().post(
    '/v1/admin/auth/login',
    { email, password },
    {
      headers: device === null ? {} : { Cookie: cookieHeader(test, null, device) },
      bindings: { socketAddress: options.address ?? nextTestAddress() },
    },
  )
  if (response.status !== 200) return { response, state: null, token: null, device }
  const body = (await response.clone().json()) as { state: SessionState }
  return {
    response,
    state: body.state,
    token: cookieValue(response, sessionCookieName(test)),
    device: cookieValue(response, deviceCookieName(test)) ?? device,
  }
}

export async function describeSession(
  test: AuthTestApplication,
  token: string,
  device: string | null = null,
): Promise<AuthSession> {
  const cookie = cookieHeader(test, token, device)
  const response = await test.request('/v1/admin/auth/session', { headers: { Cookie: cookie } })
  if (response.status !== 200) throw new Error(`the session was not accepted (${String(response.status)})`)
  const body = (await response.json()) as {
    state: SessionState
    csrfToken: string
    operator: { id: string; role: Role }
  }
  const tokenHash = await hashSecretToken(token)
  const record = tokenHash === null ? null : await test.deps.repositories.sessions.find(tokenHash)
  if (record === null) throw new Error('the session is not stored')
  return {
    token,
    sessionId: record.value.sessionId,
    operatorId: body.operator.id,
    role: body.operator.role,
    state: body.state,
    csrf: body.csrfToken,
    cookie,
    device,
  }
}

export async function signInOperator(
  test: AuthTestApplication,
  seededOperator: SeededOperator,
  options: SignInOptions = {},
): Promise<AuthSession> {
  const step = await submitPassword(test, seededOperator.email, options.password ?? seededOperator.password, {
    ...(options.address === undefined ? {} : { address: options.address }),
    device: options.device ?? null,
  })
  if (step.token === null) throw new Error(`sign-in failed with status ${String(step.response.status)}`)
  const pending = await describeSession(test, step.token, step.device)
  if (pending.state !== 'pending_mfa') return pending
  if (seededOperator.totpSecret === null && options.code === undefined) {
    throw new Error('the operator has a second factor that this helper does not know')
  }
  const code = options.code ?? (await nextTotpCode(test, seededOperator.totpSecret ?? ''))
  const verified = await test.operator(pending).post('/v1/admin/auth/mfa/verify', { code })
  if (verified.status !== 200) throw new Error(`verification failed with status ${String(verified.status)}`)
  const token = cookieValue(verified, sessionCookieName(test))
  if (token === null) throw new Error('verification did not re-issue the session cookie')
  return describeSession(test, token, cookieValue(verified, deviceCookieName(test)) ?? step.device)
}

export async function enrollSecondFactor(
  test: AuthTestApplication,
  session: AuthSession,
): Promise<{ session: AuthSession; secret: string; recoveryCodes: string[] }> {
  const enrolled = await test.operator(session).post('/v1/admin/auth/mfa/enroll')
  if (enrolled.status !== 200) throw new Error(`enrollment failed with status ${String(enrolled.status)}`)
  const { secret } = (await enrolled.json()) as { secret: string }
  const code = await nextTotpCode(test, secret)
  const confirmed = await test.operator(session).post('/v1/admin/auth/mfa/confirm', { code })
  if (confirmed.status !== 200) throw new Error(`confirmation failed with status ${String(confirmed.status)}`)
  const { recoveryCodes } = (await confirmed.json()) as { recoveryCodes: string[] }
  const token = cookieValue(confirmed, sessionCookieName(test)) ?? session.token
  const device = cookieValue(confirmed, deviceCookieName(test)) ?? session.device
  return { session: await describeSession(test, token, device), secret, recoveryCodes }
}

export interface HeldReservations {
  readonly reached: Promise<void>
  readonly count: () => number
  release(): void
  restore(): void
}

// Holds the first `limit` failure reservations of a session after they are written, so a request sent
// once `reached` resolves is the next attempt regardless of how parallel requests interleave.
export function holdSessionReservations(test: TestApplication, limit: number): HeldReservations {
  const repository = test.deps.repositories.sessions
  const original = repository.touch.bind(repository)
  let reserved = 0
  let markReached = (): void => undefined
  let release = (): void => undefined
  const reached = new Promise<void>((resolve) => (markReached = resolve))
  const released = new Promise<void>((resolve) => (release = resolve))
  repository.touch = async (...args) => {
    const version = await original(...args)
    if (args[1].failures <= reserved) return version
    reserved = args[1].failures
    if (reserved > limit) return version
    if (reserved === limit) markReached()
    await released
    return version
  }
  return {
    reached,
    count: () => reserved,
    release: () => {
      release()
    },
    restore: () => {
      repository.touch = original
    },
  }
}
