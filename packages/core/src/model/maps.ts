import { z } from 'zod'
import { isPlainRecord } from '../conventions/canonical-json.js'
import { FORBIDDEN_KEYS } from './limits.js'

export interface SafeRecordOptions {
  readonly keyPattern?: RegExp
  readonly maxKeys?: number
  readonly nullAsAbsent?: boolean
}

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.includes(key)
}

export function createSafeMap<V>(): Record<string, V> {
  return Object.create(null) as Record<string, V>
}

export function safeRecord<V extends z.ZodType>(valueSchema: V, options: SafeRecordOptions = {}) {
  const { keyPattern, maxKeys, nullAsAbsent = false } = options
  return z.unknown().transform((input, ctx): Record<string, z.output<V>> => {
    const output = createSafeMap<z.output<V>>()
    if (!isPlainRecord(input)) {
      ctx.addIssue({ code: 'custom', message: 'expected an object' })
      return output
    }
    let count = 0
    for (const key of Object.keys(input)) {
      if (isForbiddenKey(key)) {
        ctx.addIssue({ code: 'custom', message: 'this key is not allowed', path: [key] })
        continue
      }
      const value = input[key]
      if (nullAsAbsent && value === null) continue
      if (keyPattern !== undefined && !keyPattern.test(key)) {
        ctx.addIssue({ code: 'custom', message: 'invalid key', path: [key] })
        continue
      }
      count += 1
      if (maxKeys !== undefined && count > maxKeys) {
        ctx.addIssue({ code: 'custom', message: `at most ${maxKeys} keys are allowed` })
        break
      }
      const parsed = valueSchema.safeParse(value)
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({ code: 'custom', message: issue.message, path: [key, ...issue.path] })
        }
        continue
      }
      output[key] = parsed.data
    }
    return output
  })
}
