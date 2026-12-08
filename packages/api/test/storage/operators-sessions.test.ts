import type { ApiKey, Operator } from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import { ConditionFailedError } from '../../src/kernel/ports/document-store.js'
import type {
  DocumentInput,
  DocumentStore,
  PutCondition,
  StoredDocument,
} from '../../src/kernel/ports/document-store.js'
import { createApiKeysRepository } from '../../src/storage/api-keys.js'
import { createCredentialTokensRepository } from '../../src/storage/credential-tokens.js'
import { StorageLimitError } from '../../src/storage/documents.js'
import { keys } from '../../src/storage/keys.js'
import {
  LastOwnerError,
  OperatorEmailTakenError,
  createOperatorsRepository,
  createTrustedDevicesRepository,
} from '../../src/storage/operators.js'
import type { OperatorCredentials, OperatorsRepository } from '../../src/storage/operators.js'
import { createSessionsRepository } from '../../src/storage/sessions.js'
import type { SessionRecord } from '../../src/storage/sessions.js'
import { createThrottlesRepository } from '../../src/storage/throttles.js'
import { hex, operatorId, sessionId, ulidOf } from './fixtures.js'
import { describeEachStore } from './harness.js'
import type { StorageHarness } from './harness.js'

const HOUR_MS = 3_600_000
const CREDENTIALS: OperatorCredentials = { recoveryCodeHashes: [], trustedDevices: [] }

function operatorOf(index: number, changes: Partial<Operator> = {}): Operator {
  return {
    id: operatorId(index),
    email: `person${String(index)}@example.com`,
    displayName: `Person ${String(index)}`,
    role: 'editor',
    status: 'active',
    mfaEnrolled: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    version: 0,
    ...changes,
  }
}

function operatorsOf(harness: StorageHarness): OperatorsRepository {
  return createOperatorsRepository({
    store: harness.store,
    clock: harness.clock,
    emailKey: harness.secrets.keys.throttle,
  })
}

