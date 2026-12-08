export type CredentialErrorCode =
  | 'invalid_random_bytes'
  | 'invalid_secret'
  | 'invalid_step'
  | 'invalid_label'
  | 'invalid_code'
  | 'invalid_operator'
  | 'weak_random_bytes'

export class CredentialError extends Error {
  readonly code: CredentialErrorCode

  constructor(code: CredentialErrorCode) {
    super(`invalid input: ${code}`)
    this.name = 'CredentialError'
    this.code = code
  }
}
