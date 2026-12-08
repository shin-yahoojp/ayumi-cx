import { describe, expect, it } from 'vitest'
import {
  builds,
  ENDPOINT,
  FakeClock,
  FakeStorage,
  type Json,
  Lab,
  message,
  result,
  withLab,
} from './harness.ts'

const types = (request: { body: Json }): string[] =>
  (request.body.events as Json[]).map((event) => event.type as string)

describe.each(builds)('consent, opt-out and identity (%s build)', (build) => {
  const matrix: [consent: string | null, requireConsent: boolean, gpc: boolean, allowed: boolean][] = [
    [null, false, false, true],
    [null, false, true, false],
    [null, true, false, false],
    [null, true, true, false],
    ['granted', false, false, true],
    ['granted', false, true, true],
    ['granted', true, false, true],
    ['granted', true, true, true],
    ['denied', false, false, false],
    ['denied', false, true, false],
    ['denied', true, false, false],
    ['denied', true, true, false],
    ['something-else', false, false, false],
  ]

  it.each(matrix)(
    'consent %s, requireConsent %s, Global Privacy Control %s: allowed %s',
    async (consent, requireConsent, gpc, allowed) => {
      await withLab({ build, gpc }, async (lab) => {
        if (consent !== null) lab.storage.setItem('ayumi.c', consent)
        await lab.start({ requireConsent }, [
          ['record', 'opened'],
          ['setUser', 'user-1', 'proof'],
          ['setProfile', { plan: 'pro' }],
        ])
        lab.ayumi('record', 'later')
        lab.ayumi('flush')
        await lab.setHidden(true)
        await lab.setHidden(false)
        await lab.go('/other')
        await lab.tick(6_000)
        if (allowed) {
          expect(lab.requests.length).toBeGreaterThan(0)
          expect(lab.storage.getItem('ayumi.v')).not.toBeNull()
          expect(lab.storage.getItem('ayumi.s')).not.toBeNull()
        } else {
          expect(lab.requests).toHaveLength(0)
          expect(lab.storage.keys()).toEqual(consent === null ? [] : ['ayumi.c'])
          expect(lab.session.keys()).toEqual([])
        }
        expect(lab.storage.getItem('ayumi.c')).toBe(consent)
      })
    },
  )

  it.each([
    ['Global Privacy Control', { gpc: true }, {}],
    ['requireConsent', {}, { requireConsent: true }],
  ])(
    'deletes what an earlier allowed visit stored once %s makes the client not allowed',
    async (_signal, labOptions, initOptions) => {
      await withLab({ build, ...labOptions }, async (lab) => {
        lab.storage.setItem('ayumi.v', 'aaaaaaaa-1111-4222-8333-444444444444')
        lab.storage.setItem('ayumi.s', JSON.stringify({ id: 'session-000000000001', last: lab.clock.now }))
        lab.storage.setItem(
          'ayumi.q',
          JSON.stringify([
            [
              'aaaaaaaa-1111-4222-8333-444444444444',
              {
                id: 'queued',
                timestamp: new Date(lab.clock.now).toISOString(),
                type: 'custom',
                name: 'kept',
              },
            ],
          ]),
        )
        lab.storage.setItem(
          'ayumi.l.tab-earlier',
          JSON.stringify(['v', { id: 'x', timestamp: '2026-01-01T00:00:00.000Z' }]),
        )
        lab.storage.setItem('ayumi.other', 'untouched')
        lab.session.setItem('ayumi.t', 'tab-earlier')
        lab.session.setItem('ayumi.p', 'ABCDEFGHJK')
        await lab.start(initOptions)
        await lab.tick(6_000)
        expect(lab.requests).toHaveLength(0)
        expect(lab.storage.keys()).toEqual(['ayumi.other'])
        expect(lab.session.keys()).toEqual([])
      })
    },
  )

  it('treats only navigator.globalPrivacyControl === true as the signal', async () => {
    await withLab({ build, gpc: 'true' as unknown as boolean }, async (lab) => {
      await lab.start()
      expect(lab.requests).toHaveLength(1)
    })
  })

  it('optIn starts a session, emits the view with the original referrer and requests a decision', async () => {
    await withLab({ build, referrer: 'https://search.example.org/results?q=shoes' }, async (lab) => {
      await lab.start({ requireConsent: true })
      lab.window.history.pushState({}, '', '/second')
      await lab.tick()
      expect(lab.requests).toHaveLength(0)
      lab.ayumi('optIn')
      await lab.tick()
      expect(lab.storage.getItem('ayumi.c')).toBe('granted')
      expect(lab.requests).toHaveLength(1)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(types(lab.last)).toEqual(['session_start', 'page_view'])
      expect(lab.last.body.location.page).toEqual({
        url: 'https://shop.example.com/second',
        referrer: 'https://search.example.org/results',
      })
    })
  })

  it('optIn changes nothing else when the client was already allowed', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result())
      lab.ayumi('optIn')
      await lab.tick(6_000)
      expect(lab.storage.getItem('ayumi.c')).toBe('granted')
      expect(lab.requests).toHaveLength(1)
      expect(lab.queue()).toEqual([])
    })
  })

  it('optIn without a current location only stores the consent', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start({ requireConsent: true, autoPageView: false })
      lab.ayumi('optIn')
      await lab.tick(6_000)
      expect(lab.storage.keys()).toEqual(['ayumi.c'])
      expect(lab.requests).toHaveLength(0)
      lab.ayumi('record', 'now_allowed')
      expect(lab.types()).toEqual(['session_start', 'custom'])
    })
  })

  it('optOut deletes everything but the consent, removes messages without events and makes responses stale', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result([message({ backdrop: true })]))
      expect(lab.hosts()).toHaveLength(1)
      await lab.setHidden(true)
      await lab.setHidden(false)
      lab.ayumi('preview')
      lab.ayumi('record', 'queued')
      await lab.tick()
      const pending = lab.open()
      expect(pending.length).toBeGreaterThan(0)
      lab.storage.setItem('ayumi.l.another-tab', JSON.stringify(['v', { id: 'x' }]))
      expect(lab.session.keys().sort()).toEqual(['ayumi.p', 'ayumi.t'])
      lab.ayumi('optOut')
      expect(lab.storage.keys()).toEqual(['ayumi.c'])
      expect(lab.storage.getItem('ayumi.c')).toBe('denied')
      expect(lab.session.keys()).toEqual([])
      expect(lab.hosts()).toHaveLength(0)
      for (const request of pending) await request.respond(200, result([message({ campaignId: 'cmp_late' })]))
      await lab.tick(60_000)
      lab.ayumi('record', 'ignored')
      await lab.go('/elsewhere')
      await lab.setHidden(true)
      await lab.dispatch('pagehide')
      expect(lab.hosts()).toHaveLength(0)
      expect(lab.storage.keys()).toEqual(['ayumi.c'])
      expect(lab.session.keys()).toEqual([])
      expect(lab.open()).toEqual([])
      expect(lab.requests.filter((request) => !pending.includes(request)).length).toBe(
        lab.requests.length - pending.length,
      )
    })
  })

  it('sends nothing after optOut even when a retry was scheduled', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(503)
      expect(lab.clock.delays()).toHaveLength(1)
      lab.ayumi('optOut')
      await lab.tick(600_000)
      expect(lab.requests).toHaveLength(1)
      expect(lab.storage.keys()).toEqual(['ayumi.c'])
    })
  })

  it('honours optOut and optIn issued before init', async () => {
    await withLab({ build }, async (lab) => {
      lab.stub()
      lab.ayumi('optOut')
      lab.ayumi('init', { endpoint: ENDPOINT, clientKey: 'ck_web_example' })
      lab.load()
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(0)
      expect(lab.storage.keys()).toEqual(['ayumi.c'])
    })
  })

  it('stops when another tab opted out: no event, no request, messages removed', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result([message()]))
      await lab.tick()
      for (const request of lab.open()) await request.respond(200, result())
      expect(lab.hosts()).toHaveLength(1)
      const sent = lab.requests.length
      for (const key of lab.storage.keys()) lab.storage.removeItem(key)
      lab.storage.setItem('ayumi.c', 'denied')
      lab.ayumi('record', 'after')
      await lab.tick(6_000)
      expect(lab.hosts()).toHaveLength(0)
      expect(lab.requests).toHaveLength(sent)
      expect(lab.storage.keys()).toEqual(['ayumi.c'])
    })
  })

  it('reset keeps consent, renews visitor and session and re-emits the location with a new decision', async () => {
    await withLab({ build, title: 'Shoes' }, async (lab) => {
      lab.storage.setItem('ayumi.c', 'granted')
      await lab.start()
      const first = lab.last.body
      await lab.last.respond(200, result([message({ backdrop: true })]))
      await lab.tick()
      for (const request of lab.open()) await request.respond(200, result())
      expect(lab.hosts()).toHaveLength(1)
      await lab.tick(4_000)
      lab.ayumi('record', 'before_reset')
      lab.ayumi('reset')
      expect(lab.hosts()).toHaveLength(0)
      expect(lab.storage.getItem('ayumi.c')).toBe('granted')
      const renewed = lab.storage.getItem('ayumi.v')
      expect(renewed).not.toBe(first.visitorId)
      await lab.tick()
      const queued = lab.queue()
      expect(queued.map((entry) => entry[1].type)).toEqual([
        'custom',
        'page_leave',
        'session_start',
        'page_view',
      ])
      expect(queued.map((entry) => entry[0])).toEqual([first.visitorId, first.visitorId, renewed, renewed])
      expect(queued[1]?.[1].dwellMs).toBe(4_000)
      expect(queued[2]?.[1].sessionId).not.toBe(first.sessionId)
      expect(queued.some((entry) => entry[1].type === 'campaign_dismiss')).toBe(false)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(lab.last.body.visitorId).toBe(first.visitorId)
      expect(types(lab.last)).toEqual(['custom', 'page_leave'])
      await lab.last.respond(200, { accepted: 2, rejected: [], warnings: [] })
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(lab.last.body.visitorId).toBe(renewed)
      expect(lab.last.body.sessionId).toBe(queued[2]?.[1].sessionId)
      expect(types(lab.last)).toEqual(['session_start', 'page_view'])
      expect(lab.last.body.location.page.title).toBe('Shoes')
      await lab.last.respond(200, result([message({ campaignId: 'cmp_new' })]))
      expect(lab.host('cmp_new')).not.toBeNull()
    })
  })

  it('reset before the first page view of a tab without a location only renews the visitor', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start({ autoPageView: false })
      lab.ayumi('record', 'first')
      const before = lab.storage.getItem('ayumi.v')
      lab.ayumi('reset')
      lab.ayumi('record', 'second')
      const queued = lab.queue()
      expect(queued.map((entry) => entry[1].type)).toEqual([
        'session_start',
        'custom',
        'session_start',
        'custom',
      ])
      expect(queued[0]?.[0]).toBe(before)
      expect(queued[2]?.[0]).toBe(lab.storage.getItem('ayumi.v'))
      expect(queued[2]?.[0]).not.toBe(before)
      expect(queued[2]?.[1].sessionId).not.toBe(queued[0]?.[1].sessionId)
    })
  })

  it('stays inactive when the test write to localStorage fails', async () => {
    await withLab({ build }, async (lab) => {
      lab.storage.failWrites = 1
      await lab.start()
      expect(() => {
        lab.ayumi('record', 'nothing')
        lab.ayumi('setUser', 'user-1')
        lab.ayumi('page')
        lab.ayumi('reset')
        lab.ayumi('preview')
        lab.ayumi('flush')
      }).not.toThrow()
      await lab.setHidden(true)
      await lab.go('/other')
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(0)
      expect(lab.storage.keys()).toEqual([])
      expect(lab.session.keys()).toEqual([])
      expect(lab.warnings).toEqual([])
    })
  })

  it('stays inactive when localStorage cannot be reached at all', async () => {
    await withLab({ build }, async (lab) => {
      Object.defineProperty(lab.window, 'localStorage', {
        get() {
          throw new Error('The operation is insecure.')
        },
        configurable: true,
      })
      await lab.start()
      expect(() => {
        lab.ayumi('record', 'nothing')
        lab.ayumi('optOut')
        lab.ayumi('optIn')
      }).not.toThrow()
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(0)
    })
  })

  it('never throws into the page, whatever a command receives', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      const junk: unknown[] = [
        undefined,
        null,
        0,
        '',
        'x'.repeat(5000),
        [],
        {},
        () => 1,
        Symbol('s'),
        { name: {} },
        1n,
      ]
      expect(() => {
        for (const command of [
          'init',
          'record',
          'setUser',
          'setProfile',
          'page',
          'preview',
          'unknown',
          'toString',
          '__proto__',
          7,
          null,
        ]) {
          for (const first of junk) for (const second of junk) lab.ayumi(command, first, second, first)
        }
        lab.ayumi()
      }).not.toThrow()
      const sent = lab.events().filter((event) => event.type === 'custom')
      expect(sent.map((event) => event.name)).toEqual([])
    })
  })

  it('two tabs share one queue, agree on visitor and session and acknowledge only their own batch', async () => {
    const storage = new FakeStorage()
    const clock = new FakeClock()
    const first = new Lab({ build, storage, clock })
    const second = new Lab({ build, storage, clock, url: 'https://shop.example.com/cart' })
    try {
      await first.start()
      await second.start()
      expect(second.last.body.visitorId).toBe(first.last.body.visitorId)
      expect(second.last.body.sessionId).toBe(first.last.body.sessionId)
      expect(types(first.last)).toEqual(['session_start', 'page_view'])
      expect(types(second.last)).toEqual(['session_start', 'page_view', 'page_view'])
      second.ayumi('record', 'from_second')
      await first.last.respond(200, result())
      expect(first.types()).toEqual(['page_view', 'custom'])
      await second.last.respond(200, result())
      expect(first.types()).toEqual(['custom'])
      first.ayumi('flush')
      await first.tick()
      expect(types(first.last)).toEqual(['custom'])
      await first.last.respond(200, result())
      expect(storage.getItem('ayumi.q')).toBeNull()
    } finally {
      await first.close()
      await second.close()
    }
  })

  it('a tab that finds another visitor in storage behaves as after reset without creating a visitor', async () => {
    const storage = new FakeStorage()
    const clock = new FakeClock()
    const first = new Lab({ build, storage, clock })
    const second = new Lab({ build, storage, clock, url: 'https://shop.example.com/cart' })
    try {
      await first.start()
      const original = first.last.body.visitorId as string
      await first.last.respond(200, result([message()]))
      await first.tick()
      for (const request of first.open()) await request.respond(200, result())
      await second.start()
      await second.last.respond(200, result())
      expect(first.hosts()).toHaveLength(1)
      second.ayumi('reset')
      await second.tick()
      const renewed = storage.getItem('ayumi.v')
      expect(renewed).not.toBe(original)
      for (const request of second.open()) await request.respond(200, result())
      await second.tick()
      for (const request of second.open()) await request.respond(200, result())
      expect(storage.getItem('ayumi.q')).toBeNull()
      first.ayumi('record', 'in_first')
      await first.tick()
      expect(storage.getItem('ayumi.v')).toBe(renewed)
      expect(first.hosts()).toHaveLength(0)
      const queued = first.queue()
      expect(queued.map((entry) => [entry[0] === original ? 'old' : 'new', entry[1].type])).toEqual([
        ['old', 'page_leave'],
        ['new', 'custom'],
        ['new', 'page_view'],
      ])
      expect(queued.every((entry) => entry[0] === original || entry[0] === renewed)).toBe(true)
      expect(queued.some((entry) => entry[1].type === 'campaign_dismiss')).toBe(false)
    } finally {
      await first.close()
      await second.close()
    }
  })

  it('replaces a stored visitor id that does not have the required form', async () => {
    await withLab({ build }, async (lab) => {
      lab.storage.setItem('ayumi.v', 'Not A Visitor')
      await lab.start()
      expect(lab.last.body.visitorId).toMatch(/^[a-z0-9-]{16,64}$/)
      expect(lab.storage.getItem('ayumi.v')).toBe(lab.last.body.visitorId)
    })
  })

  it('logs one console warning when preview is entered while not allowed, in every build', async () => {
    await withLab({ build, url: 'https://shop.example.com/#ayumi_preview' }, async (lab) => {
      await lab.start({ requireConsent: true })
      lab.ayumi('preview')
      lab.ayumi('preview', true)
      await lab.tick(6_000)
      expect(lab.warnings).toHaveLength(1)
      expect(String(lab.warnings[0]?.[0])).toContain('Ayumi')
      expect(lab.session.keys()).toEqual([])
      expect(lab.requests).toHaveLength(0)
    })
  })

  it('works with the storage objects of the browser itself', async () => {
    await withLab({ build, realStorage: true }, async (lab) => {
      await lab.start()
      const storage = lab.window.localStorage
      expect(storage.getItem('ayumi.v')).toBe(lab.last.body.visitorId)
      await lab.setHidden(true)
      const leaves = Object.keys(storage).filter((key) => key.startsWith('ayumi.l.'))
      expect(leaves).toEqual([`ayumi.l.${String(lab.window.sessionStorage.getItem('ayumi.t'))}`])
      lab.ayumi('optOut')
      expect(Object.keys(storage)).toEqual(['ayumi.c'])
      expect(Object.keys(lab.window.sessionStorage)).toEqual([])
    })
  })
})
