export interface Clock {
  now(): number
}

export const systemClock: Clock = Object.freeze({ now: () => Date.now() })

export function epochSeconds(clock: Clock): number {
  return Math.floor(clock.now() / 1000)
}
