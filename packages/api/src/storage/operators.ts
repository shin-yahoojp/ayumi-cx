import {
  MAX_OPERATORS,
  MAX_PASSKEYS,
  MAX_PASSKEY_TRANSPORTS,
  PASSKEY_TRANSPORTS,
  passkeyIdSchema,
  passkeyNameSchema,
  SHA256_HEX_PATTERN,
  constantTimeEqual,
  hasPermission,
  operatorIdSchema,
  operatorSchema,
} from '@ayumi-cx/core'
import type { Operator } from '@ayumi-cx/core'
import { z } from 'zod'
import type { Clock } from '../kernel/ports/clock.js'
import { ConditionFailedError } from '../kernel/ports/document-store.js'
import type { DocumentStore, StoredDocument } from '../kernel/ports/document-store.js'
import {
  StorageLimitError,
  StoredDataError,
  ignoreConflict,
  keyedHashHex,
  queryAll,
  retryOnConflict,
} from './documents.js'
import { keys } from './keys.js'
import { DEVICE_COOKIE_MAX_AGE_SECONDS } from '../kernel/security/cookies.js'

export const MAX_TRUSTED_DEVICES = 10
export const TRUSTED_DEVICE_LIFETIME_MS = DEVICE_COOKIE_MAX_AGE_SECONDS * 1000
export const OWNER_GUARD_SETTLE_MS = 30_000

const hashSchema = z.string().regex(SHA256_HEX_PATTERN)

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const base64UrlSchema = (minUnits: number, maxUnits: number) =>
  z.string().min(minUnits).max(maxUnits).regex(BASE64URL_PATTERN)
const coordinateSchema = base64UrlSchema(43, 43)

export const storedPasskeyKeySchema = z.discriminatedUnion('kty', [
  z.strictObject({ kty: z.literal('EC'), crv: z.literal('P-256'), x: coordinateSchema, y: coordinateSchema }),
  z.strictObject({ kty: z.literal('OKP'), crv: z.literal('Ed25519'), x: coordinateSchema }),
  z.strictObject({ kty: z.literal('RSA'), n: base64UrlSchema(342, 683), e: base64UrlSchema(2, 11) }),
])

export const storedPasskeySchema = z.strictObject({
  id: passkeyIdSchema,
  name: passkeyNameSchema,
  credentialId: base64UrlSchema(22, 1364),
  publicKey: storedPasskeyKeySchema,
  alg: z.union([z.literal(-7), z.literal(-8), z.literal(-257)]),
  signCount: z.int().min(0).max(0xffff_ffff),
  transports: z.array(z.enum(PASSKEY_TRANSPORTS)).max(MAX_PASSKEY_TRANSPORTS),
  backupEligible: z.boolean(),
  backedUp: z.boolean(),
  createdAt: z.int().min(0),
  lastUsedAt: z.int().min(0).optional(),
})

export type StoredPasskey = z.infer<typeof storedPasskeySchema>

export const operatorCredentialsSchema = z.strictObject({
  passwordHash: z.string().min(1).max(512).optional(),
  totp: z
    .strictObject({ sealed: z.string().min(1).max(512), lastStep: z.int().min(0).nullable() })
    .optional(),
  totpCandidate: z.strictObject({ sealed: z.string().min(1).max(512) }).optional(),
  recoveryCodeHashes: z.array(hashSchema).max(10),
  trustedDevices: z
    .array(z.strictObject({ hash: hashSchema, addedAt: z.int().min(0) }))
    .max(MAX_TRUSTED_DEVICES),
  trustedDeviceStored: z.literal(true).optional(),
  sessionsValidAfter: z.int().min(0).optional(),
  pendingTokenHash: hashSchema.optional(),
  passkeyUserHandle: base64UrlSchema(43, 43).optional(),
  passkeys: z.array(storedPasskeySchema).max(MAX_PASSKEYS).optional(),
})

export type OperatorCredentials = z.infer<typeof operatorCredentialsSchema>

export interface StoredOperator {
  readonly operator: Operator
  readonly credentials: OperatorCredentials
}

export interface OperatorCounts {
  readonly total: number
  readonly activeOwners: number
  readonly activeApprovers: number
}

export class OperatorEmailTakenError extends Error {
  override readonly name = 'OperatorEmailTakenError'

  constructor() {
    super('another operator already has this e-mail address')
  }
}

export class LastOwnerError extends Error {
  override readonly name = 'LastOwnerError'

  constructor() {
    super('the last active owner cannot be disabled or demoted')
  }
}

