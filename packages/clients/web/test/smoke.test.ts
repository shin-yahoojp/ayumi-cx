import { describe, expect, it } from 'vitest'
import { builds, CLIENT_KEY, ENDPOINT, message, result, withLab } from './harness.ts'

describe.each(builds)('first contact (%s build)', (build) => {
  it('sends the commands queued before the script loaded with the first decision and renders the answer', async () => {
    await withLab(
      { build, referrer: 'https://search.example.org/results?q=shoes', title: 'Shoes' },
      async (lab) => {
        await lab.start({}, [['record', 'opened', { plan: 'pro' }]])
        expect(lab.requests).toHaveLength(1)
        const request = lab.last
        expect(request.url).toBe(`${ENDPOINT}/v1/decide`)
        expect(request.body.clientKey).toBe(CLIENT_KEY)
        expect(request.body.platform).toBe('web')
        expect(request.body.clientVersion).toBe('1.0.0')
        expect(request.body.events.map((event: { type: string }) => event.type)).toEqual([
          'session_start',
          'custom',
          'page_view',
        ])
        expect(request.body.location).toEqual({
          kind: 'page',
          page: {
            url: 'https://shop.example.com/products/shoes?utm_source=news',
            title: 'Shoes',
            referrer: 'https://search.example.org/results',
          },
        })
        await request.respond(200, result([message({ html: '<p id="greeting">Hello</p>' })]))
        expect(lab.queue().map((entry) => entry[1].type)).toEqual(['campaign_impression'])
        expect(lab.content('cmp_a').getElementById('greeting')?.textContent).toBe('Hello')
      },
    )
  })
})
