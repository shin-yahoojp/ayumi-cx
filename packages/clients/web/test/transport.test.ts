import { describe, expect, it } from 'vitest'
import {
  builds,
  ENDPOINT,
  type Json,
  type Lab,
  message,
  type QueueEntry,
  result,
  withLab,
} from './harness.ts'

const OTHER = '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

function entries(
  lab: Lab,
  visitorId: string,
  count: number,
  type = 'custom',
  extra: Json = {},
): QueueEntry[] {
  return Array.from({ length: count }, (_, index): QueueEntry => [
    visitorId,
    {
      id: `${visitorId.slice(0, 4)}-${type}-${String(index).padStart(3, '0')}`,
      timestamp: new Date(lab.clock.now - 60_000).toISOString(),
      sessionId: 'session-000000000001',
      type,
      ...(type === 'custom' ? { name: 'seeded' } : {}),
      ...extra,
    },
  ])
}

const types = (request: { body: Json }): string[] =>
  (request.body.events as Json[]).map((event) => event.type as string)

describe.each(builds)('delivery state machine (%s build)', (build) => {
  it('builds the envelope of the specification and nothing else', async () => {
    await withLab(
      {
        build,
        language: 'ja-JP',
        userAgent: 'Mozilla/5.0 (Linux; Android 14) Mobile Safari',
        title: 'Shoes',
      },
      async (lab) => {
        await lab.start({ appVersion: '2.4.1' })
        const { body, init, url } = lab.last
        expect(url).toBe(`${ENDPOINT}/v1/decide`)
        expect(Object.keys(body).sort()).toEqual(
          [
            'clientKey',
            'clientTime',
            'clientVersion',
            'device',
            'events',
            'location',
            'platform',
            'sessionId',
            'visitorId',
          ].sort(),
        )
        expect(body.visitorId).toMatch(UUID)
        expect(body.visitorId).toBe(lab.storage.getItem('ayumi.v'))
        expect(body.clientTime).toBe(new Date(lab.clock.now).toISOString())
        expect(body.clientTime).toMatch(ISO)
        expect(body.device.locale).toBe('ja-JP')
        expect(body.device.deviceType).toBe('mobile')
        expect(body.device.appVersion).toBe('2.4.1')
        expect(typeof body.device.timezone).toBe('string')
        expect(body.device.osVersion).toBeUndefined()
        for (const event of body.events as Json[]) {
          expect(event.id).toMatch(UUID)
          expect(event.timestamp).toMatch(ISO)
          expect(event.sessionId).toBe(body.sessionId)
        }
        expect(body.sessionId).toMatch(UUID)
        expect(init.method).toBe('POST')
        expect(init.redirect).toBe('manual')
        expect(init.credentials).toBe('omit')
        expect(init.cache).toBe('no-store')
        expect(init.referrerPolicy).toBe('origin')
        expect(init.keepalive).toBe(false)
        expect(init.headers).toBeUndefined()
        expect(typeof init.body).toBe('string')
      },
    )
  })

  it.each([
    ['Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Mobile/15E148', 0, 'tablet'],
    ['Mozilla/5.0 (Linux; Android 14; Tablet) Safari', 0, 'tablet'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari', 5, 'tablet'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari', 0, 'desktop'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148', 5, 'mobile'],
    ['Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0', 0, 'desktop'],
  ])('derives the device type from %s with %i touch points', async (userAgent, maxTouchPoints, expected) => {
    await withLab({ build, userAgent, maxTouchPoints }, async (lab) => {
      await lab.start()
      expect(lab.last.body.device.deviceType).toBe(expected)
    })
  })

  it('omits device values that do not fit their limit', async () => {
    await withLab({ build, language: 'x'.repeat(36) }, async (lab) => {
      await lab.start({ appVersion: 'v'.repeat(33) })
      expect(lab.last.body.device.locale).toBeUndefined()
      expect(lab.last.body.device.appVersion).toBeUndefined()
    })
  })

  it('sends at most 20 events per request and the decision with the last batch', async () => {
    await withLab({ build }, async (lab) => {
      lab.storage.setItem('ayumi.v', OTHER)
      lab.storage.setItem('ayumi.q', JSON.stringify(entries(lab, OTHER, 25)))
      await lab.start()
      expect(lab.requests).toHaveLength(1)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(lab.last.body.events).toHaveLength(20)
      expect(lab.last.body.location).toBeUndefined()
      expect(lab.last.body.sessionId).toBeUndefined()
      await lab.last.respond(200, { accepted: 20, rejected: [], warnings: [] })
      expect(lab.requests).toHaveLength(2)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(types(lab.last)).toEqual([
        ...Array.from({ length: 5 }, () => 'custom'),
        'session_start',
        'page_view',
      ])
      await lab.last.respond(200, result())
      expect(lab.queue()).toEqual([])
      expect(lab.requests).toHaveLength(2)
    })
  })

  it('sends the events of an earlier visitor under their own visitor id, then decides for the current one', async () => {
    await withLab({ build }, async (lab) => {
      lab.storage.setItem('ayumi.q', JSON.stringify(entries(lab, OTHER, 3)))
      await lab.start()
      const current = lab.storage.getItem('ayumi.v')
      expect(current).not.toBe(OTHER)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(lab.last.body.visitorId).toBe(OTHER)
      expect(lab.last.body.events).toHaveLength(3)
      await lab.last.respond(200, { accepted: 3, rejected: [], warnings: [] })
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(lab.last.body.visitorId).toBe(current)
      expect(types(lab.last)).toEqual(['session_start', 'page_view'])
    })
  })

  it('never sends the decision with a batch of another visitor even when it is the last batch', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result())
      const mine = lab.storage.getItem('ayumi.v')
      lab.storage.setItem('ayumi.q', JSON.stringify(entries(lab, OTHER, 2)))
      await lab.go('/next')
      expect(lab.requests).toHaveLength(2)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(lab.last.body.visitorId).toBe(OTHER)
      await lab.last.respond(200, { accepted: 2, rejected: [], warnings: [] })
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(lab.last.body.visitorId).toBe(mine)
      expect(types(lab.last)).toEqual(['page_leave', 'page_view'])
    })
  })

  it('sends a decision with no events when the queue is empty', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result())
      lab.ayumi('preview')
      await lab.tick()
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(lab.last.body.events).toEqual([])
    })
  })

  it('ends a batch at 60 KiB of serialized events', async () => {
    await withLab({ build }, async (lab) => {
      lab.storage.setItem('ayumi.v', OTHER)
      lab.storage.setItem(
        'ayumi.q',
        JSON.stringify(entries(lab, OTHER, 3, 'custom', { pad: 'é'.repeat(14_000) })),
      )
      await lab.start({ autoPageView: false })
      lab.ayumi('flush')
      await lab.tick()
      expect(lab.last.body.events).toHaveLength(2)
      expect(lab.last.init.keepalive).toBe(false)
    })
  })

  it('flushes 5 seconds after an event was queued', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start({ autoPageView: false })
      lab.ayumi('record', 'waited')
      await lab.tick(4_999)
      expect(lab.requests).toHaveLength(0)
      await lab.tick(1)
      expect(lab.requests).toHaveLength(1)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(types(lab.last)).toEqual(['session_start', 'custom'])
    })
  })

  it('flushes when the queue reaches 20 events', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start({ autoPageView: false })
      for (let index = 0; index < 18; index += 1) lab.ayumi('record', 'burst')
      await lab.tick()
      expect(lab.requests).toHaveLength(0)
      lab.ayumi('record', 'burst')
      await lab.tick()
      expect(lab.requests).toHaveLength(1)
      expect(lab.last.body.events).toHaveLength(20)
    })
  })

  it('flushes as soon as a user_link is queued and on the flush command', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start({ autoPageView: false })
      lab.ayumi('setUser', ' user-17 ', 'proof-value', { plan: 'pro' })
      await lab.tick()
      expect(lab.requests).toHaveLength(1)
      const link = (lab.last.body.events as Json[]).at(-1)
      expect(link).toMatchObject({
        type: 'user_link',
        userId: 'user-17',
        proof: 'proof-value',
        profile: { plan: 'pro' },
      })
      await lab.last.respond(200, { accepted: 2, rejected: [], warnings: [] })
      lab.ayumi('record', 'later')
      lab.ayumi('flush')
      await lab.tick()
      expect(lab.requests).toHaveLength(2)
      expect(types(lab.last)).toEqual(['custom'])
    })
  })

  it('flushes with keepalive when the page becomes hidden', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result())
      lab.ayumi('record', 'before_hiding')
      await lab.setHidden(true)
      expect(lab.requests).toHaveLength(2)
      expect(lab.last.init.keepalive).toBe(true)
      expect(types(lab.last)).toEqual(['custom'])
    })
  })

  it('does not set keepalive for a body above 60 KiB', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result())
      lab.ayumi('record', 'big', { note: 'n'.repeat(62_000) })
      await lab.setHidden(true)
      expect(lab.last.init.keepalive).toBe(false)
    })
  })

  it('keeps one request in flight and remembers a flush that arrives meanwhile', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      lab.ayumi('record', 'during')
      lab.ayumi('flush')
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(1)
      await lab.last.respond(200, result())
      expect(lab.requests).toHaveLength(2)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(types(lab.last)).toEqual(['custom'])
    })
  })

  it.each([200, 201, 204, 299])(
    'removes the batch on %i whatever the individual outcomes',
    async (status) => {
      await withLab({ build }, async (lab) => {
        await lab.start()
        const sent = (lab.last.body.events as Json[]).map((event) => event.id as string)
        await lab.last.respond(status, {
          accepted: 0,
          rejected: sent.map((id) => ({ id, reason: 'invalid_event' })),
          warnings: [],
          messages: [],
        })
        expect(lab.queue()).toEqual([])
        expect(lab.clock.delays()).toEqual([])
      })
    },
  )

  it.each([0, 100, 199, 300, 301, 307, 308, 400, 401, 403, 404, 413, 415, 499, 600])(
    'drops the batch on %i, clears the decision and uses none of its messages',
    async (status) => {
      await withLab({ build }, async (lab) => {
        await lab.start()
        await lab.last.respond(status, result([message()]))
        expect(lab.queue()).toEqual([])
        expect(lab.hosts()).toHaveLength(0)
        expect(lab.clock.delays()).toEqual([])
        lab.ayumi('record', 'after_drop')
        await lab.tick(5_000)
        expect(lab.requests).toHaveLength(2)
        expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      })
    },
  )

  it.each([408, 429, 500, 502, 503, 599])(
    'keeps the events on %i and retries after the back-off',
    async (status) => {
      await withLab({ build }, async (lab) => {
        await lab.start()
        const first = lab.last.body
        lab.random = 0
        await lab.last.respond(status, { error: { code: 'unavailable' } })
        expect(lab.events().map((event) => event.id)).toEqual(
          (first.events as Json[]).map((event) => event.id),
        )
        expect(lab.clock.delays()).toEqual([800])
        lab.ayumi('flush')
        await lab.tick(799)
        expect(lab.requests).toHaveLength(1)
        await lab.tick(1)
        expect(lab.requests).toHaveLength(2)
        expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
        expect(lab.last.body.events).toEqual(first.events)
        expect(lab.last.body.clientTime).not.toBe(first.clientTime)
        expect(lab.last.body.clientTime).toBe(new Date(lab.clock.now).toISOString())
      })
    },
  )

  it('doubles the delay with every failure up to 300 seconds and starts over after a success', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start({ autoPageView: false })
      lab.ayumi('setUser', 'user-1', 'proof')
      await lab.tick()
      lab.random = 0.5
      const observed: number[] = []
      for (let attempt = 0; attempt < 11; attempt += 1) {
        await lab.last.fail()
        const [delay] = lab.clock.delays()
        observed.push(delay!)
        await lab.tick(delay)
      }
      expect(observed).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300].map((seconds) => seconds * 1000))
      await lab.last.respond(200, { accepted: 2, rejected: [], warnings: [] })
      expect(lab.queue()).toEqual([])
      lab.ayumi('setUser', 'user-1', 'proof')
      await lab.tick()
      await lab.last.respond(503)
      expect(lab.clock.delays()).toEqual([1000])
    })
  })

  it.each([
    ['7', 0.5, 7_700],
    ['1', 0, 1_000],
    ['600', 0.999, 600 * 1.1998 * 1000],
    [' 30 ', 0, 30_000],
    ['0', 0.5, 1_000],
    ['601', 0.5, 1_000],
    ['2.5', 0.5, 1_000],
    ['Wed, 02 Dec 2026 09:30:00 GMT', 0.5, 1_000],
  ])('handles Retry-After "%s"', async (header, random, expected) => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      lab.random = random
      await lab.last.respond(429, { error: { code: 'rate_limited' } }, { 'Retry-After': header })
      expect(lab.clock.delays()).toHaveLength(1)
      expect(Math.abs(lab.clock.delays()[0]! - expected)).toBeLessThanOrEqual(1)
    })
  })

  it('treats a failed fetch as a network error and delivers after the connection returns', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      const expected = (lab.last.body.events as Json[]).map((event) => event.id)
      await lab.last.fail()
      lab.ayumi('record', 'offline')
      await lab.tick(5_000)
      await lab.last.fail()
      expect(lab.requests).toHaveLength(2)
      await lab.tick(3_000)
      expect(lab.requests).toHaveLength(3)
      expect((lab.last.body.events as Json[]).map((event) => event.id).slice(0, 2)).toEqual(expected)
      expect(types(lab.last)).toEqual(['session_start', 'page_view', 'custom'])
      await lab.last.respond(200, result())
      expect(lab.queue()).toEqual([])
    })
  })

  it('times a request out after 10 seconds and counts it as a network error', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      const request = lab.last
      await lab.tick(9_999)
      expect(request.init.signal?.aborted).toBe(false)
      await lab.tick(1)
      expect(request.init.signal?.aborted).toBe(true)
      expect(lab.events()).toHaveLength(2)
      expect(lab.clock.delays()).toEqual([1000])
      await lab.tick(1_000)
      expect(lab.requests).toHaveLength(2)
    })
  })

  it('accepts a 2xx decision whose body cannot be read: events are acknowledged, no messages', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200)
      expect(lab.queue()).toEqual([])
      expect(lab.hosts()).toHaveLength(0)
      expect(lab.clock.delays()).toEqual([])
    })
  })

  it('gives up a decision after 30 seconds and sends its events through /v1/events', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      lab.random = 0.5
      const urls: string[] = []
      while (lab.clock.now - Date.UTC(2026, 11, 1, 9, 30, 0, 0) < 31_000) {
        urls.push(lab.last.url)
        await lab.last.respond(503)
        await lab.tick(lab.clock.delays()[0])
      }
      expect(new Set(urls)).toEqual(new Set([`${ENDPOINT}/v1/decide`]))
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(types(lab.last)).toEqual(['session_start', 'page_view'])
      await lab.last.respond(200, result([message()]))
      expect(lab.hosts()).toHaveLength(0)
      expect(lab.queue()).toEqual([])
    })
  })

  it('ignores the messages of a decision that is answered after its 30 seconds', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      lab.random = 0
      await lab.tick(9_000)
      await lab.last.respond(503)
      await lab.tick(800)
      await lab.tick(9_000)
      await lab.last.respond(503)
      await lab.tick(1_600)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      await lab.tick(9_700)
      await lab.last.respond(200, result([message()]))
      expect(lab.hosts()).toHaveLength(0)
      expect(lab.queue()).toEqual([])
    })
  })

  it('ignores the messages of a response that became stale through reset, but acknowledges its events', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      const first = lab.last
      const before = first.body.visitorId
      lab.ayumi('reset')
      await lab.tick()
      await first.respond(200, result([message()]))
      expect(lab.hosts()).toHaveLength(0)
      const left = lab.queue()
      expect(left.map((entry) => entry[1].type)).toEqual(['page_leave', 'session_start', 'page_view'])
      expect(left[0]?.[0]).toBe(before)
      expect(left[1]?.[0]).not.toBe(before)
    })
  })

  it('contacts only the configured endpoint and never follows a redirect', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(0, undefined, { Location: 'https://elsewhere.example.org/v1/decide' })
      lab.ayumi('record', 'again')
      await lab.tick(5_000)
      await lab.last.respond(307, undefined, { Location: 'https://elsewhere.example.org/v1/events' })
      await lab.tick(60_000)
      expect(lab.requests).toHaveLength(2)
      for (const request of lab.requests) {
        expect(request.url.startsWith(`${ENDPOINT}/v1/`)).toBe(true)
        expect(request.init.redirect).toBe('manual')
      }
      expect(lab.queue()).toEqual([])
    })
  })

  it.each([
    ['http://ayumi.example.com', false],
    ['http://localhost:8787', true],
    ['http://127.0.0.1:8787', true],
    ['http://[::1]:8787', true],
    ['http://localhost.example.com', false],
    ['http://127.0.0.1.example.com', false],
    ['ftp://ayumi.example.com', false],
    ['//ayumi.example.com', false],
    ['not a url', false],
    ['https://ayumi.example.com/base/', true],
  ])('endpoint %s is accepted: %s', async (endpoint, accepted) => {
    await withLab({ build }, async (lab) => {
      await lab.start({ endpoint })
      lab.ayumi('record', 'probe')
      await lab.tick(5_000)
      expect(lab.requests.length > 0).toBe(accepted)
      if (accepted) {
        const origin = endpoint.replace(/\/$/, '')
        expect(lab.requests[0]?.url).toBe(`${origin}/v1/decide`)
      } else {
        expect(lab.storage.keys()).toEqual([])
      }
    })
  })

  it.each([undefined, '', 7, null])('stays inactive with the client key %s', async (clientKey) => {
    await withLab({ build }, async (lab) => {
      await lab.start({ clientKey })
      lab.ayumi('record', 'probe')
      await lab.tick(5_000)
      expect(lab.requests).toHaveLength(0)
      expect(lab.storage.keys()).toEqual([])
    })
  })

  it('logs every queued event, request, response and decision in the debug build only', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result([message()]))
      const labels = new Set(lab.logs.map((entry) => entry[1]))
      if (build === 'debug') {
        expect(lab.logs.every((entry) => entry[0] === '[ayumi]')).toBe(true)
        expect([...labels]).toEqual(expect.arrayContaining(['event', 'request', 'response', 'decision']))
      } else {
        expect(lab.logs).toEqual([])
      }
      expect(lab.warnings).toEqual([])
    })
  })
})
