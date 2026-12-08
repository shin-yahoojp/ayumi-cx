import { MAX_SEGMENTS, hashedValue } from '@ayumi-cx/core'
import type { EventName, Page, Segment, SegmentUsage } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createId } from '../../src/kernel/ports/random.js'
import { addOperator, readJson, segmentInput, segmentRule } from '../support/campaigns.js'
import type { TestApplication } from '../support/index.js'
import { actOk, auditActions, createDraft, createSegment, expectError, setup } from './helpers.js'

let test: TestApplication

afterEach(async () => {
  await test.close()
})

function targetingWith(include: string[], exclude: string[] = []) {
  return {
    platforms: ['web' as const],
    audience: 'all' as const,
    segments: { include, includeMode: 'any' as const, exclude },
    pages: { include: [], exclude: [] },
    screens: { include: [], exclude: [] },
  }
}

describe('segments', () => {
  it('filters the list by name, ignoring ASCII case, before paging', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const viewer = await addOperator(test, 'viewer')
    await createSegment(editor, segmentInput('Zebra fans'))
    await createSegment(editor, segmentInput('apple lovers'))
    await createSegment(editor, segmentInput('Big Apple buyers'))
    const first = await readJson<Page<Segment>>(
      await viewer.http.get('/v1/admin/segments', { query: { q: 'APPLE', limit: '1' } }),
    )
    expect(first.items.map((item) => item.name)).toEqual(['apple lovers'])
    const second = await readJson<Page<Segment>>(
      await viewer.http.get('/v1/admin/segments', {
        query: { q: 'APPLE', limit: '1', cursor: first.nextCursor ?? '' },
      }),
    )
    expect(second.items.map((item) => item.name)).toEqual(['Big Apple buyers'])
    expect(second.nextCursor).toBeNull()
    const none = await readJson<Page<Segment>>(
      await viewer.http.get('/v1/admin/segments', { query: { q: 'nobody' } }),
    )
    expect(none).toEqual({ items: [], nextCursor: null })
    await expectError(
      await viewer.http.get('/v1/admin/segments', { query: { q: 'x'.repeat(121) } }),
      400,
      'validation_failed',
    )
  })

  it('creates, reads, renames and lists segments ordered by name', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const viewer = await addOperator(test, 'viewer')
    const zebra = await createSegment(editor, segmentInput('Zebra fans'))
    await createSegment(editor, segmentInput('apple lovers'))
    const page = await readJson<Page<Segment>>(
      await viewer.http.get('/v1/admin/segments', { query: { limit: '1' } }),
    )
    expect(page.items.map((item) => item.name)).toEqual(['apple lovers'])
    expect(page.nextCursor).not.toBeNull()
    const next = await readJson<Page<Segment>>(
      await viewer.http.get('/v1/admin/segments', { query: { limit: '1', cursor: page.nextCursor ?? '' } }),
    )
    expect(next.items.map((item) => item.name)).toEqual(['Zebra fans'])
    expect(next.nextCursor).toBeNull()
    await expectError(
      await viewer.http.get('/v1/admin/segments', { query: { cursor: 'bogus' } }),
      400,
      'validation_failed',
    )

    const renamed = await editor.http.put(`/v1/admin/segments/${zebra.id}`, {
      name: 'Striped fans',
      rule: zebra.rule,
      version: zebra.version,
    })
    expect(renamed.status).toBe(200)
    const body = await readJson<{ segment: Segment }>(renamed)
    expect(body.segment.name).toBe('Striped fans')
    expect(body.segment.version).toBe(2)
    await expectError(
      await editor.http.put(`/v1/admin/segments/${zebra.id}`, { name: 'x', rule: zebra.rule, version: 1 }),
      409,
      'version_conflict',
    )
    expect(await auditActions(test)).toEqual([
      'segment.create:success',
      'segment.create:success',
      'segment.update:success',
    ])
  })

  it('keeps names unique after trimming and lower-casing', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const first = await createSegment(editor, segmentInput('Loyal Buyers'))
    const duplicate = await editor.http.post('/v1/admin/segments', segmentInput('  loyal buyers '))
    const body = await expectError(duplicate, 409, 'already_exists')
    expect(body.error.details?.[0]?.message).toBe(first.id)
  })

  it('refuses invalid input, missing authentication and missing permission', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const analyst = await addOperator(test, 'analyst')
    await expectError(
      await editor.http.post('/v1/admin/segments', { ...segmentInput(), extra: 1 }),
      400,
      'validation_failed',
    )
    await expectError(
      await editor.http.post('/v1/admin/segments', { name: '', rule: segmentRule() }),
      400,
      'validation_failed',
    )
    await expectError(await analyst.http.post('/v1/admin/segments', segmentInput()), 403, 'forbidden')
    await expectError(
      await test.anonymous().post('/v1/admin/segments', segmentInput()),
      401,
      'unauthenticated',
    )
    await expectError(await test.anonymous().get('/v1/admin/segments'), 401, 'unauthenticated')
    await expectError(
      await editor.http.get(`/v1/admin/segments/${createId('seg', test.clock, test.random)}`),
      404,
      'not_found',
    )
  })

  it('pseudonymizes operands of personal keys and never stores or returns the plain value', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const rule = segmentRule([
      { kind: 'profile', key: 'email', operator: 'eq', value: 'pat@example.com' },
      { kind: 'profile', key: 'phone', operator: 'in', value: ['0123', '4567'] },
      { kind: 'profile', key: 'plan', operator: 'eq', value: 'gold' },
    ])
    const segment = await createSegment(editor, { name: 'Known people', rule })
    const expected = await hashedValue(test.secrets.keys, 'email', 'pat@example.com')
    const [email, phone, plan] = segment.rule.children
    expect(email).toMatchObject({ value: expected })
    expect(phone).toMatchObject({
      value: [
        await hashedValue(test.secrets.keys, 'phone', '0123'),
        await hashedValue(test.secrets.keys, 'phone', '4567'),
      ],
    })
    expect(plan).toMatchObject({ value: 'gold' })
    const read = await editor.http.get(`/v1/admin/segments/${segment.id}`)
    const text = await read.text()
    expect(text).not.toContain('pat@example.com')
    expect(text).not.toContain('0123')
    const stored = JSON.stringify(await test.store.get('SEGMENT', segment.id))
    expect(stored).not.toContain('pat@example.com')
    const resaved = await editor.http.put(`/v1/admin/segments/${segment.id}`, {
      name: segment.name,
      rule: segment.rule,
      version: segment.version,
    })
    expect((await readJson<{ segment: Segment }>(resaved)).segment.rule).toEqual(segment.rule)

    const campaign = await createDraft(editor, {
      targeting: {
        ...targetingWith([]),
        rule: segmentRule([
          { kind: 'profile', key: 'Email_Address', operator: 'neq', value: 'pat@example.com' },
        ]),
      },
    })
    expect(JSON.stringify(campaign)).not.toContain('pat@example.com')
    expect(campaign.definition.targeting.rule?.children[0]).toMatchObject({
      value: await hashedValue(test.secrets.keys, 'Email_Address', 'pat@example.com'),
    })
  })

  it('answers segment_in_use while a working copy references the segment, and deletes it afterwards', async () => {
    test = await setup('off')
    const publisher = await addOperator(test, 'publisher')
    const segment = await createSegment(publisher)
    const campaign = await createDraft(publisher, { targeting: targetingWith([], [segment.id]) })
    const refused = await publisher.http.delete(`/v1/admin/segments/${segment.id}`, {
      query: { version: String(segment.version) },
    })
    const body = await expectError(refused, 409, 'segment_in_use')
    expect(body.error.details).toEqual([{ path: 'campaigns', message: campaign.id }])
    await actOk(publisher, campaign, 'archive')
    await expectError(
      await publisher.http.delete(`/v1/admin/segments/${segment.id}`, { query: { version: '7' } }),
      409,
      'version_conflict',
    )
    const deleted = await publisher.http.delete(`/v1/admin/segments/${segment.id}`, {
      query: { version: String(segment.version) },
    })
    expect(deleted.status).toBe(204)
    expect(await test.deps.repositories.segments.get(segment.id)).toBeNull()
    expect((await auditActions(test)).at(-1)).toBe('segment.delete:success')
  })

  it('lists where a segment is used, including live campaigns that still run an earlier rule', async () => {
    test = await setup('off')
    const publisher = await addOperator(test, 'publisher')
    const segment = await createSegment(publisher)
    const live = await createDraft(publisher, { targeting: targetingWith([segment.id]) }, 'Live one')
    const published = await actOk(publisher, live, 'publish')
    const paused = await actOk(publisher, published, 'pause')
    const detached = await publisher.http.put(`/v1/admin/campaigns/${live.id}`, {
      name: paused.name,
      definition: { ...paused.definition, targeting: targetingWith([]) },
      version: paused.version,
    })
    expect(detached.status).toBe(200)
    const working = await createDraft(publisher, { targeting: targetingWith([segment.id]) }, 'Working one')
    await publisher.http.put(`/v1/admin/segments/${segment.id}`, {
      name: segment.name,
      rule: segmentRule([{ kind: 'session_count', operator: 'gte', value: 3 }]),
      version: segment.version,
    })
    const detail = await readJson<{ usedBy: SegmentUsage[] }>(
      await publisher.http.get(`/v1/admin/segments/${segment.id}`),
    )
    const byId = new Map(detail.usedBy.map((usage) => [usage.campaignId, usage]))
    expect(byId.get(live.id)).toMatchObject({
      working: false,
      live: true,
      liveRuleDiffers: true,
      status: 'paused',
    })
    expect(byId.get(working.id)).toMatchObject({ working: true, live: false, liveRuleDiffers: false })
  })

  it('enforces the limit of 200 segments', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const now = new Date(test.clock.now()).toISOString()
    for (let index = 0; index < MAX_SEGMENTS; index += 1) {
      await test.deps.repositories.segments.create({
        id: createId('seg', test.clock, test.random),
        name: `Segment ${String(index)}`,
        rule: segmentRule(),
        createdAt: now,
        updatedAt: now,
        createdBy: editor.id,
        updatedBy: editor.id,
        version: 1,
      })
    }
    await expectError(
      await editor.http.post('/v1/admin/segments', segmentInput('One too many')),
      409,
      'limit_exceeded',
    )
    expect((await auditActions(test)).at(-1)).toBe('segment.create:failure')
  })
})

