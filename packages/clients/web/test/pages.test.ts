import { describe, expect, it } from 'vitest'
import { builds, ENDPOINT, type Json, type Lab, message, result, withLab } from './harness.ts'

const MINUTE = 60_000

const types = (request: { body: Json }): string[] =>
  (request.body.events as Json[]).map((event) => event.type as string)

async function settleAll(lab: Lab): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await lab.tick()
    const open = lab.open()
    if (open.length === 0) return
    for (const request of open) await request.respond(200, result())
  }
}

const find = (lab: Lab, type: string): Json[] => lab.sent().filter((event) => event.type === type)

describe.each(builds)('pages, dwell, scroll and sessions (%s build)', (build) => {
  it('records the first page with hygiene applied, a truncated title and the reduced referrer', async () => {
    await withLab(
      {
        build,
        url: 'https://alice:secret@shop.example.com/orders/0123456789abcdef0123456789abcdef/view?token=abc&utm_campaign=spring&utm_source=a%20b#pay',
        referrer: 'https://search.example.org/r/550e8400-e29b-41d4-a716-446655440000?q=secret#x',
        title: `${'t'.repeat(255)}\u{1F600}tail`,
      },
      async (lab) => {
        await lab.start()
        const view = (lab.last.body.events as Json[]).find((event) => event.type === 'page_view')
        expect(view?.page).toEqual({
          url: 'https://shop.example.com/orders/~/view?utm_campaign=spring&utm_source=a%20b',
          title: 't'.repeat(255),
          referrer: 'https://search.example.org/r/~',
        })
        expect(lab.last.body.location.page).toEqual(view?.page)
      },
    )
  })

  it('uses the query allow-list of the configuration', async () => {
    await withLab(
      { build, url: 'https://shop.example.com/list?page=2&utm_source=news&sort=asc' },
      async (lab) => {
        await lab.start({ queryAllowlist: ['page', 'sort'] })
        expect(lab.last.body.location.page.url).toBe('https://shop.example.com/list?page=2&sort=asc')
      },
    )
  })

  it('omits a title and a referrer that are not usable', async () => {
    await withLab({ build, referrer: 'android-app://com.example.app/', title: '' }, async (lab) => {
      await lab.start()
      expect(lab.last.body.location.page).toEqual({
        url: 'https://shop.example.com/products/shoes?utm_source=news',
      })
    })
  })

  it('does not measure a page whose scheme is not http or https', async () => {
    await withLab({ build, url: 'about:blank' }, async (lab) => {
      await lab.start()
      lab.ayumi('record', 'still_recorded')
      await lab.tick(5_000)
      expect(lab.requests).toHaveLength(1)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(types(lab.last)).toEqual(['session_start', 'custom'])
    })
  })

  it('creates the page view in a later task so that a router can set the title first', async () => {
    await withLab({ build, title: 'Home' }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      lab.window.history.pushState({}, '', '/pricing?utm_medium=mail&x=1')
      expect(lab.types()).toEqual(['page_leave'])
      lab.document.title = 'Plans'
      await lab.tick()
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(types(lab.last)).toEqual(['page_leave', 'page_view'])
      const [leave, view] = lab.last.body.events as Json[]
      expect(leave?.page).toEqual({
        url: 'https://shop.example.com/products/shoes?utm_source=news',
        title: 'Home',
      })
      expect(view?.page).toEqual({
        url: 'https://shop.example.com/pricing?utm_medium=mail',
        title: 'Plans',
        referrer: 'https://shop.example.com/products/shoes',
      })
      expect(lab.last.body.location.page).toEqual(view?.page)
    })
  })

  it('starts a new page on replaceState and popstate, only when path or query changed', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      const sentBefore = lab.requests.length
      await lab.go('/products/shoes?utm_source=news&id=7', 'replaceState')
      await lab.go('/products/shoes?utm_source=news&id=7#details')
      lab.window.location.hash = '#reviews'
      await lab.dispatch('hashchange')
      await lab.dispatch('popstate')
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(sentBefore)
      await lab.go('/products/boots', 'replaceState')
      expect(types(lab.last)).toEqual(['page_leave', 'page_view'])
      await settleAll(lab)
      lab.window.happyDOM.setURL('https://shop.example.com/products/sandals')
      await lab.dispatch('popstate')
      await lab.tick()
      expect(types(lab.last)).toEqual(['page_leave', 'page_view'])
      expect(lab.last.body.location.page).toEqual({
        url: 'https://shop.example.com/products/sandals',
        referrer: 'https://shop.example.com/products/boots',
      })
    })
  })

  it('follows the fragment only with hashRouting', async () => {
    await withLab({ build, url: 'https://shop.example.com/app#/home' }, async (lab) => {
      await lab.start({ hashRouting: true })
      await settleAll(lab)
      lab.window.location.hash = '#/settings'
      await lab.dispatch('hashchange')
      await lab.tick()
      expect(types(lab.last)).toEqual(['page_leave', 'page_view'])
      expect(lab.last.body.location.page.url).toBe('https://shop.example.com/app')
    })
  })

  it('views only the last location when a router navigates twice in one task', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      lab.window.history.pushState({}, '', '/login')
      lab.window.history.replaceState({}, '', '/account')
      await lab.tick()
      const sent = lab.last.body.events as Json[]
      expect(sent.map((event) => event.type)).toEqual(['page_leave', 'page_view'])
      expect(sent[1]?.page.url).toBe('https://shop.example.com/account')
    })
  })

  it('keeps the application working: the patched history methods pass arguments through', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      lab.window.history.pushState({ step: 2 }, '', '/checkout?step=2')
      expect(lab.window.location.href).toBe('https://shop.example.com/checkout?step=2')
      expect(lab.window.history.state).toEqual({ step: 2 })
    })
  })

  it('records nothing automatically with autoPageView false and views pages on the page command', async () => {
    await withLab({ build, title: 'Document title' }, async (lab) => {
      await lab.start({ autoPageView: false })
      await lab.go('/ignored')
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(0)
      expect(lab.queue()).toEqual([])
      expect(lab.storage.getItem('ayumi.s')).toBeNull()
      lab.ayumi('page')
      await lab.tick()
      expect(types(lab.last)).toEqual(['session_start', 'page_view'])
      expect(lab.last.body.location.page).toEqual({
        url: 'https://shop.example.com/ignored',
        title: 'Document title',
      })
      await settleAll(lab)
      lab.ayumi('page', { url: '/virtual/step-2?utm_term=x&secret=1#frag', title: 'Step 2' })
      await lab.tick()
      expect(types(lab.last)).toEqual(['page_leave', 'page_view'])
      expect(lab.last.body.location.page).toEqual({
        url: 'https://shop.example.com/virtual/step-2?utm_term=x',
        title: 'Step 2',
        referrer: 'https://shop.example.com/ignored',
      })
      await settleAll(lab)
      lab.ayumi('page', { url: ['java', 'script:alert(1)'].join('') })
      await lab.tick(6_000)
      expect(find(lab, 'page_view')).toHaveLength(2)
    })
  })

  it('counts only visible time as dwell and reports it on pagehide', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      await lab.tick(3_000)
      await lab.setHidden(true)
      await lab.tick(10_000)
      await lab.setHidden(false)
      await lab.tick(2_500)
      await lab.setHidden(true)
      await lab.dispatch('pagehide')
      await settleAll(lab)
      const leaves = find(lab, 'page_leave')
      expect(leaves).toHaveLength(1)
      expect(leaves[0]).toMatchObject({ dwellMs: 5_500, maxScrollPercent: 0 })
      expect(leaves[0]?.page.url).toBe('https://shop.example.com/products/shoes?utm_source=news')
      expect(lab.requests.at(-1)?.init.keepalive).toBe(true)
    })
  })

  it('caps dwell at 24 hours', async () => {
    await withLab({ build }, async (lab) => {
      lab.answer = () => [200, result()]
      await lab.start()
      for (let beat = 0; beat < 26 * 3; beat += 1) {
        await lab.tick(20 * MINUTE)
        lab.ayumi('setProfile', { beat })
      }
      await lab.dispatch('pagehide')
      await lab.tick()
      expect(find(lab, 'page_leave').at(-1)?.dwellMs).toBe(86_400_000)
      expect(find(lab, 'session_start')).toHaveLength(1)
    })
  })

  it('keeps a provisional leave in storage while hidden and removes it when visible again', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      await lab.tick(1_200)
      await lab.setHidden(true)
      const tab = lab.session.getItem('ayumi.t')
      expect(tab).toMatch(/^[0-9a-f-]{36}$/)
      const stored = JSON.parse(lab.storage.getItem(`ayumi.l.${String(tab)}`) ?? 'null') as [string, Json]
      expect(stored[0]).toBe(lab.storage.getItem('ayumi.v'))
      expect(stored[1]).toMatchObject({ type: 'page_leave', dwellMs: 1_200 })
      expect(find(lab, 'page_leave')).toEqual([])
      await lab.setHidden(false)
      expect(lab.storage.keys().filter((key) => key.startsWith('ayumi.l.'))).toEqual([])
      await lab.tick(800)
      await lab.setHidden(true)
      const again = JSON.parse(lab.storage.getItem(`ayumi.l.${String(tab)}`) ?? 'null') as [string, Json]
      expect(again[1].id).toBe(stored[1].id)
      expect(again[1].dwellMs).toBe(2_000)
      await lab.dispatch('pagehide')
      await settleAll(lab)
      expect(lab.storage.keys().filter((key) => key.startsWith('ayumi.l.'))).toEqual([])
      const leaves = find(lab, 'page_leave')
      expect(leaves).toHaveLength(1)
      expect(leaves[0]?.id).toBe(stored[1].id)
      expect(leaves[0]?.dwellMs).toBe(2_000)
    })
  })

  it('enqueues provisional leaves older than 30 minutes at start-up and leaves younger ones alone', async () => {
    await withLab({ build }, async (lab) => {
      const leave = (id: string, ageMs: number): string =>
        JSON.stringify([
          'aaaaaaaa-1111-4222-8333-444444444444',
          {
            id,
            timestamp: new Date(lab.clock.now - ageMs).toISOString(),
            sessionId: 'session-000000000001',
            type: 'page_leave',
            page: { url: 'https://shop.example.com/old' },
            dwellMs: 900,
            maxScrollPercent: 40,
          },
        ])
      lab.storage.setItem('ayumi.l.tab-old', leave('leave-old', 30 * MINUTE))
      lab.storage.setItem('ayumi.l.tab-young', leave('leave-young', 30 * MINUTE - 1))
      lab.storage.setItem('ayumi.l.tab-broken', '{broken')
      lab.storage.setItem('ayumi.other', 'untouched')
      await lab.start()
      expect(lab.storage.keys().filter((key) => key.startsWith('ayumi.l.'))).toEqual(['ayumi.l.tab-young'])
      expect(lab.storage.getItem('ayumi.other')).toBe('untouched')
      expect(lab.requests).toHaveLength(1)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      expect(lab.last.body.visitorId).toBe('aaaaaaaa-1111-4222-8333-444444444444')
      expect((lab.last.body.events as Json[]).map((event) => event.id)).toEqual(['leave-old'])
    })
  })

  it('gives every page load its own tab id so that it never replaces the leave of an earlier page in the tab', async () => {
    await withLab({ build }, async (lab) => {
      const earlier = JSON.stringify([
        'aaaaaaaa-1111-4222-8333-444444444444',
        {
          id: 'leave-earlier',
          timestamp: new Date(lab.clock.now - 10 * MINUTE).toISOString(),
          sessionId: 'session-000000000001',
          type: 'page_leave',
          page: { url: 'https://shop.example.com/old' },
          dwellMs: 900,
          maxScrollPercent: 40,
        },
      ])
      lab.session.setItem('ayumi.t', 'tab-earlier')
      lab.storage.setItem('ayumi.l.tab-earlier', earlier)
      await lab.start()
      await settleAll(lab)
      await lab.setHidden(true)
      const tab = lab.session.getItem('ayumi.t')
      expect(tab).toMatch(/^[0-9a-f-]{36}$/)
      expect(lab.storage.getItem('ayumi.l.tab-earlier')).toBe(earlier)
      expect(lab.storage.getItem(`ayumi.l.${String(tab)}`)).not.toBeNull()
      await lab.setHidden(false)
      expect(lab.storage.keys().filter((key) => key.startsWith('ayumi.l.'))).toEqual(['ayumi.l.tab-earlier'])
      expect(lab.storage.getItem('ayumi.l.tab-earlier')).toBe(earlier)
    })
  })

  it('deletes provisional leaves without sending them while consent is missing', async () => {
    await withLab({ build }, async (lab) => {
      lab.storage.setItem(
        'ayumi.l.tab-old',
        JSON.stringify(['v', { id: 'x', timestamp: '2026-01-01T00:00:00.000Z' }]),
      )
      await lab.start({ requireConsent: true })
      await lab.tick(6_000)
      expect(lab.storage.keys()).toEqual([])
      expect(lab.requests).toHaveLength(0)
    })
  })

  it('measures scroll depth as the largest observed percentage, clamped to 0-100', async () => {
    await withLab({ build }, async (lab) => {
      await lab.scrollTo(0, 500, 2000, false)
      await lab.start()
      await settleAll(lab)
      await lab.scrollTo(700, 500, 2000)
      await lab.scrollTo(100, 500, 2000)
      await lab.go('/second')
      await settleAll(lab)
      expect(find(lab, 'page_leave').at(-1)?.maxScrollPercent).toBe(60)
      await lab.scrollTo(1700, 500, 2000)
      await lab.scrollTo(0, 500, 0)
      await lab.go('/third')
      await settleAll(lab)
      expect(find(lab, 'page_leave').at(-1)?.maxScrollPercent).toBe(100)
      await lab.scrollTo(0, 500, 2000, false)
      await lab.go('/fourth')
      await settleAll(lab)
      expect(find(lab, 'page_leave').at(-1)?.maxScrollPercent).toBe(0)
      await lab.go('/fifth')
      await settleAll(lab)
      expect(find(lab, 'page_leave').at(-1)?.maxScrollPercent).toBe(25)
    })
  })

  it('starts a new page when the document is restored from the back-forward cache', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result([message()]))
      await settleAll(lab)
      await lab.setHidden(true)
      await lab.dispatch('pagehide', { persisted: true })
      await settleAll(lab)
      expect(lab.hosts()).toHaveLength(0)
      expect(find(lab, 'campaign_dismiss').map((event) => event.reason)).toEqual(['navigation'])
      await lab.setHidden(false)
      await lab.dispatch('pageshow', { persisted: false })
      await lab.tick(6_000)
      expect(find(lab, 'page_view')).toHaveLength(1)
      await lab.dispatch('pageshow', { persisted: true })
      await lab.tick()
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(types(lab.last)).toEqual(['page_view'])
      await settleAll(lab)
      expect(find(lab, 'page_leave')).toHaveLength(1)
    })
  })

  it('makes the decision pending only when a page that started hidden becomes visible', async () => {
    await withLab({ build, hidden: true }, async (lab) => {
      await lab.start()
      await lab.tick(6_000)
      expect(lab.requests).toHaveLength(1)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/events`)
      await lab.last.respond(200, { accepted: 2, rejected: [], warnings: [] })
      await lab.tick(40_000)
      await lab.setHidden(false)
      await lab.tick()
      expect(lab.requests).toHaveLength(2)
      expect(lab.last.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(lab.last.body.events).toEqual([])
      await lab.last.respond(200, result([message({ trigger: { type: 'dwell', seconds: 2 } })]))
      expect(lab.hosts()).toHaveLength(0)
      await lab.tick(2_000)
      expect(lab.hosts()).toHaveLength(1)
    })
  })

  it('starts a session on the first event and not again within 30 minutes', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      await lab.tick(30 * MINUTE - 1)
      lab.ayumi('record', 'still_here')
      await lab.tick(30 * MINUTE - 1)
      lab.ayumi('setProfile', { plan: 'pro' })
      await lab.tick(6_000)
      await settleAll(lab)
      expect(find(lab, 'session_start')).toHaveLength(1)
      expect(new Set(lab.sent().map((event) => event.sessionId)).size).toBe(1)
      expect(JSON.parse(lab.storage.getItem('ayumi.s') ?? '{}')).toEqual({
        id: lab.sent()[0]?.sessionId,
        last: lab.clock.now - 6_000,
      })
    })
  })

  it('ends the location and starts a new session when the application records an event after the timeout', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result([message()]))
      await settleAll(lab)
      const firstSession = lab.sent()[0]?.sessionId as string
      await lab.tick(30 * MINUTE)
      lab.ayumi('record', 'back_again')
      await lab.tick()
      await settleAll(lab)
      const after = lab.sent().slice(3)
      expect(after.map((event) => event.type)).toEqual([
        'campaign_dismiss',
        'page_leave',
        'session_start',
        'custom',
        'page_view',
      ])
      expect(after[0]).toMatchObject({ reason: 'navigation', sessionId: firstSession })
      expect(after[1]).toMatchObject({ sessionId: firstSession, dwellMs: 30 * MINUTE })
      const second = after[2]?.sessionId as string
      expect(second).not.toBe(firstSession)
      expect(after.slice(3).map((event) => event.sessionId)).toEqual([second, second])
      expect(lab.requests.at(-1)?.url).toBe(`${ENDPOINT}/v1/decide`)
      expect(lab.requests.at(-1)?.body.sessionId).toBe(second)
      expect(lab.hosts()).toHaveLength(0)
    })
  })

  it('does the same when the page becomes visible after the timeout', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      const firstSession = lab.sent()[0]?.sessionId as string
      await lab.tick(1_000)
      await lab.setHidden(true)
      await settleAll(lab)
      await lab.tick(31 * MINUTE)
      await lab.setHidden(false)
      await lab.tick()
      await settleAll(lab)
      const after = lab.sent().slice(2)
      expect(after.map((event) => event.type)).toEqual(['page_leave', 'session_start', 'page_view'])
      expect(after[0]).toMatchObject({ sessionId: firstSession, dwellMs: 1_000 })
      expect(after[1]?.sessionId).not.toBe(firstSession)
      expect(lab.requests.at(-1)?.url).toBe(`${ENDPOINT}/v1/decide`)
    })
  })

  it('keeps the session when the page becomes visible within the timeout', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      await lab.setHidden(true)
      await lab.tick(29 * MINUTE)
      await lab.setHidden(false)
      await lab.tick(6_000)
      await settleAll(lab)
      expect(lab.sent().map((event) => event.type)).toEqual(['session_start', 'page_view'])
    })
  })

  it('lets the leave of a hidden page refresh the session time', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      await lab.tick(20 * MINUTE)
      await lab.setHidden(true)
      await settleAll(lab)
      await lab.tick(15 * MINUTE)
      await lab.setHidden(false)
      lab.ayumi('record', 'back_again')
      await lab.tick(6_000)
      await settleAll(lab)
      expect(find(lab, 'session_start')).toHaveLength(1)
      expect(new Set(lab.sent().map((event) => event.sessionId)).size).toBe(1)
    })
  })

  it('does not let the leave of a page hidden after the timeout refresh the old session', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await settleAll(lab)
      const firstSession = lab.sent()[0]?.sessionId as string
      await lab.tick(31 * MINUTE)
      await lab.setHidden(true)
      await settleAll(lab)
      await lab.tick(MINUTE)
      await lab.setHidden(false)
      await lab.tick()
      await settleAll(lab)
      const after = lab.sent().slice(2)
      expect(after.map((event) => event.type)).toEqual(['page_leave', 'session_start', 'page_view'])
      expect(after[0]?.sessionId).toBe(firstSession)
      expect(after[1]?.sessionId).not.toBe(firstSession)
    })
  })

  it('starts a new session for a navigation after the timeout, with the leave in the old session', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, result([message()]))
      await settleAll(lab)
      const firstSession = lab.sent()[0]?.sessionId as string
      await lab.tick(45 * MINUTE)
      await lab.go('/later')
      await settleAll(lab)
      const after = lab.sent().slice(3)
      expect(after.map((event) => event.type)).toEqual([
        'campaign_dismiss',
        'page_leave',
        'session_start',
        'page_view',
      ])
      expect(after.slice(0, 2).map((event) => event.sessionId)).toEqual([firstSession, firstSession])
      expect(after[2]?.sessionId).not.toBe(firstSession)
    })
  })

  it('campaign events keep the session of their location and count as activity', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(
        200,
        result([
          message({
            trigger: { type: 'dwell', seconds: 1500 },
            html: '<button data-ayumi-action="click">Go</button>',
          }),
        ]),
      )
      await lab.tick(25 * MINUTE)
      await settleAll(lab)
      await lab.tick(10 * MINUTE)
      await lab.click(lab.content('cmp_a').querySelector('button'))
      lab.ayumi('record', 'after_click')
      await lab.tick(6_000)
      await settleAll(lab)
      expect(lab.sent().map((event) => event.type)).toEqual([
        'session_start',
        'page_view',
        'campaign_impression',
        'campaign_click',
        'custom',
      ])
      expect(new Set(lab.sent().map((event) => event.sessionId)).size).toBe(1)
      expect(lab.hosts()).toHaveLength(1)
    })
  })
})
