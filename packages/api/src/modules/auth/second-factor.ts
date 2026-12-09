import {
  base64UrlDecode,
  constantTimeEqual,
  findRecoveryCode,
  openTotpSecret,
  verifyPasskeyAssertion,
  verifyTotp,
} from '@ayumi-cx/core'
import type { AuthenticationResponseJSON, PasskeyRelyingParty } from '@ayumi-cx/core'
import type { Config } from '../../kernel/config/config.js'
import type { OperatorCredentials, StoredOperator, StoredPasskey } from '../../storage/operators.js'
import type { SessionChallenge } from '../../storage/sessions.js'
import type { ModuleDeps } from '../deps.js'
import { hasSecondFactor, passkeysOf } from './operator-state.js'

export type SecondFactorMethod = 'totp' | 'recovery_code' | 'passkey'

export type SecondFactorCheck =
  | { readonly ok: false }
  | { readonly ok: true; readonly method: SecondFactorMethod; readonly credentials: OperatorCredentials }

export type SecondFactorProof =
  | { readonly kind: 'code'; readonly code: string }
  | {
      readonly kind: 'passkey'
      readonly credential: AuthenticationResponseJSON
      readonly challenge: SessionChallenge | null
    }

const SEPARATORS = /[ -]/g
const ONE_TIME_CODE = /^[0-9]{6}$/
const REFUSED: SecondFactorCheck = Object.freeze({ ok: false })

export function oneTimeCode(code: string): string | null {
  const compact = code.replace(SEPARATORS, '')
  return ONE_TIME_CODE.test(compact) ? compact : null
}

export function relyingParty(config: Pick<Config, 'publicUrl'>): PasskeyRelyingParty {
  const url = new URL(config.publicUrl)
  return { id: url.hostname, origin: url.origin }
}

export function isUsableChallenge(
  challenge: SessionChallenge | null,
  purpose: SessionChallenge['purpose'],
  now: number,
): challenge is SessionChallenge {
  return challenge !== null && challenge.purpose === purpose && challenge.expiresAt > now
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
  if (!hasSecondFactor(credentials)) return REFUSED
  const digits = oneTimeCode(code)
  if (digits === null) {
    const index = await findRecoveryCode(credentials.recoveryCodeHashes, code)
    if (index < 0) return REFUSED
    const recoveryCodeHashes = credentials.recoveryCodeHashes.filter((_, position) => position !== index)
    return { ok: true, method: 'recovery_code', credentials: { ...credentials, recoveryCodeHashes } }
  }
  const totp = credentials.totp
  if (totp === undefined) return REFUSED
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

function matchesUserHandle(credentials: OperatorCredentials, presented: string | undefined): boolean {
  if (presented === undefined) return true
  const handle = credentials.passkeyUserHandle
  return handle !== undefined && constantTimeEqual(presented, handle)
}

// The returned credentials carry the new signature counter, so the conditional write that stores them
// refuses a second use of the same assertion against a counter that moved meanwhile (SEC-29).
export async function checkPasskey(
  deps: Pick<ModuleDeps, 'config' | 'clock'>,
  stored: StoredOperator,
  credential: AuthenticationResponseJSON,
  challenge: SessionChallenge | null,
): Promise<SecondFactorCheck> {
  const now = deps.clock.now()
  if (!isUsableChallenge(challenge, 'authentication', now)) return REFUSED
  const { credentials } = stored
  const passkeys = passkeysOf(credentials)
  const index = passkeys.findIndex((entry) => entry.credentialId === credential.rawId)
  const passkey = passkeys[index]
  if (passkey === undefined || !matchesUserHandle(credentials, credential.response.userHandle)) return REFUSED
  const clientDataJSON = base64UrlDecode(credential.response.clientDataJSON)
  const authenticatorData = base64UrlDecode(credential.response.authenticatorData)
  const signature = base64UrlDecode(credential.response.signature)
  if (clientDataJSON === null || authenticatorData === null || signature === null) return REFUSED
  const result = await verifyPasskeyAssertion({
    relyingParty: relyingParty(deps.config),
    challengeHash: challenge.hash,
    clientDataJSON,
    authenticatorData,
    signature,
    publicKey: { alg: passkey.alg, jwk: passkey.publicKey },
    signCount: passkey.signCount,
    backupEligible: passkey.backupEligible,
  })
  if (!result.ok) return REFUSED
  const used: StoredPasskey = {
    ...passkey,
    signCount: result.signCount,
    backedUp: result.flags.backedUp,
    lastUsedAt: now,
  }
  const updated = passkeys.map((entry, position) => (position === index ? used : entry))
  return { ok: true, method: 'passkey', credentials: { ...credentials, passkeys: updated } }
}

export function checkProof(
  deps: Pick<ModuleDeps, 'config' | 'clock' | 'secrets'>,
  stored: StoredOperator,
  proof: SecondFactorProof,
): Promise<SecondFactorCheck> {
  if (proof.kind === 'code') return checkSecondFactor(deps, stored, proof.code)
  return checkPasskey(deps, stored, proof.credential, proof.challenge)
}
