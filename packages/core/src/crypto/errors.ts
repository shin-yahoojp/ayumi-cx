export class SecretFormatError extends Error {
  constructor() {
    super('a secret must be standard base64 with padding and decode to at least 32 bytes')
    this.name = 'SecretFormatError'
  }
}

export type CryptoInputErrorCode =
  | 'invalid_environment'
  | 'invalid_payload'
  | 'invalid_user_id'
  | 'invalid_binding'
  | 'invalid_expiry'
  | 'invalid_profile_id'
  | 'invalid_time'
  | 'invalid_nonce'
  | 'invalid_hash'
  | 'invalid_length'

export class CryptoInputError extends Error {
  readonly code: CryptoInputErrorCode

  constructor(code: CryptoInputErrorCode) {
    super(`invalid input: ${code}`)
    this.name = 'CryptoInputError'
    this.code = code
  }
}
