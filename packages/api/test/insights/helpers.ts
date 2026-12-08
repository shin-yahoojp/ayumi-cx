import type { AuditEntry, ErrorResponse, Role } from '@ayumi-cx/core'
import { expect } from 'vitest'
import { addOperator } from '../support/campaigns.js'
import type { TestOperator } from '../support/campaigns.js'
import { createTestApplication } from '../support/index.js'
import type { TestApplication, TestApplicationOverrides } from '../support/index.js'

export const ROLES: readonly Role[] = ['viewer', 'analyst', 'editor', 'publisher', 'admin', 'owner']

export function setup(overrides: TestApplicationOverrides = {}): Promise<TestApplication> {
  return createTestApplication(overrides)
}

export async function body<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

export async function expectError(response: Response, status: number, code: string): Promise<ErrorResponse> {
  const parsed = await body<ErrorResponse>(response)
  expect({ status: response.status, code: parsed.error.code }).toEqual({ status, code })
  return parsed
}

export async function expectOk<T>(response: Response, status = 200): Promise<T> {
  if (response.status !== status) {
    throw new Error(`expected ${String(status)}, got ${String(response.status)}: ${await response.text()}`)
  }
  return body<T>(response)
}

export async function auditEntries(test: TestApplication): Promise<AuditEntry[]> {
  const page = await test.deps.auditLog.list({}, { limit: 100 })
  return [...page.items].reverse()
}

export async function operators(test: TestApplication): Promise<Record<Role, TestOperator>> {
  const entries: [Role, TestOperator][] = []
  for (const role of ROLES) entries.push([role, await addOperator(test, role)])
  return Object.fromEntries(entries) as Record<Role, TestOperator>
}

export function expectAbsent(haystack: unknown, needles: readonly string[]): void {
  const text = JSON.stringify(haystack)
  for (const needle of needles) expect(text.includes(needle), `found ${needle}`).toBe(false)
}