export interface OperatorsRepository {
  get(id: string): Promise<StoredOperator | null>
  findByEmail(email: string): Promise<StoredOperator | null>
  list(): Promise<StoredOperator[]>
  counts(): Promise<OperatorCounts>
  create(operator: Operator, credentials: OperatorCredentials): Promise<StoredOperator>
  update(next: StoredOperator, ifVersion: number): Promise<StoredOperator>
  remove(id: string, ifVersion: number): Promise<void>
}

export function liveTrustedDevices(
  credentials: OperatorCredentials,
  nowMs: number,
): OperatorCredentials['trustedDevices'] {
  return credentials.trustedDevices.filter((device) => nowMs - device.addedAt < TRUSTED_DEVICE_LIFETIME_MS)
}

export interface TrustedDevicesRepository {
  isTrusted(stored: StoredOperator, deviceHash: string): boolean
  hasEverStored(stored: StoredOperator): boolean
  add(operatorId: string, deviceHash: string): Promise<void>
  clear(operatorId: string): Promise<void>
}

export interface OperatorsDependencies {
  readonly store: DocumentStore
  readonly clock: Clock
  readonly emailKey: CryptoKey
}

const storedOperatorSchema = z.strictObject({
  operator: operatorSchema.omit({ version: true }),
  credentials: operatorCredentialsSchema,
})
const emailIndexSchema = z.strictObject({ operatorId: operatorIdSchema })
const ownerGuardSchema = z.strictObject({
  activeOwners: z.int().min(0),
  operatorId: operatorIdSchema,
  at: z.int().min(0),
})

function toStored(doc: StoredDocument<unknown>): StoredOperator {
  const parsed = storedOperatorSchema.safeParse(doc.data)
  if (!parsed.success || parsed.data.operator.id !== doc.sk) throw new StoredDataError('operator')
  return { operator: { ...parsed.data.operator, version: doc.version }, credentials: parsed.data.credentials }
}

function dataOf(stored: StoredOperator): z.infer<typeof storedOperatorSchema> {
  const { version: _version, ...operator } = stored.operator
  return storedOperatorSchema.parse({ operator, credentials: stored.credentials })
}

function isActiveOwner(operator: Operator | undefined): boolean {
  return operator?.role === 'owner' && operator.status === 'active'
}

export function countOperators(operators: readonly StoredOperator[]): OperatorCounts {
  const active = operators.filter((stored) => stored.operator.status === 'active')
  return {
    total: operators.length,
    activeOwners: active.filter((stored) => stored.operator.role === 'owner').length,
    activeApprovers: active.filter((stored) => hasPermission(stored.operator.role, 'campaign:approve'))
      .length,
  }
}

