import {
  base32Decode,
  base32Encode,
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  isWellFormed,
  utf8Encode,
} from '../conventions/index.js'
import { aesGcmOpen, aesGcmSeal } from '../crypto/index.js'
import { CredentialError } from './errors.js'

export const TOTP_SECRET_BYTES = 20
export const TOTP_STEP_SECONDS = 30
export const TOTP_DIGITS = 6
const TOTP_MODULUS = 1_000_000
const SEALED_PREFIX = 'f1.'
const MAX_SEALED_UNITS = 128
const MAX_LABEL_UNITS = 255
const MAX_OPERATOR_ID_UNITS = 64

export type TotpVerification = { ok: true; step: number } | { ok: false }

export function generateTotpSecret(randomBytes: Uint8Array): string {
  if (!(randomBytes instanceof Uint8Array) || randomBytes.length !== TOTP_SECRET_BYTES) {
    throw new CredentialError('invalid_random_bytes')
  }
  return base32Encode(randomBytes)
}

function decodeTotpSecret(secret: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof secret !== 'string' || secret.length !== 32) return null
  const bytes = base32Decode(secret)
  return bytes?.length === TOTP_SECRET_BYTES ? bytes : null
}

function isStep(step: unknown): step is number {
  return typeof step === 'number' && Number.isSafeInteger(step) && step >= 0
}

function counterBytes(step: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, Math.floor(step / 0x1_0000_0000))
  view.setUint32(4, step % 0x1_0000_0000)
  return bytes
}

async function hotp(secretBytes: Uint8Array<ArrayBuffer>, step: number): Promise<string> {
  const subtle = globalThis.crypto.subtle
  const key = await subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const mac = new Uint8Array(await subtle.sign('HMAC', key, counterBytes(step)))
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f
  const binary = new DataView(mac.buffer).getUint32(offset) & 0x7fff_ffff
  return String(binary % TOTP_MODULUS).padStart(TOTP_DIGITS, '0')
}

export function totpStep(nowMs: number): number {
  if (!Number.isFinite(nowMs) || nowMs < 0) throw new CredentialError('invalid_step')
  return Math.floor(nowMs / (TOTP_STEP_SECONDS * 1000))
}

export async function totpCode(secret: string, step: number): Promise<string> {
  const secretBytes = decodeTotpSecret(secret)
  if (secretBytes === null) throw new CredentialError('invalid_secret')
  if (!isStep(step)) throw new CredentialError('invalid_step')
  return hotp(secretBytes, step)
}

function isCode(code: unknown): code is string {
  if (typeof code !== 'string' || code.length !== TOTP_DIGITS) return false
  for (let index = 0; index < code.length; index += 1) {
    const unit = code.charCodeAt(index)
    if (unit < 0x30 || unit > 0x39) return false
  }
  return true
}

export async function verifyTotp(
  secret: string,
  code: unknown,
  now: number,
  lastStep: number | null,
): Promise<TotpVerification> {
  const secretBytes = decodeTotpSecret(secret)
  if (secretBytes === null || !isCode(code) || !Number.isFinite(now) || now < 0) return { ok: false }
  if (lastStep !== null && !isStep(lastStep)) return { ok: false }
  const current = totpStep(now)
  let accepted = -1
  for (const step of [current - 1, current, current + 1]) {
    if (step < 0) continue
    const matches = constantTimeEqual(await hotp(secretBytes, step), code)
    const fresh = lastStep === null || step > lastStep
    if (matches && fresh && accepted === -1) accepted = step
  }
  return accepted === -1 ? { ok: false } : { ok: true, step: accepted }
}

function requireLabel(label: unknown): string {
  if (
    typeof label !== 'string' ||
    label.length < 1 ||
    label.length > MAX_LABEL_UNITS ||
    !isWellFormed(label)
  ) {
    throw new CredentialError('invalid_label')
  }
  return encodeURIComponent(label)
}

export function totpUri(
  secret: string,
  labels: { readonly issuer: string; readonly account: string },
): string {
  if (decodeTotpSecret(secret) === null) throw new CredentialError('invalid_secret')
  const issuer = requireLabel(labels.issuer)
  const account = requireLabel(labels.account)
  const parameters = `secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`
  return `otpauth://totp/${issuer}:${account}?${parameters}`
}

function operatorData(operatorId: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof operatorId !== 'string' || operatorId.length < 1 || operatorId.length > MAX_OPERATOR_ID_UNITS) {
    return null
  }
  return isWellFormed(operatorId) ? utf8Encode(operatorId) : null
}

export async function sealTotpSecret(
  fieldKey: CryptoKey,
  secret: string,
  operatorId: string,
  nonce: Uint8Array,
): Promise<string> {
  const secretBytes = decodeTotpSecret(secret)
  if (secretBytes === null) throw new CredentialError('invalid_secret')
  const associatedData = operatorData(operatorId)
  if (associatedData === null) throw new CredentialError('invalid_operator')
  return SEALED_PREFIX + base64UrlEncode(await aesGcmSeal(fieldKey, nonce, secretBytes, associatedData))
}

export async function openTotpSecret(
  fieldKey: CryptoKey,
  sealed: unknown,
  operatorId: string,
): Promise<string | null> {
  const associatedData = operatorData(operatorId)
  if (associatedData === null || typeof sealed !== 'string') return null
  if (sealed.length > MAX_SEALED_UNITS || !sealed.startsWith(SEALED_PREFIX)) return null
  const bytes = base64UrlDecode(sealed.slice(SEALED_PREFIX.length))
  const opened = bytes === null ? null : await aesGcmOpen(fieldKey, bytes, associatedData)
  return opened?.length === TOTP_SECRET_BYTES ? base32Encode(opened) : null
}
