import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { packageDir } from '../scripts/bundle.ts'
import { builds, clientCode, type Json, Lab, message, result, withLab } from './harness.ts'

interface Vector {
  name: string
  scope?: 'all' | 'apps'
  input: Json
  expected: unknown
}

interface Hooks {
  validName(name: unknown): boolean
  scalars(input: unknown): Json | null | undefined
  cut(text: string, max: number): string
  matches(conditions: Json[], properties: Json): boolean
  iso(ms: number): string
  delay(failures: number, retryAfter: string | null, random: number): number
  plan(queue: unknown[], now: number, bytes: (event: Json) => number): [unknown[], number]
  victim(queue: unknown[]): number
  classify(status: number): number
  startsSession(last: number | null, now: number, type: string): boolean
  clean(url: string, originAndPath?: boolean): string | null
}

function vectors(file: string): Vector[] {
  const path = join(packageDir, '..', 'conformance', `${file}.json`)
  return JSON.parse(readFileSync(path, 'utf8')) as Vector[]
}

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

describe.each(['hooks', 'hooks-min'] as const)(
  'conformance vectors of the pure functions (%s build)',
  (kind) => {
    let lab: Lab
    let hooks: Hooks

    beforeAll(() => {
      lab = new Lab()
      lab.run(clientCode(kind))
      hooks = (lab.window as unknown as { ayumiTest: Hooks }).ayumiTest
    })

    afterAll(async () => {
      await lab.close()
    })

    const webCases = vectors('validation').filter((vector) => vector.scope === 'all')

    it('covers every kind of web validation case', () => {
      expect(new Set(webCases.map((vector) => vector.input.kind as string))).toEqual(
        new Set(['eventName', 'properties', 'profile', 'title']),
      )
    })

    it.each(webCases)('validation: $name', ({ input, expected }) => {
      if (input.kind === 'eventName') {
        expect({ valid: hooks.validName(input.value) }).toEqual(expected)
      } else if (input.kind === 'title') {
        expect({ valid: true, value: hooks.cut(input.value as string, 256) }).toEqual(expected)
      } else {
        const checked = hooks.scalars(input.value)
        expect(checked === null ? { valid: false } : { valid: true, value: plain(checked) }).toEqual(expected)
      }
    })

    it.each(vectors('trigger-conditions'))('trigger conditions: $name', ({ input, expected }) => {
      const properties = Object.assign(Object.create(null), input.properties) as Json
      expect(hooks.matches(input.conditions as Json[], properties)).toBe(expected)
    })

    it.each(vectors('timestamps'))('timestamps: $name', ({ input, expected }) => {
      expect(hooks.iso(input.epochMs as number)).toBe(expected)
    })

    it.each(vectors('backoff'))('backoff: $name', ({ input, expected }) => {
      const delay = hooks.delay(
        input.failures as number,
        input.retryAfter as string | null,
        input.random as number,
      )
      expect(Math.abs(delay - (expected as { delayMs: number }).delayMs)).toBeLessThanOrEqual(1)
    })

    it.each(vectors('transport').filter((vector) => vector.scope !== 'apps'))(
      'transport: $name',
      ({ input, expected }) => {
        if (input.kind === 'status') {
          expect(['retry', 'remove', 'drop'][hooks.classify(input.status as number)]).toBe(expected)
        } else if (input.kind === 'overflow') {
          const queue = (input.queue as string[]).map((type, index) => [
            'visitor-0000000000',
            { id: `e${index}`, type },
          ])
          expect(hooks.victim(queue)).toBe(expected)
        } else {
          const queue = (input.queue as Json[]).map((entry, index) => [
            entry.visitorId,
            {
              id: `e${index}`,
              timestamp: new Date(entry.createdAtMs as number).toISOString(),
              bytes: entry.bytes,
            },
          ])
          const [alive, take] = hooks.plan(queue, input.nowMs as number, (event) => event.bytes as number)
          const expired = queue.flatMap((entry, index) => (alive.includes(entry) ? [] : [index]))
          expect({ expired, take }).toEqual(expected)
        }
      },
    )

    it.each(vectors('sessions'))('sessions: $name', ({ input, expected }) => {
      expect(
        hooks.startsSession(
          input.lastEventAtMs as number | null,
          input.nowMs as number,
          input.eventType as string,
        ),
      ).toBe(expected)
    })

    it.each(vectors('url-hygiene'))('url hygiene: $name', ({ input, expected }) => {
      expect(hooks.clean(input.url as string, input.kind === 'referrer')).toBe(expected)
    })
  },
)