describeEachStore('operators repository', (open) => {
  it('creates an operator behind a unique e-mail index that holds no address', async () => {
    const harness = await open()
    const operators = operatorsOf(harness)
    const created = await operators.create(operatorOf(1), { ...CREDENTIALS, passwordHash: 'scrypt.x' })
    expect(created.operator.version).toBe(1)
    const index = await harness.store.inner.query('OPERATOR_EMAIL')
    expect(index.items).toHaveLength(1)
    expect(index.items[0]?.sk).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(index.items)).not.toContain('example.com')
    expect(await operators.findByEmail('PERSON1@example.com')).toEqual(created)
    expect(await operators.findByEmail('nobody@example.com')).toBeNull()
    expect(await operators.get(operatorId(1))).toEqual(created)
    const taken = operators.create(operatorOf(2, { email: 'person1@example.com' }), CREDENTIALS)
    await expect(taken).rejects.toBeInstanceOf(OperatorEmailTakenError)
    expect(await operators.get(operatorId(2))).toBeNull()
    const mixed = await operators.create(operatorOf(3, { email: 'Mixed@example.com' }), CREDENTIALS)
    expect(mixed.operator.email).toBe('mixed@example.com')
    expect((await operators.findByEmail('MIXED@example.com'))?.operator.id).toBe(operatorId(3))
  })

  it('reuses an index entry whose operator was never written', async () => {
    const harness = await open()
    const operators = operatorsOf(harness)
    harness.store.failNext('put', { when: (call) => call.pk === 'OPERATOR' })
    await expect(operators.create(operatorOf(1), CREDENTIALS)).rejects.toMatchObject({
      name: 'TransientStoreError',
    })
    const created = await operators.create(operatorOf(2, { email: 'person1@example.com' }), CREDENTIALS)
    expect((await operators.findByEmail('person1@example.com'))?.operator.id).toBe(created.operator.id)
  })

  it('counts active owners and active approvers from the operator list', async () => {
    const harness = await open()
    const operators = operatorsOf(harness)
    await operators.create(operatorOf(1, { role: 'owner' }), CREDENTIALS)
    await operators.create(operatorOf(2, { role: 'publisher' }), CREDENTIALS)
    await operators.create(operatorOf(3, { role: 'publisher', status: 'disabled' }), CREDENTIALS)
    await operators.create(operatorOf(4, { role: 'owner', status: 'invited' }), CREDENTIALS)
    await operators.create(operatorOf(5, { role: 'admin' }), CREDENTIALS)
    expect(await operators.counts()).toEqual({ total: 5, activeOwners: 1, activeApprovers: 2 })
  })

  it('writes the owner guard with its version before an operator change that affects owners', async () => {
    const harness = await open()
    const operators = operatorsOf(harness)
    const first = await operators.create(operatorOf(1, { role: 'owner' }), CREDENTIALS)
    const second = await operators.create(operatorOf(2, { role: 'owner' }), CREDENTIALS)
    expect((await harness.store.inner.get('OPERATOR_GUARD', 'OWNERS'))?.data).toMatchObject({
      activeOwners: 2,
    })
    harness.clock.advance(60_000)
    harness.store.resetCalls()
    const demoted = await operators.update(
      { operator: { ...second.operator, role: 'admin' }, credentials: second.credentials },
      1,
    )
    const puts = harness.store.calls.filter((call) => call.operation === 'put').map((call) => call.pk)
    expect(puts).toEqual(['OPERATOR_GUARD', 'OPERATOR'])
    expect(demoted.operator).toMatchObject({ role: 'admin', version: 2 })
    expect((await harness.store.inner.get('OPERATOR_GUARD', 'OWNERS'))?.data).toMatchObject({
      activeOwners: 1,
    })
    harness.clock.advance(60_000)
    const last = operators.update(
      { operator: { ...first.operator, status: 'disabled' }, credentials: first.credentials },
      1,
    )
    await expect(last).rejects.toBeInstanceOf(LastOwnerError)
    expect((await operators.get(operatorId(1)))?.operator.status).toBe('active')
    harness.store.resetCalls()
    await operators.update(
      { operator: { ...first.operator, displayName: 'Renamed' }, credentials: first.credentials },
      1,
    )
    expect(harness.store.calls.filter((call) => call.pk === 'OPERATOR_GUARD')).toHaveLength(0)
  })

  it('refuses an owner change while another one has reserved the guard and is not visible yet', async () => {
    const harness = await open()
    const operators = operatorsOf(harness)
    const first = await operators.create(operatorOf(1, { role: 'owner' }), CREDENTIALS)
    const second = await operators.create(operatorOf(2, { role: 'owner' }), CREDENTIALS)
    harness.store.failNext('put', { when: (call) => call.pk === 'OPERATOR' })
    await expect(
      operators.update({ operator: { ...first.operator, role: 'admin' }, credentials: first.credentials }, 1),
    ).rejects.toMatchObject({ name: 'TransientStoreError' })
    const racing = operators.update(
      { operator: { ...second.operator, role: 'admin' }, credentials: second.credentials },
      1,
    )
    await expect(racing).rejects.toMatchObject({ name: 'TransientStoreError' })
    expect((await operators.counts()).activeOwners).toBe(2)
    harness.clock.advance(30_000)
    await operators.update(
      { operator: { ...second.operator, role: 'admin' }, credentials: second.credentials },
      1,
    )
    expect((await operators.counts()).activeOwners).toBe(1)
    expect((await harness.store.inner.get('OPERATOR_GUARD', 'OWNERS'))?.data).toMatchObject({
      activeOwners: 1,
    })
  })

  it('checks the version on update and removal, and frees the e-mail address on removal', async () => {
    const harness = await open()
    const operators = operatorsOf(harness)
    const created = await operators.create(operatorOf(1, { status: 'invited' }), CREDENTIALS)
    await expect(operators.update(created, 5)).rejects.toBeInstanceOf(ConditionFailedError)
    await expect(
      operators.update(
        { operator: { ...created.operator, email: 'other@example.com' }, credentials: CREDENTIALS },
        1,
      ),
    ).rejects.toBeInstanceOf(TypeError)
    await expect(operators.remove(operatorId(1), 5)).rejects.toBeInstanceOf(ConditionFailedError)
    await operators.remove(operatorId(1), 1)
    expect(await operators.get(operatorId(1))).toBeNull()
    expect(await operators.findByEmail('person1@example.com')).toBeNull()
    expect((await harness.store.inner.query('OPERATOR_EMAIL')).items).toHaveLength(0)
    await operators.create(operatorOf(2, { email: 'person1@example.com' }), CREDENTIALS)
  })

  it('holds at most 200 operators and refuses credentials of an unknown form', async () => {
    const harness = await open()
    const operators = operatorsOf(harness)
    const seeded = []
    for (let index = 1; index <= 200; index += 1) {
      const { version: _version, ...operator } = operatorOf(index)
      seeded.push({ ...keys.operator(operatorId(index)), data: { operator, credentials: CREDENTIALS } })
    }
    await harness.store.inner.batchPut(seeded)
    await expect(operators.create(operatorOf(201), CREDENTIALS)).rejects.toBeInstanceOf(StorageLimitError)
    const extra = { ...CREDENTIALS, password: 'plain' } as unknown as OperatorCredentials
    await expect(operators.update({ operator: operatorOf(1), credentials: extra }, 1)).rejects.toMatchObject({
      name: 'ZodError',
    })
  })

  it('keeps at most 10 trusted devices, dropping the oldest', async () => {
    const harness = await open()
    const operators = operatorsOf(harness)
    const devices = createTrustedDevicesRepository({ operators, clock: harness.clock })
    const created = await operators.create(operatorOf(1), CREDENTIALS)
    expect(devices.hasEverStored(created)).toBe(false)
    const hashes = Array.from({ length: 11 }, (_, index) => index.toString(16).padStart(64, '0'))
    for (const hash of hashes) {
      harness.clock.advance(1000)
      await devices.add(operatorId(1), hash)
    }
    await devices.add(operatorId(1), hashes[5] ?? '')
    const stored = await operators.get(operatorId(1))
    if (stored === null) throw new Error('the operator is missing')
    expect(stored.credentials.trustedDevices).toHaveLength(10)
    expect(devices.isTrusted(stored, hashes[0] ?? '')).toBe(false)
    expect(devices.isTrusted(stored, hashes[10] ?? '')).toBe(true)
    expect(devices.isTrusted(stored, hashes[5] ?? '')).toBe(true)
    expect(devices.isTrusted(stored, hex('f'))).toBe(false)
    expect(devices.hasEverStored(stored)).toBe(true)
    await expect(devices.add(operatorId(1), 'not-a-hash')).rejects.toMatchObject({ name: 'ZodError' })
    await devices.clear(operatorId(1))
    const cleared = await operators.get(operatorId(1))
    if (cleared === null) throw new Error('the operator is missing')
    expect(cleared.credentials.trustedDevices).toEqual([])
    expect(devices.hasEverStored(cleared)).toBe(true)
    harness.clock.advance(90 * 86_400_000)
    expect(devices.hasEverStored(stored)).toBe(true)
    await devices.clear(operatorId(9))
  })
})

