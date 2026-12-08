import { describe, expect, it } from 'vitest'
import { builds, CLIENT_KEY, ENDPOINT, FakeStorage, type Json, message, result, withLab } from './harness.ts'

const names = (events: Json[]): string[] =>
  events.filter((event) => event.type === 'custom').map((event) => event.name as string)

describe.each(builds)('failing closed (%s build)', (build) => {
  it('persists nothing on pagehide after another tab opted out', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start()
      await lab.tick(6_000)
      const before = lab.requests.length
      lab.storage.setItem('ayumi.c', 'denied')
      lab.storage.removeItem('ayumi.v')
      lab.storage.removeItem('ayumi.s')
      await lab.dispatch('pagehide')
      await lab.tick(6_000)
      expect(lab.storage.keys()).toEqual(['ayumi.c'])
      expect(lab.requests).toHaveLength(before)
    })
  })

  it('persists nothing on a navigation after another tab opted out', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start()
      await lab.tick(6_000)
      const before = lab.requests.length
      lab.storage.setItem('ayumi.c', 'denied')
      lab.storage.removeItem('ayumi.v')
      lab.storage.removeItem('ayumi.s')
      await lab.go('/next')
      lab.ayumi('page', { url: '/named' })
      await lab.tick(6_000)
      expect(lab.storage.keys()).toEqual(['ayumi.c'])
      expect(lab.requests).toHaveLength(before)
    })
  })

  it('stays opted out on this page when the refusal cannot be stored', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start()
      await lab.tick(6_000)
      const before = lab.requests.length
      lab.storage.failOn = (key) => key === 'ayumi.c'
      lab.storage.failWrites = 1_000
      expect(() => {
        lab.ayumi('optOut')
      }).not.toThrow()
      lab.ayumi('record', 'after_refusal')
      lab.ayumi('setUser', 'user-1')
      await lab.go('/next')
      await lab.setHidden(true)
      await lab.setHidden(false)
      await lab.tick(6_000)
      expect(lab.storage.keys()).toEqual([])
      expect(lab.session.keys()).toEqual([])
      expect(lab.requests).toHaveLength(before)

      lab.ayumi('optIn')
      lab.ayumi('record', 'still_refused')
      await lab.tick(6_000)
      expect(lab.storage.keys()).toEqual([])
      expect(lab.requests).toHaveLength(before)

      lab.storage.failWrites = 0
      lab.ayumi('optIn')
      lab.ayumi('record', 'granted_again')
      await lab.tick(6_000)
      expect(lab.storage.getItem('ayumi.c')).toBe('granted')
      expect(names(lab.sent())).toEqual(['granted_again'])
    })
  })

  it('stays inactive when sessionStorage cannot be written', async () => {
    const sessionStorage = new FakeStorage()
    sessionStorage.failWrites = 1_000
    await withLab({ build, sessionStorage }, async (lab) => {
      await lab.start({}, [['record', 'opened']])
      lab.ayumi('record', 'later')
      await lab.go('/next')
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(0)
      expect(lab.storage.keys()).toEqual([])
      expect(lab.session.keys()).toEqual([])
    })
  })

  it('still flushes when the document is hidden and the provisional leave cannot be stored', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start()
      lab.ayumi('record', 'before_hiding')
      lab.storage.failOn = (key) => key.startsWith('ayumi.l.')
      lab.storage.failWrites = 1_000
      await lab.setHidden(true)
      expect(names(lab.sent())).toEqual(['before_hiding'])
      expect(lab.last.init.keepalive).toBe(true)
      expect(lab.storage.keys().filter((key) => key.startsWith('ayumi.l.'))).toEqual([])
    })
  })

  it('ignores a dwell trigger outside 1 to 3,600 seconds', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      const decide = await lab.decision()
      lab.answer = () => [200, result()]
      await decide.respond(
        200,
        result([
          message({ campaignId: 'cmp_in', position: 'top', trigger: { type: 'dwell', seconds: 3_600 } }),
          message({ campaignId: 'cmp_over', position: 'bottom', trigger: { type: 'dwell', seconds: 3_601 } }),
          message({
            campaignId: 'cmp_huge',
            position: 'center',
            trigger: { type: 'dwell', seconds: 1e15 },
          }),
          message({
            campaignId: 'cmp_under',
            position: 'top-left',
            trigger: { type: 'dwell', seconds: 0.5 },
          }),
        ]),
      )
      await lab.tick(3_599_000)
      expect(lab.hosts()).toHaveLength(0)
      await lab.tick(200_000)
      expect(lab.hosts().map((host) => host.getAttribute('data-ayumi'))).toEqual(['cmp_in'])
    })
  })

  it('shows no further message once consent is found withdrawn while messages are being shown', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      const decide = await lab.decision()
      const read = lab.storage.getItem.bind(lab.storage)
      lab.storage.getItem = (key) => (key === 'ayumi.c' && lab.hosts().length > 0 ? 'denied' : read(key))
      await decide.respond(
        200,
        result([
          message({ campaignId: 'cmp_a', position: 'top' }),
          message({ campaignId: 'cmp_b', position: 'bottom' }),
          message({ campaignId: 'cmp_c', position: 'center', trigger: { type: 'dwell', seconds: 5 } }),
        ]),
      )
      expect(lab.hosts()).toHaveLength(0)
      lab.answer = () => [200, result()]
      lab.ayumi('optIn')
      await lab.tick(60_000)
      expect(lab.hosts()).toHaveLength(0)
      expect(lab.sent().filter((event) => (event.type as string).startsWith('campaign_'))).toEqual([])
    })
  })
})

