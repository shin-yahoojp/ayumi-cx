import {
  mfaConfirmResponseSchema,
  mfaEnrollResponseSchema,
  recoveryCodesResponseSchema,
  totpCode,
  totpStep,
} from '@ayumi-cx/core'
import type { AuditEntry } from '@ayumi-cx/core'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  TEST_PASSWORD,
  cookieValue,
  createAuthTestApplication,
  currentTotpCode,
  describeSession,
  deviceCookieName,
  enrollSecondFactor,
  holdSessionReservations,
  nextTotpCode,
  seedOperator,
  sessionCookieName,
  signInOperator,
  submitPassword,
} from '../support/auth.js'
import type { AuthSession, AuthTestApplication, SeededOperator } from '../support/auth.js'

const VERIFY = '/v1/admin/auth/mfa/verify'
const ENROLL = '/v1/admin/auth/mfa/enroll'
const CONFIRM = '/v1/admin/auth/mfa/confirm'
const RECOVERY = '/v1/admin/auth/mfa/recovery-codes'
const DISABLE = '/v1/admin/auth/mfa/disable'
const SESSION = '/v1/admin/auth/session'

async function errorCode(response: Response): Promise<string> {
  return ((await response.clone().json()) as { error: { code: string } }).error.code
}

async function auditEntries(test: AuthTestApplication, action: string): Promise<AuditEntry[]> {
  return (await test.deps.auditLog.list({ action }, { limit: 100 })).items
}

async function pendingSession(
  test: AuthTestApplication,
  operator: SeededOperator,
  device: string | null = null,
): Promise<AuthSession> {
  const step = await submitPassword(test, operator.email, TEST_PASSWORD, { device })
  if (step.token === null) throw new Error(`sign-in failed with ${String(step.response.status)}`)
  return describeSession(test, step.token, device)
}

function wrongCode(code: string): string {
  return code === '000000' ? '000001' : '000000'
}

