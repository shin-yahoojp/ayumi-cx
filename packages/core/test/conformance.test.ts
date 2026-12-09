import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  type PropertyCondition,
  bridgeMessageSchema,
  cleanReferrer,
  cleanUrl,
  evaluateTriggerConditions,
  formatTimestamp,
  parseTimestamp,
  pushOpenData,
  pushRefreshDue,
  pushTokenDigest,
  pushTokenValid,
  truncateTitle,
  validateBridgeMessage,
  validateEventName,
  validateProperties,
  validateScreenName,
  validateUserId,
} from '../src/index.js'

const DIRECTORY = new URL('../../clients/conformance/', import.meta.url)

const CORE_FILES = [
  'validation.json',
  'timestamps.json',
  'url-hygiene.json',
  'trigger-conditions.json',
  'bridge-messages.json',
  'push.json',
] as const
type CoreFile = (typeof CORE_FILES)[number]

const CLIENT_ONLY_FILES = ['backoff.json', 'transport.json', 'sessions.json', 'gate.json', 'links.json']

interface Vector {
  name: string
  scope?: string
  input: Record<string, unknown>
  expected: unknown
}

type Check = (vector: Vector) => void | Promise<void>

function load(file: CoreFile): Vector[] {
  return JSON.parse(readFileSync(new URL(file, DIRECTORY), 'utf8')) as Vector[]
}

const vectors = new Map<CoreFile, Vector[]>(CORE_FILES.map((file) => [file, load(file)]))
const consumed = new Map<CoreFile, Set<number>>(CORE_FILES.map((file) => [file, new Set<number>()]))

const VALIDATION_CHECKS: Readonly<Record<string, Check>> = {
  eventName: ({ input, expected }) => {
    expect(validateEventName(input.value)).toEqual(expected)
  },
  properties: ({ input, expected }) => {
    expect(validateProperties(input.value, 'event')).toEqual(expected)
  },
  profile: ({ input, expected }) => {
    expect(validateProperties(input.value, 'profile')).toEqual(expected)
  },
  userId: ({ input, expected }) => {
    expect(validateUserId(input.value)).toEqual(expected)
  },
  screenName: ({ input, expected }) => {
    expect(validateScreenName(input.value)).toEqual(expected)
  },
  title: ({ input, expected }) => {
    expect({ valid: true, value: truncateTitle(input.value as string) }).toEqual(expected)
  },
}

const URL_CHECKS: Readonly<Record<string, Check>> = {
  page: ({ input, expected }) => {
    expect(cleanUrl(input.url as string)).toBe(expected)
  },
  referrer: ({ input, expected }) => {
    expect(cleanReferrer(input.url as string)).toBe(expected)
  },
}

const PUSH_CHECKS: Readonly<Record<string, Check>> = {
  token: ({ input, expected }) => {
    expect(pushTokenValid(input.value)).toBe(expected)
  },
  digest: async ({ input, expected }) => {
    expect(await pushTokenDigest(input.token as string)).toBe(expected)
  },
  open: ({ input, expected }) => {
    const policy = {
      linkSchemes: input.linkSchemes as string[],
      allowHttpLinks: input.allowHttpLinks as boolean,
    }
    expect(pushOpenData(input.data as Record<string, unknown>, policy)).toEqual(expected)
  },
  refresh: ({ input, expected }) => {
    const stored = input.stored as Parameters<typeof pushRefreshDue>[0]
    const due = pushRefreshDue(
      stored,
      input.digest as string | null,
      input.visitorId as string,
      input.nowMs as number,
    )
    expect(due).toBe(expected)
  },
}

function byKind(checks: Readonly<Record<string, Check>>): (vector: Vector) => Check | undefined {
  return (vector) => {
    const kind = vector.input.kind
    return typeof kind === 'string' && Object.hasOwn(checks, kind) ? checks[kind] : undefined
  }
}

const SELECTORS: Readonly<Record<CoreFile, (vector: Vector) => Check | undefined>> = {
  'validation.json': byKind(VALIDATION_CHECKS),
  'url-hygiene.json': byKind(URL_CHECKS),
  'timestamps.json': () => (vector) => {
    const epochMs = vector.input.epochMs as number
    expect(formatTimestamp(epochMs)).toBe(vector.expected)
    expect(parseTimestamp(vector.expected as string)).toBe(epochMs)
  },
  'trigger-conditions.json': () => (vector) => {
    const conditions = vector.input.conditions as PropertyCondition[]
    const properties = vector.input.properties as Record<string, unknown>
    expect(evaluateTriggerConditions(conditions, properties)).toBe(vector.expected)
  },
  'push.json': byKind(PUSH_CHECKS),
  'bridge-messages.json': () => (vector) => {
    const message = validateBridgeMessage(vector.input.json as string, vector.input.linkCount as number)
    expect(message).toEqual(vector.expected)
    expect(bridgeMessageSchema.safeParse(message).success).toBe(vector.expected !== null)
  },
}

function cases(file: CoreFile): [string, number, Vector][] {
  return (vectors.get(file) ?? []).map((vector, index) => [
    `${vector.scope === undefined ? '' : `[${vector.scope}] `}${vector.name}`,
    index,
    vector,
  ])
}

describe('the shared conformance vectors', () => {
  it('are the eleven files this test knows about', () => {
    const files = readdirSync(DIRECTORY).filter((name) => name.endsWith('.json'))
    expect(files.sort()).toEqual([...CORE_FILES, ...CLIENT_ONLY_FILES].sort())
  })

  it('carry both scopes and every kind of validation.json', () => {
    const entries = vectors.get('validation.json') ?? []
    expect(new Set(entries.map((entry) => entry.scope))).toEqual(new Set(['all', 'apps']))
    expect(new Set(entries.map((entry) => entry.input.kind))).toEqual(new Set(Object.keys(VALIDATION_CHECKS)))
  })

  describe.each(CORE_FILES)('%s', (file) => {
    it.each(cases(file))('%s', async (_name, index, vector) => {
      const check = SELECTORS[file](vector)
      expect(check, 'no check of Core covers this entry').toBeDefined()
      await check?.(vector)
      consumed.get(file)?.add(index)
    })
  })

  it.each(CORE_FILES)('leave no entry of %s unchecked', (file) => {
    const entries = vectors.get(file) ?? []
    expect(entries.length).toBeGreaterThan(0)
    const missed = entries.filter((_entry, index) => consumed.get(file)?.has(index) !== true)
    expect(missed.map((entry) => entry.name)).toEqual([])
  })
})
