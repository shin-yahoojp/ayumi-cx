import { hashPassword, verifyDummyPassword, verifyPassword } from '@ayumi-cx/core/node'
import { rateLimited } from '../../kernel/http/errors.js'

export const HASHING_CONCURRENCY = 1
export const HASHING_MAX_WAITING = 8
export const HASHING_RETRY_AFTER_SECONDS = 5

export interface PasswordHasher {
  hash(password: string): Promise<string>
  verify(password: string, hash: string): Promise<boolean>
  verifyDummy(password: string): Promise<false>
}

export const corePasswordHasher: PasswordHasher = Object.freeze({
  hash: (password: string) => hashPassword(password),
  verify: (password: string, hash: string) => verifyPassword(password, hash),
  verifyDummy: (password: string) => verifyDummyPassword(password),
})

export interface HashingLimits {
  readonly concurrency?: number
  readonly maxWaiting?: number
}

export interface HashingQueue extends PasswordHasher {
  readonly active: number
  readonly waiting: number
}

function requireCount(value: number, minimum: number, label: string): number {
  if (!Number.isInteger(value) || value < minimum) throw new RangeError(`${label} is out of range`)
  return value
}

export function createHashingQueue(hasher: PasswordHasher, limits: HashingLimits = {}): HashingQueue {
  const concurrency = requireCount(limits.concurrency ?? HASHING_CONCURRENCY, 1, 'concurrency')
  const maxWaiting = requireCount(limits.maxWaiting ?? HASHING_MAX_WAITING, 0, 'maxWaiting')
  const waiting: (() => void)[] = []
  let active = 0

  function release(): void {
    const next = waiting.shift()
    if (next === undefined) active -= 1
    else next()
  }

  async function run<T>(work: () => Promise<T>): Promise<T> {
    if (active < concurrency) {
      active += 1
    } else {
      if (waiting.length >= maxWaiting) throw rateLimited(HASHING_RETRY_AFTER_SECONDS)
      await new Promise<void>((resolve) => {
        waiting.push(resolve)
      })
    }
    try {
      return await work()
    } finally {
      release()
    }
  }

  return {
    get active(): number {
      return active
    },
    get waiting(): number {
      return waiting.length
    },
    hash: (password) => run(() => hasher.hash(password)),
    verify: (password, hash) => run(() => hasher.verify(password, hash)),
    verifyDummy: (password) => run(() => hasher.verifyDummy(password)),
  }
}