describe.each(builds)('opting in again (%s build)', (build) => {
  it('reports the document referrer, not an earlier page, for the view after optOut and optIn', async () => {
    await withLab({ build, referrer: 'https://search.example.org/results?q=shoes' }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start()
      await lab.go('/second')
      await lab.tick(6_000)
      const views = (): Json[] => lab.sent().filter((event) => event.type === 'page_view')
      expect(views().map((event) => (event.page as Json).referrer)).toEqual([
        'https://search.example.org/results',
        'https://shop.example.com/products/shoes',
      ])
      lab.ayumi('optOut')
      lab.ayumi('optIn')
      await lab.tick(6_000)
      expect(views()).toHaveLength(3)
      expect(views()[2]?.page).toEqual({
        url: 'https://shop.example.com/second',
        referrer: 'https://search.example.org/results',
      })
    })
  })

  it('accepts optOut before init without a document referrer to read', async () => {
    await withLab({ build, referrer: 'https://search.example.org/results' }, async (lab) => {
      lab.answer = () => [200, result()]
      lab.load()
      lab.ayumi('optOut')
      expect(lab.storage.keys()).toEqual(['ayumi.c'])
      lab.ayumi('init', { endpoint: ENDPOINT, clientKey: CLIENT_KEY })
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(0)
      lab.ayumi('optIn')
      await lab.tick(6_000)
      const view = lab.sent().find((event) => event.type === 'page_view')
      expect((view?.page as Json).referrer).toBe('https://search.example.org/results')
    })
  })
})

describe.each(builds)('boundaries (%s build)', (build) => {
  it('stores a queue of exactly 524,288 code units and evicts for one unit more', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start({ autoPageView: false })
      lab.ayumi('record', 'warm_up')
      await lab.tick(6_000)
      expect(lab.queue()).toEqual([])

      const fill = (length: number): void => {
        lab.storage.removeItem('ayumi.q')
        lab.ayumi('record', 'small')
        lab.ayumi('record', 'big', { text: 'x'.repeat(length) })
      }
      fill(1)
      const base = (lab.storage.getItem('ayumi.q') ?? '').length - 1
      fill(524_288 - base)
      expect((lab.storage.getItem('ayumi.q') ?? '').length).toBe(524_288)
      expect(names(lab.events())).toEqual(['small', 'big'])
      fill(524_289 - base)
      expect(names(lab.events())).toEqual(['big'])
    })
  })

  it('stores a single event that fills the queue exactly and drops one that is a unit longer', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start({ autoPageView: false })
      lab.ayumi('record', 'warm_up')
      await lab.tick(6_000)
      expect(lab.queue()).toEqual([])

      const fill = (length: number): void => {
        lab.storage.removeItem('ayumi.q')
        lab.ayumi('record', 'big', { text: 'x'.repeat(length) })
      }
      fill(1)
      const base = (lab.storage.getItem('ayumi.q') ?? '').length - 1
      fill(524_288 - base)
      expect((lab.storage.getItem('ayumi.q') ?? '').length).toBe(524_288)
      fill(524_289 - base)
      expect(lab.storage.getItem('ayumi.q')).toBeNull()
    })
  })

  it('rejects property and profile keys that name prototype members', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start({ autoPageView: false })
      for (const key of ['__proto__', 'prototype', 'constructor']) {
        const hostile = JSON.parse(`{"${key}":"x","plain":1}`) as Json
        lab.ayumi('record', `with_${key}`, hostile)
        lab.ayumi('record', { name: `object_${key}`, properties: hostile })
        lab.ayumi('setProfile', hostile)
        lab.ayumi('setUser', 'user-1', undefined, hostile)
      }
      lab.ayumi('record', 'plain', { plain: 1 })
      await lab.tick(6_000)
      expect(lab.sent().map((event) => event.type)).toEqual(['session_start', 'custom'])
      expect(names(lab.sent())).toEqual(['plain'])
      expect(lab.run('({}).x')).toBeUndefined()
    })
  })

  it('runs only its own commands, whatever name is passed', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start()
      lab.run(
        `window.reached = 0;` +
          `ayumi('__defineGetter__', 'extra', function () { return function () { window.reached += 1 } });` +
          `ayumi('extra');` +
          `for (const name of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', '__lookupGetter__', 'unknown', '', null, undefined, 7, {}, ['init']]) ayumi(name, 'init');`,
      )
      expect(lab.run('window.reached')).toBe(0)
      lab.ayumi('record', 'still_working')
      await lab.tick(6_000)
      expect(names(lab.sent())).toEqual(['still_working'])
    })
  })
})

