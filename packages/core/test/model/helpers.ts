import { readFileSync } from 'node:fs'
import { expect } from 'vitest'
import type { z } from 'zod'

export const ULID = '01jf8zs9k4t6v8x0a2c4e6g8hj'
export const OTHER_ULID = '01jf8zs9k4t6v8x0a2c4e6g8hk'
export const CAMPAIGN_ID = `cmp_${ULID}`
export const VARIANT_ID = `var_${ULID}`
export const OTHER_VARIANT_ID = `var_${OTHER_ULID}`
export const SEGMENT_ID = `seg_${ULID}`
export const OPERATOR_ID = `opr_${ULID}`
export const OTHER_OPERATOR_ID = `opr_${OTHER_ULID}`
export const API_KEY_ID = `key_${ULID}`
export const SESSION_ID = `ses_${ULID}`
export const AUDIT_ID = `aud_${ULID}`
export const VISITOR_ID = '3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60'
export const CLIENT_SESSION_ID = '9b2d6c1e-5a4f-4e3b-8c7d-1f2a3b4c5d6e'
export const EVENT_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
export const USER_KEY = `k1.${'A'.repeat(43)}`
export const TIME = '2026-12-01T09:30:00.000Z'
export const LATER = '2026-12-02T09:30:00.000Z'
export const HASH = 'a'.repeat(64)
export const OTHER_HASH = 'b'.repeat(64)

export function accepts<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new Error(`expected the value to be accepted: ${JSON.stringify(result.error.issues)}`)
  }
  return result.data
}

export function rejects(schema: z.ZodType, value: unknown): void {
  expect(schema.safeParse(value).success).toBe(false)
}

export function rejectsUnknownKey(schema: z.ZodType, valid: Record<string, unknown>): void {
  accepts(schema, valid)
  rejects(schema, { ...valid, unexpectedField: 1 })
}

export function without(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...value }
  Reflect.deleteProperty(copy, key)
  return copy
}

export function fromJson(text: string): unknown {
  return JSON.parse(text)
}

export interface ConformanceVector {
  name: string
  scope?: string
  input: Record<string, unknown>
  expected: unknown
}

export function loadVectors(file: string): ConformanceVector[] {
  const url = new URL(`../../../clients/conformance/${file}`, import.meta.url)
  return JSON.parse(readFileSync(url, 'utf8')) as ConformanceVector[]
}
