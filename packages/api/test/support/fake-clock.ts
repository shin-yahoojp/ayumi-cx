import type { Clock } from '../../src/kernel/ports/clock.js'

export const TEST_START_MS = Date.UTC(2026, 11, 1, 0, 0, 0, 0)

export interface FakeClock extends Clock {
  set(epochMs: number): void
  advance(ms: number): void
}

export function createFakeClock(startMs: number = TEST_START_MS): FakeClock {
  let current = startMs
  return {
    now: () => current,
    set(epochMs: number): void {
      current = epochMs
    },
    advance(ms: number): void {
      current += ms
    },
  }
}