describe.each(builds)('loading (%s build)', (build) => {
  const options = { endpoint: ENDPOINT, clientKey: CLIENT_KEY }

  it('keeps the first client when the file is loaded a second time', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start()
      const first = (lab.window as unknown as { ayumi: unknown }).ayumi
      lab.load()
      expect((lab.window as unknown as { ayumi: unknown }).ayumi).toBe(first)
      lab.ayumi('init', options)
      lab.ayumi('record', 'after_second_load')
      await lab.go('/next')
      await lab.tick(6_000)
      const sent = lab.sent()
      expect(names(sent)).toEqual(['after_second_load'])
      expect(sent.filter((event) => event.type === 'page_view')).toHaveLength(2)
      expect(sent.filter((event) => event.type === 'session_start')).toHaveLength(1)
    })
  })

  it('takes over from a stub that has queued nothing', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      lab.stub()
      lab.load()
      lab.ayumi('init', options)
      await lab.tick(6_000)
      expect(lab.sent().map((event) => event.type)).toEqual(['session_start', 'page_view'])
    })
  })

  it('runs without a stub', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      lab.load()
      lab.ayumi('init', options)
      await lab.tick(6_000)
      expect(lab.sent().map((event) => event.type)).toEqual(['session_start', 'page_view'])
    })
  })

  it('skips queued calls that are not argument lists and runs the others in order', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      lab.stub()
      const stub = (lab.window as unknown as { ayumi: { q?: unknown[] } }).ayumi
      stub.q = [
        null,
        7,
        { length: 1 },
        [],
        [{ name: 'init' }],
        ['constructor'],
        ['__proto__'],
        ['toString'],
        ['init', options],
        ['record', 'first'],
        undefined,
        ['record', 'second'],
      ]
      expect(() => {
        lab.load()
      }).not.toThrow()
      await lab.tick(6_000)
      expect(names(lab.sent())).toEqual(['first', 'second'])
    })
  })

  it('ignores a queue that is not an array', async () => {
    await withLab({ build }, async (lab) => {
      lab.stub()
      const stub = (lab.window as unknown as { ayumi: { q?: unknown } }).ayumi
      stub.q = { 0: ['init', options], length: 1 }
      expect(() => {
        lab.load()
      }).not.toThrow()
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(0)
      expect(lab.storage.keys()).toEqual([])
    })
  })
})

describe('diagnostics of the debug build', () => {
  it('reports events, requests, responses and decisions without identifiers, tokens or proofs', async () => {
    await withLab({ build: 'debug', url: 'https://shop.example.com/cart#ayumi_preview' }, async (lab) => {
      await lab.start({}, [
        ['setUser', 'user-4711', 'proof-of-user-4711', { plan: 'pro' }],
        ['record', 'cart_opened', { items: 2 }],
      ])
      const decide = await lab.decision()
      const body = decide.body
      await decide.respond(200, result([message({ campaignId: 'cmp_a', token: 'token-of-cmp_a' })]))
      await lab.click(lab.frame('cmp_a').getElementById('ayumi-close'))
      lab.answer = () => [200, result()]
      await lab.tick(6_000)

      const visitorId = lab.storage.getItem('ayumi.v') ?? ''
      const session = JSON.parse(lab.storage.getItem('ayumi.s') ?? '{}') as { id?: string }
      const previewCode = lab.session.getItem('ayumi.p') ?? ''
      expect(body.visitorId).toBe(visitorId)
      expect(body.previewCode).toBe(previewCode)
      expect(lab.sent().some((event) => event.token === 'token-of-cmp_a')).toBe(true)
      expect(lab.sent().some((event) => event.proof === 'proof-of-user-4711')).toBe(true)

      const text = JSON.stringify(lab.logs)
      for (const hidden of [
        visitorId,
        session.id ?? '',
        previewCode,
        CLIENT_KEY,
        'user-4711',
        'proof-of-user-4711',
        'token-of-cmp_a',
      ]) {
        expect(hidden).not.toBe('')
        expect(text).not.toContain(hidden)
      }
      const labels = new Set(lab.logs.map((entry) => entry[1]))
      for (const label of ['event', 'request', 'response', 'decision']) expect(labels.has(label)).toBe(true)
      for (const shown of ['cart_opened', '"items":2', '"plan":"pro"', 'campaign_impression', '/v1/decide']) {
        expect(text).toContain(shown)
      }
    })
  })
})
