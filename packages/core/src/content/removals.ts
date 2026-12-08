import type { Removal } from '../model/primitives.js'

const SAFE_NAME = /^[a-z0-9@#-]{1,40}$/

export function safeName(raw: string, fallback: string): string {
  if (raw.length > 40) return fallback
  const lower = raw.toLowerCase()
  return SAFE_NAME.test(lower) ? lower : fallback
}

export class RemovalLog {
  private readonly counts = new Map<string, Removal>()

  add(kind: Removal['kind'], name: string): void {
    const key = `${kind} ${name}`
    const entry = this.counts.get(key)
    if (entry === undefined) this.counts.set(key, { kind, name, count: 1 })
    else entry.count += 1
  }

  list(): Removal[] {
    return [...this.counts.values()].map((entry) => ({ ...entry }))
  }
}
