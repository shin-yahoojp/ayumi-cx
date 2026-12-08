import { describe, expect, it } from 'vitest'
import { ApiError } from '../../src/kernel/http/errors.js'
import {
  HASHING_MAX_WAITING,
  HASHING_RETRY_AFTER_SECONDS,
  corePasswordHasher,
  createHashingQueue,
} from '../../src/modules/auth/hashing.js'
import type { PasswordHasher } from '../../src/modules/auth/hashing.js'

interface Gate {
  readonly started: string[]
  release(result?: boolean): void
  readonly hasher: PasswordHasher
  running(): number
  peak(): number
}

function createGatedHasher(): Gate {
  const started: string[] = []
  const pending: ((result: boolean) => void)[] = []
  let running = 0
  let peak = 0
  function wait(label: string): Promise<boolean> {
    started.push(label)
    running += 1
    peak = Math.max(peak, running)
    return new Promise<boolean>((resolve) => {
      pending.push((result) => {
        running -= 1
        resolve(result)
      })
    })
  }
  return {
    started,
    release(result = true): void {
      const next = pending.shift()
      if (next === undefined) throw new Error('nothing is running')
      next(result)
    },
    running: () => running,
    peak: () => peak,
    hasher: {
      hash: async (password) => ((await wait(`hash:${password}`)) ? `hashed:${password}` : 'failed'),
      verify: (password) => wait(`verify:${password}`),
      verifyDummy: async (password) => {
        await wait(`dummy:${password}`)
        return false
      },
    },
  }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
}

describe('hashing queue (SEC-01)', () => {
  it('runs one derivation at a time and keeps the order of arrival', async () => {
    const gate = createGatedHasher()
    const queue = createHashingQueue(gate.hasher)
    const first = queue.verify('a', 'h')
    const second = queue.hash('b')
    const third = queue.verifyDummy('c')
    await settle()
    expect(gate.started).toEqual(['verify:a'])
    expect(queue.active).toBe(1)
    expect(queue.waiting).toBe(2)
    gate.release(true)
    expect(await first).toBe(true)
    await settle()
    expect(gate.started).toEqual(['verify:a', 'hash:b'])
    gate.release(true)
    expect(await second).toBe('hashed:b')
    await settle()
    gate.release()
    expect(await third).toBe(false)
    await settle()
    expect(gate.peak()).toBe(1)
    expect(queue.active).toBe(0)
    expect(queue.waiting).toBe(0)
  })

  it('accepts eight waiting calls and refuses the next one with 429 and Retry-After', async () => {
    const gate = createGatedHasher()
    const queue = createHashingQueue(gate.hasher)
    const accepted = Array.from({ length: 1 + HASHING_MAX_WAITING }, (_, index) =>
      queue.verify(String(index), 'h'),
    )
    await settle()
    expect(queue.waiting).toBe(HASHING_MAX_WAITING)
    const refused = await queue.verify('overflow', 'h').catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(ApiError)
    expect((refused as ApiError).code).toBe('rate_limited')
    expect((refused as ApiError).status).toBe(429)
    expect((refused as ApiError).retryAfterSeconds).toBe(HASHING_RETRY_AFTER_SECONDS)
    expect(gate.started).not.toContain('verify:overflow')
    for (let index = 0; index < accepted.length; index += 1) {
      await settle()
      gate.release(true)
    }
    expect(await Promise.all(accepted)).toEqual(accepted.map(() => true))
    expect(gate.peak()).toBe(1)
  })

  it('frees a place as soon as a call ends, also when the derivation fails', async () => {
    const failing: PasswordHasher = {
      hash: () => Promise.reject(new Error('derivation failed')),
      verify: () => Promise.resolve(true),
      verifyDummy: () => Promise.resolve(false),
    }
    const queue = createHashingQueue(failing, { maxWaiting: 0 })
    await expect(queue.hash('a')).rejects.toThrow('derivation failed')
    expect(queue.active).toBe(0)
    expect(await queue.verify('a', 'h')).toBe(true)
    expect(await queue.verifyDummy('a')).toBe(false)
  })

  it('refuses limits that are not counts', () => {
    expect(() => createHashingQueue(corePasswordHasher, { concurrency: 0 })).toThrow(RangeError)
    expect(() => createHashingQueue(corePasswordHasher, { maxWaiting: -1 })).toThrow(RangeError)
    expect(() => createHashingQueue(corePasswordHasher, { maxWaiting: 1.5 })).toThrow(RangeError)
  })

  it('hashes and verifies with the shared implementation of Core', async () => {
    const queue = createHashingQueue(corePasswordHasher)
    const hash = await queue.hash('correct horse battery')
    expect(hash).toMatch(/^scrypt\.17\.8\.1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/)
    expect(await queue.verify('correct horse battery', hash)).toBe(true)
    expect(await queue.verify('correct horse batterx', hash)).toBe(false)
    expect(await queue.verifyDummy('correct horse battery')).toBe(false)
  })
})