function sessionOf(index: number, nowMs: number, changes: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionId: sessionId(index),
    operatorId: operatorId(1),
    state: 'full',
    createdAt: nowMs,
    tokenIssuedAt: nowMs,
    lastSeenAt: nowMs,
    absoluteExpiresAt: nowMs + 12 * HOUR_MS,
    authenticatedAt: nowMs,
    failures: 0,
    ...changes,
  }
}

describeEachStore('sessions repository', (open) => {
  it('stores a session under the hash of its token, index first, and expires both', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS / 2)
    const puts = harness.store.calls.filter((call) => call.operation === 'put').map((call) => call.pk)
    expect(puts).toEqual([`OPERATOR_SESSIONS#${operatorId(1)}`, `SESSION#${hex('a')}`])
    harness.store.resetCalls()
    expect(await sessions.find(hex('a'))).toEqual({ value: sessionOf(1, now), version: 1 })
    expect(harness.store.counts()).toMatchObject({ get: 1, put: 0 })
    expect(await sessions.find(hex('b'))).toBeNull()
    expect(await sessions.listByOperator(operatorId(1))).toEqual([
      {
        sessionId: sessionId(1),
        tokenHash: hex('a'),
        state: 'full',
        createdAt: now,
        lastSeenAt: now,
        expiresAt: now + HOUR_MS / 2,
      },
    ])
    await expect(sessions.create(hex('a'), sessionOf(2, now), now + HOUR_MS)).rejects.toBeInstanceOf(
      ConditionFailedError,
    )
    harness.clock.advance(HOUR_MS / 2)
    expect(await sessions.find(hex('a'))).toBeNull()
    expect(await sessions.listByOperator(operatorId(1))).toEqual([])
  })

  it('extends a session and re-issues its token without changing the session id', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS / 2)
    harness.clock.advance(60_000)
    const touched = sessionOf(1, now, { lastSeenAt: now + 60_000 })
    expect(await sessions.touch(hex('a'), touched, now + 60_000 + HOUR_MS / 2, { ifVersion: 1 })).toBe(2)
    await expect(sessions.touch(hex('a'), touched, now + HOUR_MS, { ifVersion: 1 })).rejects.toBeInstanceOf(
      ConditionFailedError,
    )
    harness.clock.advance(HOUR_MS / 2 - 1000)
    expect((await sessions.find(hex('a')))?.value.lastSeenAt).toBe(now + 60_000)
    const rotated = sessionOf(1, now, { tokenIssuedAt: harness.clock.now(), state: 'full' })
    await expect(
      sessions.rotate(
        { tokenHash: hex('a'), version: 1 },
        hex('b'),
        rotated,
        harness.clock.now() + HOUR_MS / 2,
      ),
    ).rejects.toBeInstanceOf(ConditionFailedError)
    expect(await sessions.find(hex('b'))).toBeNull()
    await sessions.rotate(
      { tokenHash: hex('a'), version: 2 },
      hex('b'),
      rotated,
      harness.clock.now() + HOUR_MS / 2,
    )
    expect(await sessions.find(hex('a'))).toBeNull()
    expect((await sessions.find(hex('b')))?.value).toEqual(rotated)
    const listed = await sessions.listByOperator(operatorId(1))
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ sessionId: sessionId(1), tokenHash: hex('b') })
  })

  it('does not rotate a session that was revoked in the meantime', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS)
    await sessions.revoke(operatorId(1), sessionId(1))
    const rotated = sessionOf(1, now, { state: 'full' })
    await expect(
      sessions.rotate({ tokenHash: hex('a'), version: 1 }, hex('b'), rotated, now + HOUR_MS),
    ).rejects.toBeInstanceOf(ConditionFailedError)
    expect(await sessions.find(hex('b'))).toBeNull()
    expect(await sessions.listByOperator(operatorId(1))).toEqual([])
  })

  it('revokes one session, or every session but the acting one', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS)
    await sessions.create(hex('b'), sessionOf(2, now), now + HOUR_MS)
    await sessions.create(hex('c'), sessionOf(3, now), now + HOUR_MS)
    await sessions.create(hex('d'), sessionOf(4, now, { operatorId: operatorId(2) }), now + HOUR_MS)
    expect(await sessions.revoke(operatorId(1), sessionId(2))).toBe(true)
    expect(await sessions.revoke(operatorId(1), sessionId(2))).toBe(false)
    expect(await sessions.revoke(operatorId(1), sessionId(4))).toBe(false)
    expect(await sessions.find(hex('b'))).toBeNull()
    expect(await sessions.revokeAll(operatorId(1), { except: sessionId(3) })).toBe(1)
    expect(await sessions.find(hex('a'))).toBeNull()
    expect(await sessions.find(hex('c'))).not.toBeNull()
    expect(await sessions.revokeAll(operatorId(1))).toBe(1)
    expect(await sessions.listByOperator(operatorId(1))).toEqual([])
    expect(await sessions.find(hex('d'))).not.toBeNull()
  })

  it('refuses a record of an unknown form', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    const withToken = { ...sessionOf(1, now), token: 'plain' } as unknown as SessionRecord
    await expect(sessions.create(hex('a'), withToken, now + HOUR_MS)).rejects.toMatchObject({
      name: 'ZodError',
    })
    await expect(sessions.create('short', sessionOf(1, now), now + HOUR_MS)).rejects.toMatchObject({
      name: 'ZodError',
    })
    expect(harness.store.calls).toHaveLength(0)
  })

  it('does not bring back the index of a session revoked between the two writes of a touch', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS)
    const racing = createSessionsRepository({
      store: afterPut(harness.store, `SESSION#${hex('a')}`, async () => {
        expect(await sessions.revoke(operatorId(1), sessionId(1))).toBe(true)
      }),
    })
    const touched = sessionOf(1, now, { lastSeenAt: now + 60_000 })
    expect(await racing.touch(hex('a'), touched, now + HOUR_MS, { ifVersion: 1 })).toBe(2)
    expect(await sessions.find(hex('a'))).toBeNull()
    expect(await sessions.listByOperator(operatorId(1))).toEqual([])
  })

  it('does not point the index back at the old token when a rotation lands between the two writes', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS)
    const rotated = sessionOf(1, now, { tokenIssuedAt: now + 1 })
    const racing = createSessionsRepository({
      store: afterPut(harness.store, `SESSION#${hex('a')}`, async () => {
        await sessions.rotate({ tokenHash: hex('a'), version: 2 }, hex('b'), rotated, now + HOUR_MS)
      }),
    })
    const touched = sessionOf(1, now, { lastSeenAt: now + 60_000 })
    await racing.touch(hex('a'), touched, now + HOUR_MS, { ifVersion: 1 })
    const listed = await sessions.listByOperator(operatorId(1))
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ sessionId: sessionId(1), tokenHash: hex('b') })
    expect(await sessions.revoke(operatorId(1), sessionId(1))).toBe(true)
    expect(await sessions.find(hex('b'))).toBeNull()
    expect(await sessions.listByOperator(operatorId(1))).toEqual([])
  })

  it.each(['delete', 'put'] as const)(
    'SEC-04: a revoke between two steps of a rotation (after its %s) is not undone',
    async (operation) => {
      const harness = await open()
      const sessions = createSessionsRepository({ store: harness.store })
      const now = harness.clock.now()
      await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS)
      const pk = operation === 'delete' ? `SESSION#${hex('a')}` : `SESSION#${hex('b')}`
      const racing = createSessionsRepository({
        store: afterCall(harness.store, operation, pk, async () => {
          expect(await sessions.revoke(operatorId(1), sessionId(1))).toBe(true)
        }),
      })
      const rotated = sessionOf(1, now, { tokenIssuedAt: now + 1 })
      await expect(
        racing.rotate({ tokenHash: hex('a'), version: 1 }, hex('b'), rotated, now + HOUR_MS),
      ).rejects.toBeInstanceOf(ConditionFailedError)
      expect(await sessions.find(hex('a'))).toBeNull()
      expect(await sessions.find(hex('b'))).toBeNull()
      expect(await sessions.listByOperator(operatorId(1))).toEqual([])
    },
  )

  it('SEC-04: a revoke that lands after a rotation replaced the index removes the new token', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS)
    const racing = createSessionsRepository({
      store: afterCall(harness.store, 'put', `OPERATOR_SESSIONS#${operatorId(1)}`, async () => {
        expect(await sessions.revoke(operatorId(1), sessionId(1))).toBe(true)
      }),
    })
    const rotated = sessionOf(1, now, { tokenIssuedAt: now + 1 })
    await racing.rotate({ tokenHash: hex('a'), version: 1 }, hex('b'), rotated, now + HOUR_MS)
    expect(await sessions.find(hex('b'))).toBeNull()
    expect(await sessions.listByOperator(operatorId(1))).toEqual([])
  })

  it('SEC-04: a rotation that lands while a revoke reads the index is revoked as well', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS)
    const rotated = sessionOf(1, now, { tokenIssuedAt: now + 1 })
    const racing = createSessionsRepository({
      store: afterCall(harness.store, 'get', `OPERATOR_SESSIONS#${operatorId(1)}`, async () => {
        await sessions.rotate({ tokenHash: hex('a'), version: 1 }, hex('b'), rotated, now + HOUR_MS)
      }),
    })
    expect(await racing.revoke(operatorId(1), sessionId(1))).toBe(true)
    expect(await sessions.find(hex('a'))).toBeNull()
    expect(await sessions.find(hex('b'))).toBeNull()
    expect(await sessions.listByOperator(operatorId(1))).toEqual([])
  })

  it('does not rotate a token that the index no longer names', async () => {
    const harness = await open()
    const sessions = createSessionsRepository({ store: harness.store })
    const now = harness.clock.now()
    await sessions.create(hex('a'), sessionOf(1, now), now + HOUR_MS)
    await sessions.rotate({ tokenHash: hex('a'), version: 1 }, hex('b'), sessionOf(1, now), now + HOUR_MS)
    await harness.store.put({ ...keys.session(hex('a')), data: sessionOf(1, now) })
    await expect(
      sessions.rotate({ tokenHash: hex('a'), version: 1 }, hex('c'), sessionOf(1, now), now + HOUR_MS),
    ).rejects.toBeInstanceOf(ConditionFailedError)
    expect(await sessions.find(hex('c'))).toBeNull()
    expect((await sessions.listByOperator(operatorId(1)))[0]?.tokenHash).toBe(hex('b'))
  })
})