describe('POST /auth/mfa/verify', () => {
  it('SEC-03: accepts a time step once per operator (replay protection)', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const first = await pendingSession(test, owner)
    const second = await pendingSession(test, owner)
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    expect((await test.operator(first).post(VERIFY, { code })).status).toBe(200)
    const replayed = await test.operator(second).post(VERIFY, { code })
    expect([replayed.status, await errorCode(replayed)]).toEqual([401, 'unauthenticated'])
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.credentials.totp?.lastStep).toBe(totpStep(test.clock.now()))
    const fresh = await nextTotpCode(test, owner.totpSecret ?? '')
    expect((await test.operator(second).post(VERIFY, { code: fresh })).status).toBe(200)
  })

  it('SEC-03: tolerates one step of clock skew in either direction and no more', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const secret = owner.totpSecret ?? ''
    const step = totpStep(test.clock.now())
    for (const offset of [-2, 2]) {
      const session = await pendingSession(test, owner)
      const refused = await test
        .operator(session)
        .post(VERIFY, { code: await totpCode(secret, step + offset) })
      expect(refused.status).toBe(401)
    }
    const behind = await pendingSession(test, owner)
    const accepted = await test.operator(behind).post(VERIFY, { code: await totpCode(secret, step - 1) })
    expect(accepted.status).toBe(200)
    const ahead = await pendingSession(test, owner)
    expect((await test.operator(ahead).post(VERIFY, { code: await totpCode(secret, step + 1) })).status).toBe(
      200,
    )
    const current = await pendingSession(test, owner)
    const stale = await test.operator(current).post(VERIFY, { code: await totpCode(secret, step) })
    expect(stale.status).toBe(401)
  })

  it('accepts a code typed with spaces', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await pendingSession(test, owner)
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    const spaced = `${code.slice(0, 3)} ${code.slice(3)}`
    expect((await test.operator(session).post(VERIFY, { code: spaced })).status).toBe(200)
  })

  it('SEC-03: accepts each recovery code once, in any notation, and records the method', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const [code = '', other = ''] = owner.recoveryCodes
    const first = await pendingSession(test, owner)
    const typed =
      `${code.slice(0, 4)}-${code.slice(4, 8)} ${code.slice(8, 12)}-${code.slice(12)}`.toLowerCase()
    expect((await test.operator(first).post(VERIFY, { code: typed })).status).toBe(200)
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.credentials.recoveryCodeHashes).toHaveLength(9)
    const second = await pendingSession(test, owner)
    expect((await test.operator(second).post(VERIFY, { code })).status).toBe(401)
    expect((await test.operator(second).post(VERIFY, { code: other })).status).toBe(200)
    const entries = await auditEntries(test, 'auth.sign_in')
    expect(entries.map((entry) => entry.details)).toEqual([
      { method: 'recovery_code' },
      { method: 'recovery_code' },
    ])
    const verified = await test.operator(await signInOperator(test, owner)).get('/v1/admin/audit-logs/verify')
    expect(await verified.json()).toMatchObject({ valid: true })
  })

  it('SEC-70: names the method of a recovery code in the specification as the API writes it', () => {
    const spec = readFileSync(new URL('../../../../SPEC.md', import.meta.url), 'utf8')
    const line = spec.split('\n').find((text) => text.startsWith('- `SEC-70` '))
    expect(line).toContain('`totp`, `recovery_code` or `passkey`')
  })

  it('validates the body', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await pendingSession(test, owner)
    for (const body of [{}, { code: '12345' }, { code: 'abc!!def' }, { code: '123456', extra: 1 }]) {
      const response = await test.operator(session).post(VERIFY, body)
      expect([response.status, await errorCode(response)]).toEqual([400, 'validation_failed'])
    }
    const stored = await test.deps.repositories.sessions.listByOperator(owner.operator.id)
    expect(stored).toHaveLength(1)
  })

  it('answers 401 without a session and 409 for a session that is already full', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    expect((await test.anonymous().post(VERIFY, { code: '123456' })).status).toBe(401)
    const full = await signInOperator(test, owner)
    const again = await test.operator(full).post(VERIFY, { code: '123456' })
    expect([again.status, await errorCode(again)]).toEqual([409, 'invalid_state'])
  })

  it('revokes a pending session after five wrong codes and records the block once', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await pendingSession(test, owner)
    const good = await nextTotpCode(test, owner.totpSecret ?? '')
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const refused = await test.operator(session).post(VERIFY, { code: wrongCode(good) })
      expect([refused.status, await errorCode(refused)]).toEqual([401, 'unauthenticated'])
    }
    expect((await test.operator(session).post(VERIFY, { code: good })).status).toBe(401)
    expect((await test.operator(session).get(SESSION)).status).toBe(401)
    expect(await test.deps.repositories.sessions.listByOperator(owner.operator.id)).toEqual([])
    const blocks = await auditEntries(test, 'auth.block')
    expect(blocks.map((entry) => [entry.details, entry.target, entry.outcome])).toEqual([
      [{ counter: 'mfa_session' }, { type: 'operator', id: owner.operator.id }, 'denied'],
    ])
    const next = await pendingSession(test, owner)
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    expect((await test.operator(next).post(VERIFY, { code })).status).toBe(200)
  })

  it('SEC-02: parallel guesses on one pending session cannot pass the right code after five failures', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await pendingSession(test, owner)
    const good = await nextTotpCode(test, owner.totpSecret ?? '')
    const held = holdSessionReservations(test, 5)
    const guesses = Promise.all(
      Array.from({ length: 12 }, () => test.operator(session).post(VERIFY, { code: wrongCode(good) })),
    )
    await held.reached
    const right = await test.operator(session).post(VERIFY, { code: good })
    held.release()
    const responses = [...(await guesses), right]
    held.restore()
    expect(held.count()).toBe(5)
    expect(right.status).toBe(401)
    expect(responses.map((response) => response.status)).not.toContain(200)
    expect(await auditEntries(test, 'auth.sign_in')).toEqual([])
    const after = await test.operator(session).post(VERIFY, { code: good })
    expect(after.status).toBe(401)
    expect((await auditEntries(test, 'auth.block')).map((entry) => entry.details)).toEqual([
      { counter: 'mfa_session' },
    ])
  })

  it('SEC-02: does not promote a pending session that was revoked while its code was checked', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await pendingSession(test, owner)
    const good = await nextTotpCode(test, owner.totpSecret ?? '')
    const service = test.deps.repositories.sessions
    const original = service.touch.bind(service)
    service.touch = async (...args) => {
      const version = await original(...args)
      await service.revoke(owner.operator.id, args[1].sessionId)
      return version
    }
    const refused = await test.operator(session).post(VERIFY, { code: good })
    service.touch = original
    expect([refused.status, await errorCode(refused)]).toEqual([401, 'unauthenticated'])
    expect(await service.listByOperator(owner.operator.id)).toEqual([])
  })

  it('keeps the failure count of a session across requests', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await pendingSession(test, owner)
    const good = await nextTotpCode(test, owner.totpSecret ?? '')
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await test.operator(session).post(VERIFY, { code: wrongCode(good) })
    }
    expect((await test.operator(session).post(VERIFY, { code: good })).status).toBe(200)
  })

  async function failAcrossSessions(
    test: AuthTestApplication,
    operator: SeededOperator,
    failures: number,
    device: string | null = null,
  ): Promise<void> {
    for (let attempt = 0; attempt < failures; attempt += 1) {
      test.clock.advance(1000)
      const session = await pendingSession(test, operator, device)
      const good = await currentTotpCode(test, operator.totpSecret ?? '')
      const refused = await test.operator(session).post(VERIFY, { code: wrongCode(good) })
      expect(refused.status).toBe(401)
    }
  }

  it('blocks verification for an account after ten failures, except with its trusted-device cookie', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const trusted = await signInOperator(test, owner)
    expect(trusted.device).not.toBeNull()
    await failAcrossSessions(test, owner, 10)
    const stranger = await pendingSession(test, owner)
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    const blocked = await test.operator(stranger).post(VERIFY, { code })
    expect([blocked.status, await errorCode(blocked)]).toEqual([429, 'rate_limited'])
    expect(blocked.headers.get('Retry-After')).toBe('900')
    const known = await pendingSession(test, owner, trusted.device)
    expect((await test.operator(known).post(VERIFY, { code })).status).toBe(200)
    const blocks = await auditEntries(test, 'auth.block')
    expect(blocks.map((entry) => entry.details)).toEqual([{ counter: 'mfa_account' }])
    test.clock.advance(900_000)
    const later = await pendingSession(test, owner)
    const fresh = await nextTotpCode(test, owner.totpSecret ?? '')
    expect((await test.operator(later).post(VERIFY, { code: fresh })).status).toBe(200)
  })

  it('does not count failures made with the trusted-device cookie towards the account block', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const trusted = await signInOperator(test, owner)
    await failAcrossSessions(test, owner, 11, trusted.device)
    const stranger = await pendingSession(test, owner)
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    expect((await test.operator(stranger).post(VERIFY, { code })).status).toBe(200)
  })

  it('does not apply the account block while the operator has no stored cookie', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    await failAcrossSessions(test, owner, 11)
    const session = await pendingSession(test, owner)
    const code = await nextTotpCode(test, owner.totpSecret ?? '')
    expect((await test.operator(session).post(VERIFY, { code })).status).toBe(200)
    expect(await auditEntries(test, 'auth.block')).toEqual([])
  })
})