describe('event names', () => {
  it('registers referenced names on save and refuses to remove them while referenced', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const viewer = await addOperator(test, 'viewer')
    const segment = await createSegment(editor, {
      name: 'Bought something',
      rule: segmentRule([
        { kind: 'event_count', event: { type: 'custom', name: 'purchase' }, operator: 'gte', value: 1 },
      ]),
    })
    await createDraft(editor, { trigger: { type: 'event', name: 'cart_opened' } })
    await test.deps.repositories.eventNames.register(['noise'], 'observed')
    const listed = await readJson<{ items: EventName[] }>(await viewer.http.get('/v1/admin/event-names'))
    expect(listed.items.map((item) => [item.name, item.source])).toEqual([
      ['cart_opened', 'referenced'],
      ['noise', 'observed'],
      ['purchase', 'referenced'],
    ])
    await expectError(await editor.http.delete('/v1/admin/event-names/purchase'), 409, 'segment_in_use')
    await expectError(await editor.http.delete('/v1/admin/event-names/cart_opened'), 409, 'segment_in_use')
    await expectError(await viewer.http.delete('/v1/admin/event-names/noise'), 403, 'forbidden')
    await expectError(await editor.http.delete('/v1/admin/event-names/unknown_name'), 404, 'not_found')
    expect((await editor.http.delete('/v1/admin/event-names/noise')).status).toBe(204)
    expect((await auditActions(test)).at(-1)).toBe('event_name.delete:success')
    await editor.http.delete(`/v1/admin/segments/${segment.id}`, { query: { version: '1' } })
    expect((await editor.http.delete('/v1/admin/event-names/purchase')).status).toBe(204)
  })

  it('promotes an observed name to referenced when a segment references it', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    await test.deps.repositories.eventNames.register(['signup'], 'observed')
    await createSegment(editor, {
      name: 'Signed up',
      rule: segmentRule([
        { kind: 'last_event', event: { type: 'custom', name: 'signup' }, operator: 'within_days', value: 7 },
      ]),
    })
    const names = await test.deps.repositories.eventNames.list()
    expect(names.find((name) => name.name === 'signup')?.source).toBe('referenced')
  })
})
