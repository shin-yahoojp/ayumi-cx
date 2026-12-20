export class GoogleAccessError extends Error {
  override readonly name = 'GoogleAccessError'

  constructor(
    readonly reason: 'refused' | 'unavailable' | 'key_file',
    readonly detail: string = `google none ${reason}`,
  ) {
    super(`no Google access token could be obtained (${reason})`)
  }
}

export interface GoogleAccessTokens {
  token(): Promise<string>
  invalidate(): void
}