export function createOperatorsRepository(deps: OperatorsDependencies): OperatorsRepository {
  const { store, clock } = deps

  async function emailKeyOf(email: string): Promise<{ pk: string; sk: string }> {
    return keys.operatorEmail(await keyedHashHex(deps.emailKey, email.toLowerCase()))
  }

  async function get(id: string): Promise<StoredOperator | null> {
    const key = keys.operator(id)
    const doc = await store.get<unknown>(key.pk, key.sk)
    return doc === null ? null : toStored(doc)
  }

  async function list(): Promise<StoredOperator[]> {
    return (await queryAll(store, keys.operators())).map(toStored)
  }

  async function claimEmail(operator: Operator): Promise<void> {
    const key = await emailKeyOf(operator.email)
    const data = { operatorId: operator.id }
    if (await ignoreConflict(() => store.put({ ...key, data }, { ifAbsent: true }))) return
    const doc = await store.get<unknown>(key.pk, key.sk)
    if (doc === null) {
      await store.put({ ...key, data }, { ifAbsent: true })
      return
    }
    const claim = emailIndexSchema.safeParse(doc.data)
    if (claim.success && claim.data.operatorId === operator.id) return
    if (claim.success && (await get(claim.data.operatorId)) !== null) throw new OperatorEmailTakenError()
    await store.put({ ...key, data }, { ifVersion: doc.version })
  }

  async function guardOwners(previous: Operator | undefined, next: Operator | undefined): Promise<void> {
    const change = (isActiveOwner(next) ? 1 : 0) - (isActiveOwner(previous) ? 1 : 0)
    const operatorId = next?.id ?? previous?.id
    if (change === 0 || operatorId === undefined) return
    await retryOnConflict(async () => {
      const key = keys.ownerGuard()
      const doc = await store.get<unknown>(key.pk, key.sk)
      const listed = countOperators(await list()).activeOwners
      const guard = doc === null ? null : ownerGuardSchema.safeParse(doc.data)
      const unsettled =
        guard?.success === true &&
        guard.data.operatorId !== operatorId &&
        guard.data.activeOwners !== listed &&
        clock.now() - guard.data.at < OWNER_GUARD_SETTLE_MS
      // Another owner change has reserved the guard and is not visible in the list yet.
      if (unsettled) throw new ConditionFailedError()
      const activeOwners = listed + change
      if (activeOwners < 1) throw new LastOwnerError()
      const data = { activeOwners, operatorId, at: clock.now() }
      await store.put({ ...key, data }, doc === null ? { ifAbsent: true } : { ifVersion: doc.version })
    })
  }

  return {
    get,
    list,

    async findByEmail(email): Promise<StoredOperator | null> {
      const key = await emailKeyOf(email)
      const doc = await store.get<unknown>(key.pk, key.sk)
      if (doc === null) return null
      const claim = emailIndexSchema.safeParse(doc.data)
      if (!claim.success) return null
      const stored = await get(claim.data.operatorId)
      return stored !== null && stored.operator.email === email.toLowerCase() ? stored : null
    },

    async counts(): Promise<OperatorCounts> {
      return countOperators(await list())
    },

    async create(operator, credentials): Promise<StoredOperator> {
      const data = dataOf({ operator, credentials })
      const normalized: Operator = { ...data.operator, version: 0 }
      if ((await list()).length >= MAX_OPERATORS) throw new StorageLimitError('operators')
      await claimEmail(normalized)
      await guardOwners(undefined, normalized)
      const saved = await store.put({ ...keys.operator(normalized.id), data }, { ifAbsent: true })
      return { operator: { ...data.operator, version: saved.version }, credentials: data.credentials }
    },

    async update(next, ifVersion): Promise<StoredOperator> {
      const data = dataOf(next)
      const previous = await get(next.operator.id)
      if (previous === null || previous.operator.version !== ifVersion) throw new ConditionFailedError()
      if (previous.operator.email !== data.operator.email) {
        throw new TypeError('the e-mail address of an operator does not change')
      }
      await guardOwners(previous.operator, { ...data.operator, version: ifVersion })
      const saved = await store.put({ ...keys.operator(next.operator.id), data }, { ifVersion })
      return { operator: { ...data.operator, version: saved.version }, credentials: data.credentials }
    },

    async remove(id, ifVersion): Promise<void> {
      const previous = await get(id)
      if (previous === null || previous.operator.version !== ifVersion) throw new ConditionFailedError()
      await guardOwners(previous.operator, undefined)
      const key = keys.operator(id)
      await store.delete(key.pk, key.sk, { ifVersion })
      const emailKey = await emailKeyOf(previous.operator.email)
      const claim = await store.get<unknown>(emailKey.pk, emailKey.sk)
      const parsed = claim === null ? null : emailIndexSchema.safeParse(claim.data)
      if (claim === null || parsed?.success !== true || parsed.data.operatorId !== id) return
      await ignoreConflict(() => store.delete(emailKey.pk, emailKey.sk, { ifVersion: claim.version }))
    },
  }
}

export function createTrustedDevicesRepository(deps: {
  operators: OperatorsRepository
  clock: Clock
}): TrustedDevicesRepository {
  const { operators, clock } = deps

  function change(
    operatorId: string,
    edit: (devices: OperatorCredentials['trustedDevices']) => OperatorCredentials['trustedDevices'],
  ): Promise<void> {
    return retryOnConflict(async () => {
      const stored = await operators.get(operatorId)
      if (stored === null) return
      const trustedDevices = edit(stored.credentials.trustedDevices)
      const credentials = {
        ...stored.credentials,
        trustedDevices,
        ...(trustedDevices.length > 0 ? { trustedDeviceStored: true as const } : {}),
      }
      await operators.update({ operator: stored.operator, credentials }, stored.operator.version)
    })
  }

  return {
    isTrusted(stored, deviceHash): boolean {
      let trusted = false
      for (const device of liveTrustedDevices(stored.credentials, clock.now())) {
        if (constantTimeEqual(device.hash, deviceHash)) trusted = true
      }
      return trusted
    },
    hasEverStored: (stored) =>
      stored.credentials.trustedDeviceStored === true || stored.credentials.trustedDevices.length > 0,
    async add(operatorId, deviceHash): Promise<void> {
      const hash = hashSchema.parse(deviceHash)
      await change(operatorId, (devices) => {
        const now = clock.now()
        const kept = devices.filter(
          (device) => device.hash !== hash && now - device.addedAt < TRUSTED_DEVICE_LIFETIME_MS,
        )
        return [...kept, { hash, addedAt: now }].slice(-MAX_TRUSTED_DEVICES)
      })
    },
    clear: (operatorId) => change(operatorId, () => []),
  }
}
