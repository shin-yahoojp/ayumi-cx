export type ConventionErrorCode = 'invalid_argument' | 'not_canonicalizable'

export class ConventionError extends Error {
  readonly code: ConventionErrorCode

  constructor(code: ConventionErrorCode, message: string) {
    super(message)
    this.name = 'ConventionError'
    this.code = code
  }
}
