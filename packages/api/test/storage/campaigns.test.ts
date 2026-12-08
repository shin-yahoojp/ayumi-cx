import { canonicalJson, sha256Hex } from '@ayumi-cx/core'
import type { Campaign, RuleGroup } from '@ayumi-cx/core'
import { expect, it } from 'vitest'
import { ConditionFailedError, TransientStoreError } from '../../src/kernel/ports/document-store.js'
import type { DocumentStore } from '../../src/kernel/ports/document-store.js'
import {
  IncompleteCommitError,
  MAX_ACTIVE_CAMPAIGNS,
  createCampaignsRepository,
} from '../../src/storage/campaigns.js'
import type { CampaignsRepository, LoadedCampaign } from '../../src/storage/campaigns.js'
import { StorageLimitError } from '../../src/storage/documents.js'
import { keys } from '../../src/storage/keys.js'
import {
  ARCHIVE_LIVE_EFFECTS,
  PAUSE_EFFECTS,
  PUBLISH_EFFECTS,
  campaignId,
  campaignOf,
  contentOf,
  definitionOf,
  published,
  segmentId,
  variantId,
} from './fixtures.js'
import { describeEachStore } from './harness.js'
import type { StorageHarness } from './harness.js'

const ID = campaignId(1)

async function refOf(html: string, css = 'p{color:#123456}'): Promise<string> {
  return (await sha256Hex(canonicalJson({ html, css }))).slice(0, 32)
}

function withFirstHtml(campaign: Campaign, html: string): Campaign {
  const [first, ...rest] = campaign.definition.variants
  if (first === undefined) throw new Error('the fixture has no variant')
  return {
    ...campaign,
    definition: { ...campaign.definition, variants: [{ ...first, content: contentOf(html) }, ...rest] },
  }
}

async function contentRefs(harness: StorageHarness): Promise<string[]> {
  const result = await harness.store.inner.query(keys.campaignContents(ID).pk)
  return result.items.map((item) => item.sk).sort()
}

async function liveEntry(harness: StorageHarness): Promise<unknown> {
  return (await harness.store.inner.get(keys.liveEntry(ID).pk, ID))?.data
}

async function publish(campaigns: CampaignsRepository, loaded: LoadedCampaign): Promise<LoadedCampaign> {
  return campaigns.commit(loaded, published(loaded.campaign), PUBLISH_EFFECTS, { segments: {} })
}

function writesOf(harness: StorageHarness): string[] {
  return harness.store.calls
    .filter((call) => call.operation === 'put' || call.operation === 'delete')
    .map((call) => `${call.operation} ${(call.pk ?? '').split('#')[0] ?? ''}`)
}

interface CountingStore {
  store: DocumentStore
  documentsRead: () => number
  partitionsRead: () => string[]
}

function countingStore(store: DocumentStore): CountingStore {
  let read = 0
  const partitions = new Set<string>()
  const note = (pk: string, documents: number): void => {
    read += documents
    partitions.add(pk.split('#')[0] ?? pk)
  }
  return {
    store: {
      ...store,
      get: async (pk, sk) => {
        const doc = await store.get(pk, sk)
        note(pk, doc === null ? 0 : 1)
        return doc
      },
      query: async (pk, options) => {
        const result = await store.query(pk, options)
        note(pk, result.items.length)
        return result
      },
    } as DocumentStore,
    documentsRead: () => read,
    partitionsRead: () => [...partitions].sort(),
  }
}

function rawCampaign(index: number, status: Campaign['status'], archived: boolean) {
  const key = archived ? keys.archivedCampaign(campaignId(index)) : keys.campaign(campaignId(index))
  return { ...key, data: { campaign: { status }, liveSeq: 0 } }
}

