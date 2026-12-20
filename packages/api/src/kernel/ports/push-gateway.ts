export interface PushMessage {
  readonly token: string
  readonly title: string
  readonly body: string
  readonly data: Readonly<Record<string, string>>
  readonly collapseId: string
  readonly ttlSeconds: number
}

export type PushOutcome =
  | { kind: 'sent' }
  | { kind: 'unregistered' }
  | { kind: 'sender_mismatch' }
  | { kind: 'invalid_argument' }
  | { kind: 'third_party_auth' }
  | { kind: 'not_authorized'; detail: string }
  | { kind: 'retry'; retryAfterSeconds: number | null; quota: boolean }
  | { kind: 'unknown' }

export interface PushGateway {
  send(message: PushMessage, signal: AbortSignal): Promise<PushOutcome>
}