describe('conformance vector files', () => {
  it('are all present and non-empty', () => {
    for (const file of [
      'validation',
      'trigger-conditions',
      'timestamps',
      'backoff',
      'transport',
      'sessions',
      'gate',
      'url-hygiene',
    ]) {
      expect(vectors(file).length, file).toBeGreaterThan(0)
    }
  })

  it('exercise the three transport functions', () => {
    expect(new Set(vectors('transport').map((vector) => vector.input.kind as string))).toEqual(
      new Set(['batch', 'overflow', 'status']),
    )
  })
})

describe.each(builds)('conformance vectors of the gate, through the real client (%s build)', (build) => {
  it.each(vectors('gate'))('gate: $name', async ({ input, expected }) => {
    await withLab({ build }, async (lab) => {
      const steps = input.steps as Json[]
      const fires = steps.filter((step) => step.op === 'fire')
      expect(fires.length).toBeLessThanOrEqual(10)
      await lab.start()
      const messages = fires.map((step, index) => {
        const spec = step.message as Json
        const system = spec.system === true
        const made = message({
          campaignId: spec.campaignId as string,
          variantId: spec.variantId as string | null,
          coexistence: spec.coexistence as 'exclusive' | 'parallel',
          position: (spec.position as string | null) ?? undefined,
          trigger: { type: 'event', name: `step_${index}` },
          ...(system ? { system: 'pairing' as const } : {}),
        })
        if (step.renders === false) (made.content as Json).frame = '<div id="ayumi-root"></div>'
        return made
      })
      await lab.last.respond(200, result(messages))
      const fired = new Set<string>()
      const outcomes: string[] = []
      let fireIndex = 0
      for (const step of steps) {
        const before = lab.events().length
        const hostsBefore = lab.hosts().length
        if (step.op === 'close') {
          const host = lab.host(step.campaignId as string)
          if (host === null) {
            outcomes.push('none')
          } else {
            await lab.click(lab.frame(step.campaignId as string).getElementById('ayumi-close'))
            const added = lab.events().slice(before)
            expect(added.map((event) => [event.type, event.reason])).toEqual([['campaign_dismiss', 'user']])
            expect(lab.hosts()).toHaveLength(hostsBefore - 1)
            outcomes.push('closed')
          }
          continue
        }
        const spec = step.message as Json
        lab.ayumi('record', `step_${fireIndex}`)
        fireIndex += 1
        const added = lab
          .events()
          .slice(before)
          .filter((event) => (event.type as string).startsWith('campaign_'))
        const rendered = lab.hosts().length - hostsBefore
        if (spec.system === true) {
          expect(added).toEqual([])
          expect(rendered).toBe(1)
          outcomes.push('system')
        } else if (added.length === 0) {
          expect(rendered).toBe(0)
          outcomes.push(fired.has(spec.campaignId as string) ? 'ignore' : 'discard')
        } else {
          expect(added).toHaveLength(1)
          const event = added[0]!
          expect(event.token).toBe(`token-${spec.campaignId as string}`)
          if (event.type === 'campaign_impression') {
            expect(rendered).toBe(1)
            outcomes.push('impression')
          } else {
            expect(event.type).toBe('campaign_exposure')
            expect(rendered).toBe(0)
            outcomes.push(
              event.renderError === undefined
                ? 'exposure'
                : event.renderError === 'occupied'
                  ? 'occupied'
                  : 'failed',
            )
          }
        }
        fired.add(spec.campaignId as string)
      }
      expect(outcomes).toEqual(expected)
    })
  })
})