describeEachStore('campaigns repository', (open) => {
  it('counts the campaigns of every status but archived without reading the archive', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    expect(await campaigns.countByStatus()).toEqual({ draft: 0, in_review: 0, published: 0, paused: 0 })
    await harness.store.inner.batchPut([
      rawCampaign(1, 'draft', false),
      rawCampaign(2, 'draft', false),
      rawCampaign(3, 'published', false),
      rawCampaign(4, 'paused', false),
      rawCampaign(5, 'in_review', false),
      rawCampaign(6, 'archived', true),
      rawCampaign(7, 'archived', true),
    ])
    const counting = countingStore(harness.store)
    const counted = await createCampaignsRepository({ store: counting.store }).countByStatus()
    expect(counted).toEqual({ draft: 2, in_review: 1, published: 1, paused: 1 })
    expect(counting.partitionsRead()).toEqual(['CAMPAIGN'])
    expect(counting.documentsRead()).toBe(5)
  })

  it('reuses the page that a listing has read and reads only the rest', async () => {
    const harness = await open()
    const seeding = createCampaignsRepository({ store: harness.store })
    for (const index of [1, 2, 3, 4]) await seeding.create(campaignOf(index))
    const toArchive = await publish(seeding, await seeding.create(campaignOf(9)))
    await seeding.commit(toArchive, { ...toArchive.campaign, status: 'archived' }, ARCHIVE_LIVE_EFFECTS)
    const counting = countingStore(harness.store)
    const campaigns = createCampaignsRepository({ store: counting.store })
    const page = await campaigns.list({ archived: false, limit: 3 })
    const afterList = counting.documentsRead()
    expect(await campaigns.countByStatus(page)).toEqual({ draft: 4, in_review: 0, published: 0, paused: 0 })
    expect(counting.documentsRead() - afterList).toBe(1)
    const whole = await campaigns.list({ archived: false, limit: 10 })
    const afterWhole = counting.documentsRead()
    expect(whole.cursor).toBeNull()
    expect(await campaigns.countByStatus(whole)).toMatchObject({ draft: 4 })
    expect(counting.documentsRead() - afterWhole).toBe(0)
    expect(counting.partitionsRead()).not.toContain('CAMPAIGN_ARCHIVE')
  })

  it('reads at most 500 documents of CAMPAIGN for the counts', async () => {
    const harness = await open()
    await harness.store.inner.batchPut(
      Array.from({ length: MAX_ACTIVE_CAMPAIGNS + 5 }, (_, index) => rawCampaign(index + 1, 'draft', false)),
    )
    const counting = countingStore(harness.store)
    const counted = await createCampaignsRepository({ store: counting.store }).countByStatus()
    expect(counted.draft).toBe(MAX_ACTIVE_CAMPAIGNS)
    expect(counting.documentsRead()).toBe(MAX_ACTIVE_CAMPAIGNS)
  })

  it('stores the record without content and the content under its hash', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const created = await campaigns.create(campaignOf(1))
    expect(created.campaign.version).toBe(1)
    expect(created).toMatchObject({ snapshot: null, liveSeq: 0, archived: false })
    const raw = JSON.stringify((await harness.store.inner.get('CAMPAIGN', ID))?.data)
    expect(raw).not.toContain('<p>One</p>')
    expect(raw).toContain(await refOf('<p>One</p>'))
    expect(await contentRefs(harness)).toEqual([await refOf('<p>One</p>'), await refOf('<p>Two</p>')].sort())
    const content = await harness.store.inner.get(keys.campaignContents(ID).pk, await refOf('<p>One</p>'))
    expect(content?.data).toEqual({ html: '<p>One</p>', css: 'p{color:#123456}' })
    const loaded = await campaigns.get(ID)
    expect(loaded?.campaign).toEqual({ ...campaignOf(1), version: 1 })
    expect(await campaigns.get(campaignId(2))).toBeNull()
  })

  it('refuses a second campaign of the same id, a campaign that is not a draft and an oversized record', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    await campaigns.create(campaignOf(1))
    await expect(campaigns.create(campaignOf(1))).rejects.toBeInstanceOf(ConditionFailedError)
    await expect(campaigns.create(campaignOf(2, { status: 'published' }))).rejects.toBeInstanceOf(TypeError)
    const huge = campaignOf(3, { description: 'x'.repeat(310_000) })
    harness.store.resetCalls()
    await expect(campaigns.create(huge)).rejects.toMatchObject({ limit: 'campaign_record' })
    expect(harness.store.calls).toHaveLength(0)
  })

  it('allows 500 campaigns that are not archived and counts by reading the partition', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const seeded = []
    for (let index = 2; index <= 500; index += 1) {
      seeded.push({
        ...keys.campaign(campaignId(index)),
        data: { campaign: { status: 'draft' }, liveSeq: 0 },
      })
    }
    await harness.store.inner.batchPut(seeded)
    await harness.store.inner.batchPut([
      { ...keys.archivedCampaign(campaignId(900)), data: { campaign: { status: 'archived' }, liveSeq: 0 } },
    ])
    expect(await campaigns.countActive()).toBe(499)
    await campaigns.create(campaignOf(1))
    harness.store.resetCalls()
    const refused = campaigns.create(campaignOf(501))
    await expect(refused).rejects.toBeInstanceOf(StorageLimitError)
    await expect(refused).rejects.toMatchObject({ limit: 'campaigns' })
    expect(harness.store.writes()).toBe(0)
  })

  it('saves in the order content, record, removal of content that is no longer referenced', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const created = await campaigns.create(campaignOf(1))
    harness.store.resetCalls()
    const saved = await campaigns.commit(created, withFirstHtml(created.campaign, '<p>New</p>'), [])
    expect(saved.campaign.version).toBe(2)
    expect(writesOf(harness)).toEqual(['put CAMPAIGN_CONTENT', 'put CAMPAIGN', 'delete CAMPAIGN_CONTENT'])
    expect(harness.store.count('query')).toBe(1)
    expect(await contentRefs(harness)).toEqual([await refOf('<p>New</p>'), await refOf('<p>Two</p>')].sort())
    expect((await campaigns.get(ID))?.campaign.definition.variants[0]?.content.html).toBe('<p>New</p>')
  })

  it('lets the loser of a race fail without disturbing the winner, and the next save removes its content', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const created = await campaigns.create(campaignOf(1))
    const winner = await campaigns.commit(created, withFirstHtml(created.campaign, '<p>Winner</p>'), [])
    await expect(
      campaigns.commit(created, withFirstHtml(created.campaign, '<p>Loser</p>'), []),
    ).rejects.toBeInstanceOf(ConditionFailedError)
    expect(await contentRefs(harness)).toContain(await refOf('<p>Loser</p>'))
    expect((await campaigns.get(ID))?.campaign.definition.variants[0]?.content.html).toBe('<p>Winner</p>')
    await campaigns.commit(winner, { ...winner.campaign, name: 'Renamed' }, [])
    expect(await contentRefs(harness)).toEqual(
      [await refOf('<p>Winner</p>'), await refOf('<p>Two</p>')].sort(),
    )
  })

  it('does not remove content that another writer wrote again after the listing', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const created = await campaigns.create(campaignOf(1))
    const changed = await campaigns.commit(created, withFirstHtml(created.campaign, '<p>New</p>'), [])
    const stale = keys.campaignContent(ID, await refOf('<p>One</p>'))
    await harness.store.inner.put({ ...stale, data: { html: '<p>One</p>', css: 'p{color:#123456}' } })
    const original = harness.store.inner.put.bind(harness.store.inner)
    let rewritten = false
    harness.store.inner.put = async (doc, condition) => {
      const result = await original(doc, condition)
      if (doc.pk === 'CAMPAIGN' && !rewritten) {
        rewritten = true
        await original({ ...stale, data: { html: '<p>One</p>', css: 'p{color:#123456}' } })
      }
      return result
    }
    await campaigns.commit(changed, { ...changed.campaign, name: 'Renamed' }, [])
    harness.store.inner.put = original
    expect(await contentRefs(harness)).toContain(await refOf('<p>One</p>'))
  })

  it('publishes: snapshot in the record, then the LIVE entry with the sequence number', async () => {
    const harness = await open()
    let invalidated = 0
    const campaigns = createCampaignsRepository({
      store: harness.store,
      onLiveChange: () => (invalidated += 1),
    })
    const created = await campaigns.create(campaignOf(1))
    harness.store.resetCalls()
    const rule: RuleGroup = { kind: 'group', op: 'and', children: [] }
    const live = await campaigns.commit(created, published(created.campaign), PUBLISH_EFFECTS, {
      segments: { [segmentId(1)]: null, [segmentId(2)]: rule },
    })
    expect(writesOf(harness)).toEqual(['put CAMPAIGN', 'put LIVE'])
    expect(invalidated).toBe(1)
    expect(live.liveSeq).toBe(1)
    expect(live.snapshot?.definition).toEqual(created.campaign.definition)
    expect(await liveEntry(harness)).toEqual({ status: 'published', seq: 1 })
    expect(await campaigns.liveEntries()).toEqual([{ campaignId: ID, status: 'published', seq: 1 }])
    const loaded = await campaigns.get(ID)
    expect(loaded?.snapshot?.segments).toEqual({ [segmentId(1)]: null, [segmentId(2)]: rule })
    expect(loaded?.campaign.live).toEqual(live.campaign.live)
  })

  it('needs the segment rules for a publication', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const created = await campaigns.create(campaignOf(1))
    await expect(
      campaigns.commit(created, published(created.campaign), PUBLISH_EFFECTS),
    ).rejects.toBeInstanceOf(TypeError)
    await expect(
      campaigns.commit(created, published(created.campaign), PUBLISH_EFFECTS, {
        segments: { 'not-a-segment': null },
      }),
    ).rejects.toMatchObject({ name: 'StoredDataError' })
    expect((await campaigns.get(ID))?.campaign.status).toBe('draft')
  })

  it('keeps the frozen content when the working copy changes after publication', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const live = await publish(campaigns, await campaigns.create(campaignOf(1)))
    const paused = await campaigns.commit(live, { ...live.campaign, status: 'paused' }, PAUSE_EFFECTS)
    expect(paused.liveSeq).toBe(2)
    expect(await liveEntry(harness)).toEqual({ status: 'paused', seq: 2 })
    const edited = await campaigns.commit(paused, withFirstHtml(paused.campaign, '<p>Draft</p>'), [])
    expect(edited.liveSeq).toBe(2)
    expect(await contentRefs(harness)).toEqual(
      [await refOf('<p>One</p>'), await refOf('<p>Two</p>'), await refOf('<p>Draft</p>')].sort(),
    )
    const loaded = await campaigns.get(ID)
    expect(loaded?.campaign.definition.variants[0]?.content.html).toBe('<p>Draft</p>')
    expect(loaded?.snapshot?.definition.variants[0]?.content.html).toBe('<p>One</p>')
    const record = await campaigns.loadLive(ID)
    expect(record).toMatchObject({ campaignId: ID, status: 'paused', liveSeq: 2 })
    expect(record?.snapshot.definition.variants[0]?.content.html).toBe('<p>One</p>')
    const again = await campaigns.commit(edited, published(edited.campaign), PUBLISH_EFFECTS, {
      segments: {},
    })
    expect(again.liveSeq).toBe(3)
    expect(await contentRefs(harness)).toEqual(
      [await refOf('<p>Draft</p>'), await refOf('<p>Two</p>')].sort(),
    )
  })

  it('reports an action whose LIVE write failed as committed, and the next read repairs the entry', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const live = await publish(campaigns, await campaigns.create(campaignOf(1)))
    harness.store.failNext('put', { when: (call) => call.pk === 'LIVE' })
    const failed = campaigns.commit(live, { ...live.campaign, status: 'paused' }, PAUSE_EFFECTS)
    await expect(failed).rejects.toBeInstanceOf(IncompleteCommitError)
    await expect(failed).rejects.toBeInstanceOf(TransientStoreError)
    expect(await liveEntry(harness)).toEqual({ status: 'published', seq: 1 })
    const loaded = await campaigns.get(ID)
    expect(loaded?.campaign.status).toBe('paused')
    expect(await liveEntry(harness)).toEqual({ status: 'paused', seq: 2 })
  })

  it('repairs LIVE entries when listing and removes an entry without a snapshot', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    await publish(campaigns, await campaigns.create(campaignOf(1)))
    await campaigns.create(campaignOf(2))
    await harness.store.inner.delete('LIVE', ID)
    await harness.store.inner.put({ ...keys.liveEntry(campaignId(2)), data: { status: 'published', seq: 4 } })
    const page = await campaigns.list({ archived: false, limit: 10 })
    expect(page.items.map((item) => item.record.campaign.id)).toEqual([campaignId(2), ID])
    expect(page.items[1]?.record.campaign.definition.variants[0]?.content).toMatchObject({
      contentRef: await refOf('<p>One</p>'),
    })
    expect(await campaigns.liveEntries()).toEqual([{ campaignId: ID, status: 'published', seq: 1 }])
  })

  it('§15.3: does not recreate the LIVE entry of a campaign archived while a read repaired it', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const live = await publish(campaigns, await campaigns.create(campaignOf(1)))
    await harness.store.inner.delete('LIVE', ID)
    let archivedFirst = false
    const racing: typeof harness.store = Object.create(harness.store) as typeof harness.store
    racing.get = async (pk, sk) => {
      if (pk === 'LIVE' && !archivedFirst) {
        archivedFirst = true
        await campaigns.commit(live, { ...live.campaign, status: 'archived' }, ARCHIVE_LIVE_EFFECTS)
      }
      return harness.store.get(pk, sk)
    }
    const reader = createCampaignsRepository({ store: racing })
    await reader.get(ID)
    expect(archivedFirst).toBe(true)
    expect(await liveEntry(harness)).toBeUndefined()
    expect(await campaigns.liveEntries()).toEqual([])
  })

  it('never moves a LIVE entry backwards', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    await publish(campaigns, await campaigns.create(campaignOf(1)))
    await harness.store.inner.put({ ...keys.liveEntry(ID), data: { status: 'paused', seq: 9 } })
    await campaigns.get(ID)
    expect(await liveEntry(harness)).toEqual({ status: 'paused', seq: 9 })
  })

  it('archives in four steps and reads the archive afterwards', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const live = await publish(campaigns, await campaigns.create(campaignOf(1)))
    harness.store.resetCalls()
    const archived = await campaigns.commit(
      live,
      { ...live.campaign, status: 'archived' },
      ARCHIVE_LIVE_EFFECTS,
    )
    expect(writesOf(harness)).toEqual([
      'put CAMPAIGN',
      'delete LIVE',
      'put CAMPAIGN_ARCHIVE',
      'delete CAMPAIGN',
    ])
    expect(archived).toMatchObject({ archived: true })
    expect(archived.campaign.version).toBe(1)
    expect(await liveEntry(harness)).toBeUndefined()
    const loaded = await campaigns.get(ID)
    expect(loaded).toMatchObject({ archived: true })
    expect(loaded?.campaign).toMatchObject({ status: 'archived', version: 1 })
    expect(await campaigns.countActive()).toBe(0)
    expect((await campaigns.list({ archived: false, limit: 10 })).items).toEqual([])
    expect((await campaigns.listAll({ archived: true })).map((item) => item.record.campaign.id)).toEqual([ID])
    await expect(campaigns.commit(archived, archived.campaign, [])).rejects.toBeInstanceOf(TypeError)
  })

  it.each([
    { step: 'delete LIVE', operation: 'delete' as const, pk: 'LIVE' },
    { step: 'put CAMPAIGN_ARCHIVE', operation: 'put' as const, pk: 'CAMPAIGN_ARCHIVE' },
    { step: 'delete CAMPAIGN', operation: 'delete' as const, pk: 'CAMPAIGN' },
  ])('completes an archive that stopped before "$step" on the next read', async ({ operation, pk }) => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const live = await publish(campaigns, await campaigns.create(campaignOf(1)))
    harness.store.failNext(operation, { when: (call) => call.pk === pk })
    await expect(
      campaigns.commit(live, { ...live.campaign, status: 'archived' }, ARCHIVE_LIVE_EFFECTS),
    ).rejects.toBeInstanceOf(IncompleteCommitError)
    expect(await harness.store.inner.get('CAMPAIGN', ID)).not.toBeNull()
    const loaded = await campaigns.get(ID)
    expect(loaded).toMatchObject({ archived: true })
    expect(await harness.store.inner.get('CAMPAIGN', ID)).toBeNull()
    expect(await harness.store.inner.get('CAMPAIGN_ARCHIVE', ID)).not.toBeNull()
    expect(await liveEntry(harness)).toBeUndefined()
  })

  it('completes an interrupted archive when listing', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const created = await campaigns.create(campaignOf(1))
    harness.store.failNext('put', { when: (call) => call.pk === 'CAMPAIGN_ARCHIVE' })
    await expect(
      campaigns.commit(created, { ...created.campaign, status: 'archived' }, [{ type: 'move_to_archive' }]),
    ).rejects.toBeInstanceOf(IncompleteCommitError)
    expect((await campaigns.list({ archived: false, limit: 10 })).items).toEqual([])
    expect((await campaigns.list({ archived: true, limit: 10 })).items).toHaveLength(1)
  })

  it('pages the list newest first', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    for (const index of [1, 2, 3]) await campaigns.create(campaignOf(index))
    const first = await campaigns.list({ archived: false, limit: 2 })
    expect(first.items.map((item) => item.record.campaign.id)).toEqual([campaignId(3), campaignId(2)])
    const second = await campaigns.list({ archived: false, limit: 2, cursor: first.cursor ?? '' })
    expect(second.items.map((item) => item.record.campaign.id)).toEqual([campaignId(1)])
    expect(second.cursor).toBeNull()
  })

  it('fails closed on a record or content it cannot trust', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const created = await campaigns.create(campaignOf(1))
    await harness.store.inner.delete(keys.campaignContents(ID).pk, await refOf('<p>One</p>'))
    await expect(campaigns.get(ID)).rejects.toMatchObject({ name: 'StoredDataError' })
    await harness.store.inner.put({
      ...keys.campaign(ID),
      data: { campaign: { ...created.record.campaign, status: 'unknown' }, liveSeq: 0 },
    })
    await expect(campaigns.list({ archived: false, limit: 10 })).rejects.toMatchObject({
      name: 'StoredDataError',
    })
    await expect(campaigns.commit(created, campaignOf(2), [])).rejects.toBeInstanceOf(TypeError)
    await expect(
      campaigns.commit(created, created.campaign, [{ type: 'create_campaign' }]),
    ).rejects.toBeInstanceOf(TypeError)
  })

  it('writes identical content of two variants once', async () => {
    const harness = await open()
    const campaigns = createCampaignsRepository({ store: harness.store })
    const twin = campaignOf(1, {
      definition: definitionOf({
        variants: [
          {
            id: variantId(1),
            name: 'First',
            allocation: 4000,
            enabled: true,
            content: contentOf('<p>Same</p>'),
          },
          {
            id: variantId(2),
            name: 'Second',
            allocation: 4000,
            enabled: true,
            content: contentOf('<p>Same</p>'),
          },
        ],
      }),
    })
    await campaigns.create(twin)
    expect(await contentRefs(harness)).toEqual([await refOf('<p>Same</p>')])
    expect((await campaigns.get(ID))?.campaign.definition).toEqual(twin.definition)
  })
})