function afterCall(
  store: DocumentStore,
  operation: 'get' | 'put' | 'delete',
  pk: string,
  interleave: () => Promise<void>,
): DocumentStore {
  let pending = true
  async function after<R>(key: string, called: string, result: R): Promise<R> {
    if (pending && called === operation && key === pk) {
      pending = false
      await interleave()
    }
    return result
  }
  return {
    ...store,
    get: async (key, sk) => after(key, 'get', await store.get(key, sk)),
    delete: async (key, sk, condition) => {
      await store.delete(key, sk, condition)
      await after(key, 'delete', undefined)
    },
    query: (key, options) => store.query(key, options),
    put: async (doc, condition) => after(doc.pk, 'put', await store.put(doc, condition)),
  }
}

function afterPut(store: DocumentStore, pk: string, interleave: () => Promise<void>): DocumentStore {
  let pending = true
  return {
    ...store,
    get: (key, sk) => store.get(key, sk),
    delete: (key, sk, condition) => store.delete(key, sk, condition),
    query: (key, options) => store.query(key, options),
    async put<T>(doc: DocumentInput<T>, condition?: PutCondition): Promise<StoredDocument<T>> {
      const written = await store.put(doc, condition)
      if (pending && doc.pk === pk) {
        pending = false
        await interleave()
      }
      return written
    },
  }
}

