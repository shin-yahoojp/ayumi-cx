import { describe, expect, it } from 'vitest'
import { builds, type Json, type Lab, type QueueEntry, withLab } from './harness.ts'

const VISITOR = '3b0c8f6e-1d2a-4c5b-9e7f-0a1b2c3d4e5f'

function seed(lab: Lab, types: string[], extra: Json = {}, ageMs = 1000): QueueEntry[] {
  const entries = types.map((type, index): QueueEntry => [
    VISITOR,
    {
      id: `seed-${String(index).padStart(4, '0')}`,
      timestamp: new Date(lab.clock.now - ageMs).toISOString(),
      sessionId: 'session-000000000001',
      type,
      ...extra,
    },
  ])
  lab.storage.setItem('ayumi.v', VISITOR)
  lab.storage.setItem('ayumi.q', JSON.stringify(entries))
  return entries
}

const ids = (lab: Lab): string[] => lab.events().map((event) => event.id as string)

describe.each(builds)('persistent queue (%s build)', (build) => {
  it('never holds more than 1,000 events and drops the oldest ordinary events first', async () => {
    await withLab({ build }, async (lab) => {
      const types = ['campaign_click', 'custom', 'user_link', 'page_view', 'campaign_impression']
      seed(lab, [...types, ...Array.from({ length: 995 }, () => 'custom')])
      await lab.start({ autoPageView: false })
      lab.ayumi('setProfile', { plan: 'pro' })
      const after = ids(lab)
      expect(after).toHaveLength(1000)
      expect(after.slice(0, 4)).toEqual(['seed-0000', 'seed-0002', 'seed-0004', 'seed-0005'])
      expect(lab.types().slice(-2)).toEqual(['session_start', 'profile_set'])
    })
  })

  it('drops the oldest event when every queued event is protected', async () => {
    await withLab({ build }, async (lab) => {
      seed(
        lab,
        Array.from({ length: 1000 }, (_, index) => (index % 2 ? 'user_link' : 'campaign_dismiss')),
      )
      await lab.start({ autoPageView: false })
      lab.storage.setItem('ayumi.s', JSON.stringify({ id: 'session-000000000001', last: lab.clock.now }))
      lab.ayumi('record', 'kept')
      const after = lab.events()
      expect(after).toHaveLength(1000)
      expect(after[0]?.id).toBe('seed-0001')
      expect(after.at(-1)?.name).toBe('kept')
    })
  })

  it('keeps the serialized queue within 524,288 code units', async () => {
    await withLab({ build }, async (lab) => {
      seed(lab, ['custom', 'campaign_click', 'custom', 'custom', 'custom'], { pad: 'x'.repeat(100_000) })
      await lab.start({ autoPageView: false })
      lab.storage.setItem('ayumi.s', JSON.stringify({ id: 'session-000000000001', last: lab.clock.now }))
      lab.ayumi('record', 'large', { note: 'y'.repeat(60_000) })
      const text = lab.storage.getItem('ayumi.q') ?? ''
      expect(text.length).toBeLessThanOrEqual(524_288)
      expect(ids(lab).slice(0, 4)).toEqual(['seed-0001', 'seed-0002', 'seed-0003', 'seed-0004'])
      expect(lab.events().at(-1)?.name).toBe('large')
    })
  })

  it('drops an event that can never fit and leaves the queue as it was', async () => {
    await withLab({ build }, async (lab) => {
      seed(lab, ['custom', 'custom'])
      await lab.start({ autoPageView: false })
      lab.storage.setItem('ayumi.s', JSON.stringify({ id: 'session-000000000001', last: lab.clock.now }))
      const before = lab.storage.getItem('ayumi.q')
      lab.ayumi('record', 'huge', { note: 'z'.repeat(600_000) })
      expect(lab.storage.getItem('ayumi.q')).toBe(before)
    })
  })

  it('evicts once and writes once more when a storage write fails', async () => {
    await withLab({ build }, async (lab) => {
      seed(lab, ['campaign_click', 'custom', 'custom'])
      await lab.start({ autoPageView: false })
      lab.storage.setItem('ayumi.s', JSON.stringify({ id: 'session-000000000001', last: lab.clock.now }))
      lab.storage.failOn = (key) => key === 'ayumi.q'
      lab.storage.failWrites = 1
      lab.ayumi('record', 'after_failure')
      expect(ids(lab).slice(0, 2)).toEqual(['seed-0000', 'seed-0002'])
      expect(lab.events().at(-1)?.name).toBe('after_failure')
      expect(lab.storage.failWrites).toBe(0)
    })
  })

  it('drops the new event when the second write fails too, without throwing', async () => {
    await withLab({ build }, async (lab) => {
      seed(lab, ['campaign_click', 'custom', 'custom'])
      await lab.start({ autoPageView: false })
      lab.storage.setItem('ayumi.s', JSON.stringify({ id: 'session-000000000001', last: lab.clock.now }))
      const before = lab.storage.getItem('ayumi.q')
      lab.storage.failOn = (key) => key === 'ayumi.q'
      lab.storage.failWrites = 2
      expect(() => {
        lab.ayumi('record', 'lost')
      }).not.toThrow()
      expect(lab.storage.getItem('ayumi.q')).toBe(before)
      expect(lab.storage.failWrites).toBe(0)
      lab.ayumi('record', 'next')
      expect(lab.events().at(-1)?.name).toBe('next')
    })
  })

  it('still queues the event when the session cannot be written', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start({ autoPageView: false })
      lab.storage.failOn = (key) => key === 'ayumi.s'
      lab.storage.failWrites = 1
      lab.ayumi('record', 'kept')
      expect(lab.types()).toEqual(['session_start', 'custom'])
    })
  })

  it('removes events older than seven days when a batch is built and never sends them', async () => {
    await withLab({ build }, async (lab) => {
      const week = 7 * 24 * 60 * 60 * 1000
      const old = seed(lab, ['custom', 'campaign_click'], {}, week + 1)
      const fresh = seed(lab, ['custom'], {}, week)
      fresh[0]![1].id = 'fresh'
      lab.storage.setItem('ayumi.q', JSON.stringify([old[0], fresh[0], old[1]]))
      await lab.start({ autoPageView: false })
      lab.ayumi('flush')
      await lab.tick()
      expect(lab.requests).toHaveLength(1)
      expect(lab.last.body.events.map((event: Json) => event.id)).toEqual(['fresh'])
      expect(ids(lab)).toEqual(['fresh'])
    })
  })

  it('treats a corrupted queue as empty and ignores entries that are not events', async () => {
    await withLab({ build }, async (lab) => {
      lab.storage.setItem('ayumi.q', '{not json')
      await lab.start({ autoPageView: false })
      lab.ayumi('record', 'first')
      expect(lab.types()).toEqual(['session_start', 'custom'])
      lab.storage.setItem(
        'ayumi.q',
        JSON.stringify([
          null,
          7,
          'text',
          [],
          ['v'],
          ['v', null],
          [1, { id: 'a' }],
          ['v', { id: 5 }],
          ...lab.queue(),
        ]),
      )
      lab.ayumi('record', 'second')
      expect(lab.types()).toEqual(['session_start', 'custom', 'custom'])
    })
  })

  it('removes the queue key instead of storing an empty queue', async () => {
    await withLab({ build }, async (lab) => {
      await lab.start()
      await lab.last.respond(200, { accepted: 2, rejected: [], warnings: [], messages: [] })
      expect(lab.storage.getItem('ayumi.q')).toBeNull()
    })
  })
})
