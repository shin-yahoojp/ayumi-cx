import { setTimeout as delay } from 'node:timers/promises'
import { base64UrlEncode } from '@ayumi-cx/core'
import { TransientStoreError } from '../kernel/ports/document-store.js'
import type { Random } from '../kernel/ports/random.js'

export type Sleep = (milliseconds: number) => Promise<void>

export interface RetryPolicy {
  readonly attempts: number
  readonly baseDelayMs: number
  readonly maxDelayMs: number
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = Object.freeze({
  attempts: 5,
  baseDelayMs: 25,
  maxDelayMs: 1000,
})

export const realSleep: Sleep = async (milliseconds) => {
  await delay(milliseconds)
}

export class RetryableFailure extends Error {
  override readonly name = 'RetryableFailure'

  constructor(options?: { cause?: unknown }) {
    super('the backend asked for a retry', options)
  }
}

export interface Retrier {
  run<T>(operation: () => Promise<T>, classify: (error: unknown) => unknown): Promise<T>
  pause(attempt: number): Promise<void>
}

export function backoffDelay(policy: RetryPolicy, attempt: number, random: Random): number {
  const ceiling = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** attempt)
  const [high = 0, low = 0] = random.bytes(2)
  return Math.floor((ceiling * (high * 256 + low)) / 65_536)
}

export function createRetrier(policy: RetryPolicy, random: Random, sleep: Sleep): Retrier {
  async function pause(attempt: number): Promise<void> {
    await sleep(backoffDelay(policy, attempt, random))
  }

  async function run<T>(operation: () => Promise<T>, classify: (error: unknown) => unknown): Promise<T> {
    let lastFailure: unknown = null
    for (let attempt = 0; attempt < policy.attempts; attempt += 1) {
      if (attempt > 0) await pause(attempt)
      try {
        return await operation()
      } catch (error) {
        const classified = classify(error)
        if (!(classified instanceof RetryableFailure)) throw classified
        lastFailure = classified.cause
      }
    }
    throw new TransientStoreError({ cause: lastFailure })
  }

  return { run, pause }
}

export const WRITE_HISTORY = 16
const WRITE_TOKEN_BYTES = 9

export function writeToken(random: Random): string {
  return base64UrlEncode(random.bytes(WRITE_TOKEN_BYTES))
}

export function recordWrite(history: readonly string[], token: string): string[] {
  return [...history.slice(-(WRITE_HISTORY - 1)), token]
}

export interface WrittenState {
  readonly version: number
  readonly history: readonly string[]
}

// Every write keeps the tokens of the last WRITE_HISTORY writes, so a write replayed after a lost response
// has landed exactly when its token is there, as long as no more writes than that followed the version it
// started from; beyond that the outcome is unknown and the write is reported as failed, never applied twice.
export function replayLanded(current: WrittenState | null, token: string, base: number): boolean {
  if (current === null) return false
  if (current.history.includes(token)) return true
  if (current.version - base > WRITE_HISTORY) throw new TransientStoreError()
  return false
}