function apiKeyOf(index: number, nowMs: number, changes: Partial<ApiKey> = {}): ApiKey {
  return {
    id: `key_${ulidOf(index)}`,
    name: `Key ${String(index)}`,
    scopes: ['events:write'],
    createdBy: operatorId(1),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + 30 * 24 * HOUR_MS).toISOString(),
    ...changes,
  }
}

describeEachStore('API keys, credential tokens and throttles', (open) => {
  it('stores an API key with the digest of its secret and reads it with one get', async () => {
    const harness = await open()
    const apiKeys = createApiKeysRepository({ store: harness.store, clock: harness.clock })
    const now = harness.clock.now()
    await apiKeys.create(apiKeyOf(1, now), hex('a'))
    harness.store.resetCalls()
    expect(await apiKeys.get(`key_${ulidOf(1)}`)).toEqual({
      value: { key: apiKeyOf(1, now), secretHash: hex('a') },
      version: 1,
    })
    expect(harness.store.counts()).toMatchObject({ get: 1, query: 0 })
    expect(await apiKeys.get(`key_${ulidOf(2)}`)).toBeNull()
    await expect(apiKeys.get('not-a-key')).rejects.toMatchObject({ name: 'StorageKeyError' })
    expect(await apiKeys.list()).toEqual([apiKeyOf(1, now)])
    await expect(apiKeys.create(apiKeyOf(1, now), hex('a'))).rejects.toBeInstanceOf(ConditionFailedError)
    await expect(apiKeys.create(apiKeyOf(2, now), 'plain-secret')).rejects.toMatchObject({ name: 'ZodError' })
  })

  it('revokes once and writes the last-used day only when it changes', async () => {
    const harness = await open()
    const apiKeys = createApiKeysRepository({ store: harness.store, clock: harness.clock })
    const now = harness.clock.now()
    const id = `key_${ulidOf(1)}`
    await apiKeys.create(apiKeyOf(1, now), hex('a'))
    expect(await apiKeys.markUsed(id, '20261201', 1)).toBe(true)
    harness.store.resetCalls()
    expect(await apiKeys.markUsed(id, '20261201', 2)).toBe(false)
    expect(harness.store.writes()).toBe(0)
    expect(await apiKeys.markUsed(id, '20261202', 1)).toBe(false)
    expect((await apiKeys.get(id))?.value.key.lastUsedDay).toBe('20261201')
    const revokedAt = new Date(now).toISOString()
    expect(await apiKeys.revoke(id, revokedAt)).toBe(true)
    expect(await apiKeys.revoke(id, revokedAt)).toBe(false)
    expect(await apiKeys.revoke(`key_${ulidOf(9)}`, revokedAt)).toBe(false)
    expect((await apiKeys.get(id))?.value.key).toMatchObject({ revokedAt, lastUsedDay: '20261201' })
  })

  it('allows 50 keys that are neither revoked nor expired', async () => {
    const harness = await open()
    const apiKeys = createApiKeysRepository({ store: harness.store, clock: harness.clock })
    const now = harness.clock.now()
    const seeded = []
    for (let index = 1; index <= 50; index += 1) {
      seeded.push({
        ...keys.apiKey(ulidOf(index)),
        data: { key: apiKeyOf(index, now), secretHash: hex('a') },
      })
    }
    const revoked = apiKeyOf(60, now, { revokedAt: new Date(now).toISOString() })
    const expired = apiKeyOf(61, now - 60 * 24 * HOUR_MS)
    seeded.push({ ...keys.apiKey(ulidOf(60)), data: { key: revoked, secretHash: hex('a') } })
    seeded.push({ ...keys.apiKey(ulidOf(61)), data: { key: expired, secretHash: hex('a') } })
    await harness.store.inner.batchPut(seeded)
    await expect(apiKeys.create(apiKeyOf(70, now), hex('b'))).rejects.toBeInstanceOf(StorageLimitError)
    await apiKeys.revoke(`key_${ulidOf(1)}`, new Date(now).toISOString())
    await apiKeys.create(apiKeyOf(70, now), hex('b'))
    expect(await apiKeys.list()).toHaveLength(53)
  })

  it('keeps a credential token for 72 hours and lets exactly one redemption consume it', async () => {
    const harness = await open()
    const tokens = createCredentialTokensRepository({ store: harness.store })
    const now = harness.clock.now()
    const token = {
      kind: 'invitation' as const,
      operatorId: operatorId(2),
      issuedBy: operatorId(1),
      issuedAt: now,
    }
    expect(await tokens.issue(hex('a'), token)).toEqual({ expiresAtMs: now + 72 * HOUR_MS })
    await expect(tokens.issue(hex('a'), token)).rejects.toBeInstanceOf(ConditionFailedError)
    const found = await tokens.find(hex('a'))
    expect(found).toEqual({ value: token, version: 1, expiresAtMs: now + 72 * HOUR_MS })
    expect(JSON.stringify(await harness.store.inner.get(`CREDENTIAL#${hex('a')}`, 'T'))).not.toContain(
      'example',
    )
    const results = await Promise.all([tokens.consume(hex('a'), 1), tokens.consume(hex('a'), 1)])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await tokens.find(hex('a'))).toBeNull()
    await tokens.issue(hex('b'), { ...token, kind: 'reset' })
    harness.clock.advance(72 * HOUR_MS - 1000)
    expect(await tokens.find(hex('b'))).not.toBeNull()
    harness.clock.advance(1000)
    expect(await tokens.find(hex('b'))).toBeNull()
    await tokens.issue(hex('c'), { ...token, issuedAt: harness.clock.now() })
    await tokens.discard(hex('c'))
    expect(await tokens.find(hex('c'))).toBeNull()
  })

  it('counts throttle hits under a keyed hash for the window of the first hit', async () => {
    const harness = await open()
    const throttles = createThrottlesRepository({
      store: harness.store,
      clock: harness.clock,
      throttleKey: harness.secrets.keys.throttle,
    })
    const window = 15 * 60 * 1000
    expect(await throttles.count('account', 'person@example.com')).toBe(0)
    await throttles.hit('account', 'person@example.com', window)
    harness.clock.advance(window - 1000)
    await throttles.hit('account', 'person@example.com', window)
    expect(harness.store.counts()).toMatchObject({ increment: 2, put: 0 })
    expect(await throttles.count('account', 'person@example.com')).toBe(2)
    expect(await throttles.count('account', 'other@example.com')).toBe(0)
    expect(await throttles.count('address', 'person@example.com')).toBe(0)
    const stored = await harness.store.inner.query(
      harness.store.calls.find((call) => call.operation === 'increment')?.pk ?? '',
    )
    expect(stored.items[0]?.pk).toMatch(/^THROTTLE#account#[0-9a-f]{64}$/)
    expect(JSON.stringify(stored)).not.toContain('person')
    harness.clock.advance(1000)
    expect(await throttles.count('account', 'person@example.com')).toBe(0)
    await throttles.hit('account', 'person@example.com', window)
    expect(await throttles.count('account', 'person@example.com')).toBe(1)
    await throttles.clear('account', 'person@example.com')
    expect(await throttles.count('account', 'person@example.com')).toBe(0)
    await expect(throttles.hit('account', 'x', 25 * HOUR_MS)).rejects.toMatchObject({
      name: 'StorageKeyError',
    })
    await expect(throttles.hit('Bad Kind', 'x', window)).rejects.toMatchObject({ name: 'StorageKeyError' })
    await expect(throttles.hit('account', '', window)).rejects.toBeInstanceOf(TypeError)
  })
})
