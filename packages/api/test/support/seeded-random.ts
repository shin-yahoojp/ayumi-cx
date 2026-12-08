import type { Bytes } from '@ayumi-cx/core'
import { requireRandomLength } from '../../src/kernel/ports/random.js'
import type { Random } from '../../src/kernel/ports/random.js'

export interface SeededRandom extends Random {
  readonly calls: number
}

export function createSeededRandom(seed = 1): SeededRandom {
  let state = seed >>> 0
  let calls = 0

  function next(): number {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return (mixed ^ (mixed >>> 14)) >>> 0
  }

  return {
    get calls(): number {
      return calls
    },
    bytes(length: number): Bytes {
      calls += 1
      const bytes = new Uint8Array(requireRandomLength(length))
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = next() & 0xff
      return bytes
    },
  }
}
