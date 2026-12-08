import { findRecoveryCode, openTotpSecret, verifyTotp } from '@ayumi-cx/core'
import type { OperatorCredentials, StoredOperator } from '../../storage/operators.js'
import type { ModuleDeps } from '../deps.js'

export type SecondFactorMethod = 'totp' | 'recovery_code'

export type SecondFactorCheck =
  | { readonly ok: false }
  | { readonly ok: true; readonly method: SecondFactorMethod; readonly credentials: OperatorCredentials }

const SEPARATORS = /[ -]/g
const ONE_TIME_CODE = /^[0-9]{6}$/
const REFUSED: SecondFactorCheck = Object.freeze({ ok: false })

export function oneTimeCode(code: string): string | null {
  const compact = code.replace(SEPARATORS, '')
  return ONE_TIME_CODE.test(compact) ? compact : null
}

export async function verifyCandidate(
  deps: Pick<ModuleDeps, 'secrets' | 'clock'>,
  stored: StoredOperator,
  code: string,
): Promise<number | null> {
  const candidate = stored.credentials.totpCandidate
  const digits = oneTimeCode(code)
  if (candidate === undefined || digits === null) return null
  const secret = await openTotpSecret(deps.secrets.keys.field, candidate.sealed, stored.operator.id)
  if (secret === null) return null
  const verification = await verifyTotp(secret, digits, deps.clock.now(), null)
  return verification.ok ? verification.step : null
}

// The returned credentials carry the consumed time step or lack the consumed recovery code; the caller
// stores them with a conditional write, which is what makes a code usable once (SEC-03).
export async function checkSecondFactor(
  deps: Pick<ModuleDeps, 'secrets' | 'clock'>,
  stored: StoredOperator,
  code: string,
): Promise<SecondFactorCheck> {
  const { credentials } = stored
  const totp = credentials.totp
  if (totp === undefined) return REFUSED
  const digits = oneTimeCode(code)
  if (digits === null) {
    const index = await findRecoveryCode(credentials.recoveryCodeHashes, code)
    if (index < 0) return REFUSED
    const recoveryCodeHashes = credentials.recoveryCodeHashes.filter((_, position) => position !== index)
    return { ok: true, method: 'recovery_code', credentials: { ...credentials, recoveryCodeHashes } }
  }
  const secret = await openTotpSecret(deps.secrets.keys.field, totp.sealed, stored.operator.id)
  if (secret === null) return REFUSED
  const verification = await verifyTotp(secret, digits, deps.clock.now(), totp.lastStep)
  if (!verification.ok) return REFUSED
  return {
    ok: true,
    method: 'totp',
    credentials: { ...credentials, totp: { sealed: totp.sealed, lastStep: verification.step } },
  }
}