describe('enrollment with a full session', () => {
  it('needs recent authentication', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    test.clock.advance(600_001)
    for (const [path, body] of [
      [ENROLL, undefined],
      [CONFIRM, { code: '123456' }],
      [RECOVERY, undefined],
      [DISABLE, undefined],
    ] as const) {
      const refused = await test.operator(session).post(path, body)
      expect([path, refused.status, await errorCode(refused)]).toEqual([path, 403, 'reauth_required'])
    }
  })

  it('stores a candidate that replaces nothing until it is confirmed', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, owner)
    const before = await test.deps.repositories.operators.get(owner.operator.id)
    const enrolled = await test.operator(session).post(ENROLL)
    expect(enrolled.status).toBe(200)
    const body = mfaEnrollResponseSchema.parse(await enrolled.json())
    expect(body.secret).not.toBe(owner.totpSecret)
    const uri = new URL(body.otpauthUri)
    expect(uri.host).toBe('totp')
    expect(decodeURIComponent(uri.pathname)).toBe(`/Ayumi test:${owner.email}`)
    expect(uri.searchParams.get('secret')).toBe(body.secret)
    expect(uri.searchParams.get('issuer')).toBe('Ayumi test')
    const after = await test.deps.repositories.operators.get(owner.operator.id)
    expect(after?.credentials.totp).toEqual(before?.credentials.totp)
    expect(after?.credentials.totpCandidate?.sealed).toMatch(/^f1\./)
    expect(JSON.stringify(after)).not.toContain(body.secret)
    const other = await signInOperator(test, owner)
    expect(other.state).toBe('full')
    expect(await auditEntries(test, 'auth.mfa.enroll')).toEqual([])
  })

  it('confirming replaces the secret and the recovery codes, re-issues this session and ends the others', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { secondFactor: true })
    const acting = await signInOperator(test, owner)
    const other = await signInOperator(test, owner)
    const { secret } = mfaEnrollResponseSchema.parse(await (await test.operator(acting).post(ENROLL)).json())
    const code = await nextTotpCode(test, secret)
    const confirmed = await test.operator(acting).post(CONFIRM, { code })
    expect(confirmed.status).toBe(200)
    const body = mfaConfirmResponseSchema.parse(await confirmed.json())
    expect(body.state).toBe('full')
    expect(new Set(body.recoveryCodes).size).toBe(10)
    expect(body.recoveryCodes[0]).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/)
    const token = cookieValue(confirmed, sessionCookieName(test)) ?? ''
    expect(token).not.toBe(acting.token)
    expect(cookieValue(confirmed, deviceCookieName(test))).toBeNull()
    expect((await test.operator(acting).get(SESSION)).status).toBe(401)
    expect((await test.operator(other).get(SESSION)).status).toBe(401)
    const reissued = await describeSession(test, token, acting.device)
    expect(reissued.sessionId).toBe(acting.sessionId)
    expect(reissued.csrf).toBe(acting.csrf)
    const left = await test.deps.repositories.sessions.listByOperator(owner.operator.id)
    expect(left.map((record) => record.sessionId)).toEqual([acting.sessionId])
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.credentials.totpCandidate).toBeUndefined()
    expect(stored?.credentials.sessionsValidAfter).toBe(test.clock.now())
    expect((await auditEntries(test, 'auth.mfa.enroll')).map((entry) => entry.details)).toEqual([
      { replaced: true },
    ])
    const old = await pendingSession(test, owner)
    const oldCode = await nextTotpCode(test, owner.totpSecret ?? '')
    expect((await test.operator(old).post(VERIFY, { code: oldCode })).status).toBe(401)
    expect((await test.operator(old).post(VERIFY, { code: owner.recoveryCodes[0] })).status).toBe(401)
    expect((await test.operator(old).post(VERIFY, { code: body.recoveryCodes[0] })).status).toBe(200)
    const renewed = await signInOperator(test, { ...owner, totpSecret: secret })
    expect(renewed.state).toBe('full')
  })

  it('refuses a wrong confirmation code and a confirmation without a candidate', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    const none = await test.operator(session).post(CONFIRM, { code: '123456' })
    expect([none.status, await errorCode(none)]).toEqual([409, 'invalid_state'])
    const { secret } = mfaEnrollResponseSchema.parse(await (await test.operator(session).post(ENROLL)).json())
    const good = await nextTotpCode(test, secret)
    const wrong = await test.operator(session).post(CONFIRM, { code: wrongCode(good) })
    expect([wrong.status, await errorCode(wrong)]).toEqual([400, 'validation_failed'])
    const notDigits = await test.operator(session).post(CONFIRM, { code: 'ABCDEFGH' })
    expect(notDigits.status).toBe(400)
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.operator.mfaEnrolled).toBe(false)
    expect((await test.operator(session).post(CONFIRM, { code: good })).status).toBe(200)
  })

  it('a second enrollment request replaces the earlier candidate', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test)
    const session = await signInOperator(test, owner)
    const first = mfaEnrollResponseSchema.parse(await (await test.operator(session).post(ENROLL)).json())
    const second = mfaEnrollResponseSchema.parse(await (await test.operator(session).post(ENROLL)).json())
    expect(second.secret).not.toBe(first.secret)
    const stale = await test.operator(session).post(CONFIRM, { code: await nextTotpCode(test, first.secret) })
    expect(stale.status).toBe(400)
    const good = await test
      .operator(session)
      .post(CONFIRM, { code: await currentTotpCode(test, second.secret) })
    expect(good.status).toBe(200)
  })
})

