import { describe, expect, it, vi } from 'vitest'

const evalProbes = vi.hoisted(() => {
  const bodies: string[] = []
  const original = globalThis.Function
  const record = (args: unknown[]): void => {
    bodies.push(args.map(String).join(','))
  }
  globalThis.Function = new Proxy(original, {
    apply(target, thisArg, args: unknown[]) {
      record(args)
      return Reflect.apply(target, thisArg, args) as unknown
    },
    construct(target, args: unknown[], newTarget) {
      record(args)
      return Reflect.construct(target, args, newTarget === globalThis.Function ? target : newTarget)
    },
  })
  return { bodies, restore: () => (globalThis.Function = original) }
})

import { config } from 'zod'
import '../../src/main.js'

describe('schema code generation in the console entry', () => {
  it('is switched off before any module builds or uses a schema, so nothing probes for evaluation', () => {
    evalProbes.restore()
    expect(config().jitless).toBe(true)
    expect(evalProbes.bodies).toEqual([])
  })
})
