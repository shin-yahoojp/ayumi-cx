import { describe, expect, it } from 'vitest'
import { mayFollowAppLink, pushOpenData, pushRefreshDue, pushTokenValid } from '../../src/campaigns/index.js'
import { localTimeToInstant } from '../../src/conventions/index.js'
import { SnippetError, pushSnippet } from '../../src/install/index.js'
import type { Client } from '../../src/model/index.js'

const SCRIPT_SCHEME = ['java', 'script:'].join('')
const POLICY = { linkSchemes: ['ExampleApp'], allowHttpLinks: false }
const VISITOR = '3f0e2a52-7c1b-4d0e-9a57-0d7b1c2e4f60'
const DAY = 86_400_000

describe('pushTokenValid', () => {
  it('accepts only strings of the FCM token pattern', () => {
    expect(pushTokenValid('a'.repeat(32))).toBe(true)
    for (const value of [undefined, null, 42, 'a'.repeat(31), `${'a'.repeat(40)}\n`, `${'a'.repeat(40)}=`]) {
      expect(pushTokenValid(value)).toBe(false)
    }
  })
})

describe('mayFollowAppLink and pushOpenData', () => {
  it('follows https, mailto, tel and listed schemes case-insensitively', () => {
    expect(mayFollowAppLink('https://shop.example.com/a', POLICY)).toBe(true)
    expect(mayFollowAppLink('exampleapp://sale', POLICY)).toBe(true)
    expect(mayFollowAppLink('tel:+810000000000', POLICY)).toBe(true)
  })

  it.each([
    `${SCRIPT_SCHEME}alert(1)`,
    `${SCRIPT_SCHEME.toUpperCase()}alert(1)`,
    'intent://x#Intent;end',
    'http://shop.example.com/',
    'https:shop.example.com',
    'https://user@shop.example.com/',
    'https:///path',
    'https://shop.example.com/a b',
    'https://shop.example.com\\@evil.example.org/',
    '/relative',
    'otherapp://x',
    '1http://x',
  ])('does not follow %s', (url) => {
    expect(mayFollowAppLink(url, POLICY)).toBe(false)
  })

  it('reads only own keys of the data', () => {
    const inherited = Object.create({ ayumi: 'a.b' }) as Record<string, unknown>
    expect(pushOpenData(inherited, POLICY)).toEqual({ record: false, link: null })
    expect(pushOpenData({ ayumi: 'a.b', ayumi_link: 42 }, POLICY)).toEqual({ record: true, link: null })
  })
})

describe('pushRefreshDue', () => {
  const stored = { digest: '0123456789abcdef', visitorId: VISITOR, atMs: 10 * DAY }

  it('registers again after 30 days, for another visitor and when the clock went back', () => {
    expect(pushRefreshDue(stored, stored.digest, VISITOR, 40 * DAY - 1)).toBe('none')
    expect(pushRefreshDue(stored, stored.digest, VISITOR, 40 * DAY)).toBe('register')
    expect(pushRefreshDue(stored, stored.digest, 'v-other-visitor-1', 11 * DAY)).toBe('register')
    expect(pushRefreshDue(stored, stored.digest, VISITOR, 9 * DAY)).toBe('register')
    expect(pushRefreshDue(stored, null, VISITOR, 11 * DAY)).toBe('remove')
  })
})

describe('localTimeToInstant', () => {
  it('converts a local wall-clock time to its instant', () => {
    expect(localTimeToInstant('2026-03-10', '09:30', 'Asia/Tokyo')).toBe(
      Date.parse('2026-03-10T00:30:00.000Z'),
    )
    expect(localTimeToInstant('2026-07-01', '00:00', 'UTC')).toBe(Date.parse('2026-07-01T00:00:00.000Z'))
  })

  it('refuses a local time skipped by daylight saving and takes the earlier of a repeated one', () => {
    expect(localTimeToInstant('2026-03-08', '02:30', 'America/New_York')).toBeNull()
    expect(localTimeToInstant('2026-11-01', '01:30', 'America/New_York')).toBe(
      Date.parse('2026-11-01T05:30:00.000Z'),
    )
    expect(localTimeToInstant('2026-10-25', '02:30', 'Europe/Berlin')).toBe(
      Date.parse('2026-10-25T00:30:00.000Z'),
    )
    expect(localTimeToInstant('2026-03-29', '02:30', 'Europe/Berlin')).toBeNull()
  })

  it.each([
    ['2026-02-30', '10:00'],
    ['2026-13-01', '10:00'],
    ['2026-1-01', '10:00'],
    ['2026-01-01', '24:00'],
    ['2026-01-01', '10:60'],
    ['2026-01-01', '10:00:00'],
    ['', ''],
  ])('refuses %s %s', (date, time) => {
    expect(localTimeToInstant(date, time, 'Asia/Tokyo')).toBeNull()
  })

  it('throws for a time zone that does not exist', () => {
    expect(() => localTimeToInstant('2026-01-01', '10:00', 'Nowhere/City')).toThrow()
  })
})

describe('pushSnippet', () => {
  it.each([
    ['ios', 'AyumiPush.swift', 'swift', 'Ayumi.shared.setPushToken'],
    ['android', 'AyumiPush.kt', 'kotlin', 'Ayumi.pushOpened(extras)'],
    ['flutter', 'ayumi_push.dart', 'dart', 'Ayumi.instance.pushOpened(data)'],
  ] as const)('writes the %s snippet', (client, fileName, language, call) => {
    const snippet = pushSnippet(client)
    expect(snippet).toMatchObject({ fileName, language })
    expect(snippet.code).toContain(call)
    expect(snippet.code.endsWith('\n')).toBe(true)
  })

  it('has no snippet for the web', () => {
    expect(() => pushSnippet('web')).toThrow(SnippetError)
    expect(() => pushSnippet('desktop' as Client)).toThrow(SnippetError)
  })
})