describe('recovery codes and switching the second factor off', () => {
  it('replaces the recovery codes and leaves the sessions alone', async () => {
    const test = await createAuthTestApplication()
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, owner)
    const other = await signInOperator(test, owner)
    const response = await test.operator(session).post(RECOVERY)
    expect(response.status).toBe(200)
    const { recoveryCodes } = recoveryCodesResponseSchema.parse(await response.json())
    expect(response.headers.getSetCookie()).toEqual([])
    expect((await test.operator(other).get(SESSION)).status).toBe(200)
    const pending = await pendingSession(test, owner)
    expect((await test.operator(pending).post(VERIFY, { code: owner.recoveryCodes[0] })).status).toBe(401)
    expect((await test.operator(pending).post(VERIFY, { code: recoveryCodes[9] })).status).toBe(200)
    expect(
      (await auditEntries(test, 'auth.recovery_codes.regenerate')).map((entry) => entry.outcome),
    ).toEqual(['success'])
  })

  it('answers 409 for recovery codes without a second factor', async () => {
    const test = await createAuthTestApplication()
    const session = await signInOperator(test, await seedOperator(test))
    const response = await test.operator(session).post(RECOVERY)
    expect([response.status, await errorCode(response)]).toEqual([409, 'invalid_state'])
    expect(await auditEntries(test, 'auth.recovery_codes.regenerate')).toEqual([])
  })

  it('switches the second factor off in optional mode, re-issues this session and ends the others', async () => {
    const test = await createAuthTestApplication({ mfa: 'optional' })
    const owner = await seedOperator(test, { secondFactor: true })
    const acting = await signInOperator(test, owner)
    const other = await signInOperator(test, owner)
    const response = await test.operator(acting).post(DISABLE)
    expect(response.status).toBe(204)
    const token = cookieValue(response, sessionCookieName(test)) ?? ''
    expect((await test.operator(acting).get(SESSION)).status).toBe(401)
    expect((await test.operator(other).get(SESSION)).status).toBe(401)
    expect((await describeSession(test, token)).state).toBe('full')
    expect(await test.deps.repositories.sessions.listByOperator(owner.operator.id)).toHaveLength(1)
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.operator.mfaEnrolled).toBe(false)
    expect(stored?.credentials.totp).toBeUndefined()
    expect(stored?.credentials.recoveryCodeHashes).toEqual([])
    expect((await auditEntries(test, 'auth.mfa.disable')).map((entry) => entry.outcome)).toEqual(['success'])
    const again = await test.operator(await describeSession(test, token)).post(DISABLE)
    expect([again.status, await errorCode(again)]).toEqual([409, 'invalid_state'])
  })

  it('answers 409 when the second factor is required', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test, { secondFactor: true })
    const session = await signInOperator(test, owner)
    const response = await test.operator(session).post(DISABLE)
    expect([response.status, await errorCode(response)]).toEqual([409, 'invalid_state'])
    const stored = await test.deps.repositories.operators.get(owner.operator.id)
    expect(stored?.operator.mfaEnrolled).toBe(true)
    expect(await auditEntries(test, 'auth.mfa.disable')).toEqual([])
  })

  it('forced enrollment yields working recovery codes', async () => {
    const test = await createAuthTestApplication({ mfa: 'required' })
    const owner = await seedOperator(test)
    const pending = await pendingSession(test, owner)
    const enrolled = await enrollSecondFactor(test, pending)
    const next = await pendingSession(test, owner)
    const verified = await test.operator(next).post(VERIFY, { code: enrolled.recoveryCodes[3] })
    expect(verified.status).toBe(200)
  })
})
