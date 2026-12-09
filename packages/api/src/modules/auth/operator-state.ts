import { formatTimestamp } from '@ayumi-cx/core'
import type { Operator } from '@ayumi-cx/core'
import { ApiError } from '../../kernel/http/errors.js'
import { TransientStoreError } from '../../kernel/ports/document-store.js'
import { StorageLimitError, isConflict, retryOnConflict } from '../../storage/documents.js'
import {
  LastOwnerError,
  MAX_TRUSTED_DEVICES,
  OperatorEmailTakenError,
  liveTrustedDevices,
} from '../../storage/operators.js'
import type {
  OperatorCredentials,
  OperatorsRepository,
  StoredOperator,
  StoredPasskey,
} from '../../storage/operators.js'

export const PLACEHOLDER_OPERATOR_ID = `opr_${'0'.repeat(26)}`

export type OperatorEdit = (current: StoredOperator) => StoredOperator | null | Promise<StoredOperator | null>

export function touched(operator: Operator, now: number): Operator {
  return { ...operator, updatedAt: formatTimestamp(now) }
}

// A token is current only when it was issued strictly after the cut-off, so the cut-off always moves
// past every token issued so far and a new token is always stamped past the cut-off.
export function nextCutoff(credentials: OperatorCredentials, now: number): number {
  return Math.max(now, (credentials.sessionsValidAfter ?? -1) + 1)
}

export function issuedAfterCutoff(credentials: OperatorCredentials, basisMs: number): number {
  return Math.max(basisMs, (credentials.sessionsValidAfter ?? -1) + 1)
}

export function isIssuedAfterCutoff(credentials: OperatorCredentials, tokenIssuedAt: number): boolean {
  const cutoff = credentials.sessionsValidAfter
  return cutoff === undefined || tokenIssuedAt > cutoff
}

export function withTrustedDevice(
  credentials: OperatorCredentials,
  deviceHash: string,
  now: number,
): OperatorCredentials {
  const kept = liveTrustedDevices(credentials, now).filter((device) => device.hash !== deviceHash)
  return {
    ...credentials,
    trustedDevices: [...kept, { hash: deviceHash, addedAt: now }].slice(-MAX_TRUSTED_DEVICES),
    trustedDeviceStored: true,
  }
}

export function passkeysOf(credentials: OperatorCredentials): StoredPasskey[] {
  return credentials.passkeys ?? []
}

export function hasSecondFactor(credentials: OperatorCredentials): boolean {
  return credentials.totp !== undefined || passkeysOf(credentials).length > 0
}

export function withoutSecondFactor(credentials: OperatorCredentials): OperatorCredentials {
  const {
    totp: _totp,
    totpCandidate: _candidate,
    passkeys: _passkeys,
    passkeyUserHandle: _handle,
    ...rest
  } = credentials
  return { ...rest, recoveryCodeHashes: [] }
}

export async function findOperatorUniformly(
  operators: OperatorsRepository,
  email: string,
): Promise<StoredOperator | null> {
  const stored = await operators.findByEmail(email)
  if (stored === null) await operators.get(PLACEHOLDER_OPERATOR_ID)
  return stored
}

export function editOperator(
  operators: OperatorsRepository,
  operatorId: string,
  edit: OperatorEdit,
): Promise<StoredOperator | null> {
  return retryOnConflict(async () => {
    const current = await operators.get(operatorId)
    if (current === null) return null
    const next = await edit(current)
    return next === null ? null : operators.update(next, current.operator.version)
  })
}

export function storageFailure(error: unknown): unknown {
  if (error instanceof ApiError || error instanceof TransientStoreError) return error
  if (error instanceof LastOwnerError) return new ApiError('last_owner')
  if (error instanceof OperatorEmailTakenError) return new ApiError('already_exists')
  if (error instanceof StorageLimitError) return new ApiError('limit_exceeded')
  if (isConflict(error)) return new ApiError('version_conflict')
  return error
}
