import {
  campaignIdSchema,
  campaignSchema,
  campaignStatusSchema,
  canonicalJson,
  definitionSchema,
  imageIdsIn,
  ruleGroupSchema,
  sanitizerInfoSchema,
  segmentIdSchema,
  sha256Hex,
  utf8Encode,
} from '@ayumi-cx/core'
import type {
  Campaign,
  Content,
  Definition,
  LiveInfo,
  RuleGroup,
  SanitizerInfo,
  TransitionEffect,
  Variant,
} from '@ayumi-cx/core'
import { z } from 'zod'
import { MAX_QUERY_LIMIT, TransientStoreError } from '../kernel/ports/document-store.js'
import type { DocumentStore, StoredDocument } from '../kernel/ports/document-store.js'
import {
  StorageLimitError,
  StoredDataError,
  ignoreConflict,
  isConflict,
  nullMap,
  queryAll,
} from './documents.js'
import { CONTENT_REF_UNITS, keys } from './keys.js'
import type { KeyRange } from './keys.js'

export const MAX_ACTIVE_CAMPAIGNS = 500
export const MAX_CAMPAIGN_RECORD_BYTES = 300 * 1024
export const LIVE_ENTRY_ATTEMPTS = 5

export type LiveStatus = 'published' | 'paused' | 'in_review'
export type SegmentRulesSnapshot = Record<string, RuleGroup | null>

export interface StoredContent {
  contentRef: string
  images?: string[]
  layout: Content['layout']
  label?: string
}
export type StoredVariant = Omit<Variant, 'content'> & { content: StoredContent }
export type StoredDefinition = Omit<Definition, 'variants'> & { variants: StoredVariant[] }
export type StoredCampaign = Omit<Campaign, 'definition' | 'warnings' | 'version'> & {
  definition: StoredDefinition
}

export interface StoredSnapshot {
  definition: StoredDefinition
  segments: SegmentRulesSnapshot
  sanitizer: SanitizerInfo
}

export interface CampaignRecord {
  campaign: StoredCampaign
  snapshot?: StoredSnapshot
  liveSeq: number
}

export interface CampaignSnapshot {
  readonly definition: Definition
  readonly segments: SegmentRulesSnapshot
  readonly sanitizer: SanitizerInfo
}

export interface LoadedCampaign {
  readonly campaign: Campaign
  readonly snapshot: CampaignSnapshot | null
  readonly liveSeq: number
  readonly archived: boolean
  readonly record: CampaignRecord
}

export interface ListedCampaign {
  readonly record: CampaignRecord
  readonly version: number
  readonly archived: boolean
}

export interface CampaignPage {
  readonly items: ListedCampaign[]
  readonly cursor: string | null
}

export type CampaignStatusCounts = Record<Exclude<Campaign['status'], 'archived'>, number>

export interface LiveEntry {
  readonly campaignId: string
  readonly status: LiveStatus
  readonly seq: number
}

export interface LiveRecord {
  readonly campaignId: string
  readonly name: string
  readonly status: Campaign['status']
  readonly live: LiveInfo
  readonly liveSeq: number
  readonly snapshot: CampaignSnapshot
}

export interface CommitOptions {
  readonly segments?: SegmentRulesSnapshot
}

export class IncompleteCommitError extends TransientStoreError {
  override readonly name: string = 'IncompleteCommitError'
  readonly committed = true
}

export interface CampaignsRepository {
  get(id: string): Promise<LoadedCampaign | null>
  list(options: { archived: boolean; limit: number; cursor?: string }): Promise<CampaignPage>
  listAll(options: { archived: boolean }): Promise<ListedCampaign[]>
  countActive(): Promise<number>
  countByStatus(reuse?: CampaignPage): Promise<CampaignStatusCounts>
  create(campaign: Campaign): Promise<LoadedCampaign>
  commit(
    previous: LoadedCampaign,
    next: Campaign,
    effects: readonly TransitionEffect[],
    options?: CommitOptions,
  ): Promise<LoadedCampaign>
  liveEntries(): Promise<LiveEntry[]>
  loadLive(id: string): Promise<LiveRecord | null>
  namedImages(item: ListedCampaign): Promise<Set<string>>
}

export interface CampaignsDependencies {
  readonly store: DocumentStore
  readonly onLiveChange?: () => void
}

interface ContentBody {
  html: string
  css: string
}

const LIVE_STATUSES: readonly string[] = ['published', 'paused', 'in_review']
const BLANK: ContentBody = { html: '', css: '' }

const contentBodySchema = z.strictObject({ html: z.string(), css: z.string() })
const liveEntrySchema = z.strictObject({
  status: z.enum(['published', 'paused', 'in_review']),
  seq: z.int().min(1),
})
const looseRecord = z.record(z.string(), z.unknown())
const recordSchema = z.strictObject({
  campaign: looseRecord,
  snapshot: z
    .strictObject({ definition: looseRecord, segments: looseRecord, sanitizer: sanitizerInfoSchema })
    .optional(),
  liveSeq: z.int().min(0),
})

function isLiveStatus(status: string): status is LiveStatus {
  return LIVE_STATUSES.includes(status)
}

async function contentRefOf(body: ContentBody): Promise<string> {
  const digest = await sha256Hex(canonicalJson({ html: body.html, css: body.css }))
  return digest.slice(0, CONTENT_REF_UNITS)
}

async function toStoredDefinition(
  definition: Definition,
): Promise<{ definition: StoredDefinition; contents: Map<string, ContentBody> }> {
  const contents = new Map<string, ContentBody>()
  const variants: StoredVariant[] = []
  for (const variant of definition.variants) {
    const { html, css, ...rest } = variant.content
    const contentRef = await contentRefOf({ html, css })
    contents.set(contentRef, { html, css })
    variants.push({ ...variant, content: { ...rest, contentRef, images: imageIdsIn(html, css) } })
  }
  return { definition: { ...definition, variants }, contents }
}

function variantsOf(definition: unknown): unknown[] {
  const variants = (definition as { variants?: unknown } | null)?.variants
  if (!Array.isArray(variants)) throw new StoredDataError('campaign')
  return variants
}

function hydrateDefinition(
  stored: unknown,
  bodyOf: (contentRef: string) => ContentBody | undefined,
): Record<string, unknown> {
  const variants = variantsOf(stored).map((variant) => {
    const content = (variant as { content?: Record<string, unknown> } | null)?.content
    const contentRef = content?.contentRef
    if (content === undefined || typeof contentRef !== 'string') throw new StoredDataError('campaign')
    const body = bodyOf(contentRef)
    if (body === undefined) throw new StoredDataError('campaign content')
    const { contentRef: _contentRef, images: _images, ...rest } = content
    return { ...(variant as Record<string, unknown>), content: { ...rest, html: body.html, css: body.css } }
  })
  return { ...(stored as Record<string, unknown>), variants }
}

function refsOfDefinition(stored: unknown, into: Set<string>): void {
  for (const variant of variantsOf(stored)) {
    const contentRef = (variant as { content?: { contentRef?: unknown } } | null)?.content?.contentRef
    if (typeof contentRef === 'string') into.add(contentRef)
  }
}

function storedContentsOf(record: CampaignRecord): unknown[] {
  const definitions = [record.campaign.definition, record.snapshot?.definition].filter((d) => d !== undefined)
  return definitions.flatMap((definition) =>
    variantsOf(definition).map((variant) => (variant as { content?: unknown } | null)?.content),
  )
}

function listedImages(content: unknown): string[] | null {
  const images = (content as { images?: unknown } | null)?.images
  if (!Array.isArray(images) || !images.every((id) => typeof id === 'string')) return null
  return images
}

function refsOf(record: CampaignRecord): Set<string> {
  const refs = new Set<string>()
  refsOfDefinition(record.campaign.definition, refs)
  if (record.snapshot !== undefined) refsOfDefinition(record.snapshot.definition, refs)
  return refs
}

function parseSegments(raw: Record<string, unknown>): SegmentRulesSnapshot {
  const segments = nullMap<RuleGroup | null>()
  for (const id of Object.keys(raw)) {
    const rule = ruleGroupSchema.nullable().safeParse(raw[id])
    if (!segmentIdSchema.safeParse(id).success || !rule.success) throw new StoredDataError('campaign')
    segments[id] = rule.data
  }
  return segments
}

function parseRecord(doc: StoredDocument<unknown>): z.infer<typeof recordSchema> {
  const parsed = recordSchema.safeParse(doc.data)
  if (!parsed.success) throw new StoredDataError('campaign')
  return parsed.data
}

function hydrate(
  doc: StoredDocument<unknown>,
  bodyOf: (contentRef: string) => ContentBody | undefined,
): { campaign: Campaign; snapshot: CampaignSnapshot | null; liveSeq: number } {
  const raw = parseRecord(doc)
  const campaign = campaignSchema.safeParse({
    ...raw.campaign,
    definition: hydrateDefinition(raw.campaign.definition, bodyOf),
    warnings: [],
    version: doc.version,
  })
  if (!campaign.success || campaign.data.id !== doc.sk) throw new StoredDataError('campaign')
  if (raw.snapshot === undefined) return { campaign: campaign.data, snapshot: null, liveSeq: raw.liveSeq }
  const definition = definitionSchema.safeParse(hydrateDefinition(raw.snapshot.definition, bodyOf))
  if (!definition.success || campaign.data.live === undefined) throw new StoredDataError('campaign')
  const snapshot: CampaignSnapshot = {
    definition: definition.data,
    segments: parseSegments(raw.snapshot.segments),
    sanitizer: raw.snapshot.sanitizer,
  }
  return { campaign: campaign.data, snapshot, liveSeq: raw.liveSeq }
}

function listed(doc: StoredDocument<unknown>, archived: boolean): ListedCampaign {
  hydrate(doc, () => BLANK)
  return { record: doc.data as CampaignRecord, version: doc.version, archived }
}

function strip(campaign: Campaign, definition: StoredDefinition): StoredCampaign {
  const { warnings: _warnings, version: _version, ...rest } = campaign
  return { ...rest, definition }
}

function assertRecordSize(record: CampaignRecord): void {
  if (utf8Encode(JSON.stringify(record)).length > MAX_CAMPAIGN_RECORD_BYTES) {
    throw new StorageLimitError('campaign_record')
  }
}

function hasEffect(effects: readonly TransitionEffect[], type: TransitionEffect['type']): boolean {
  return effects.some((effect) => effect.type === type)
}

export function createCampaignsRepository(deps: CampaignsDependencies): CampaignsRepository {
  const { store } = deps

  async function loadContents(id: string): Promise<Map<string, { body: ContentBody; version: number }>> {
    const contents = new Map<string, { body: ContentBody; version: number }>()
    for (const doc of await queryAll(store, keys.campaignContents(id))) {
      const body = contentBodySchema.safeParse(doc.data)
      if (!body.success) throw new StoredDataError('campaign content')
      contents.set(doc.sk, { body: body.data, version: doc.version })
    }
    return contents
  }

  async function load(doc: StoredDocument<unknown>, archived: boolean): Promise<LoadedCampaign> {
    const contents = await loadContents(doc.sk)
    const hydrated = hydrate(doc, (contentRef) => contents.get(contentRef)?.body)
    return { ...hydrated, archived, record: doc.data as CampaignRecord }
  }

  async function writeContents(id: string, bodies: Iterable<[string, ContentBody]>): Promise<void> {
    for (const [contentRef, body] of bodies) {
      await store.put({ ...keys.campaignContent(id, contentRef), data: { html: body.html, css: body.css } })
    }
  }

  async function advanceLive(id: string, status: LiveStatus, seq: number): Promise<void> {
    const key = keys.liveEntry(id)
    for (let attempt = 1; attempt <= LIVE_ENTRY_ATTEMPTS; attempt += 1) {
      const doc = await store.get<unknown>(key.pk, key.sk)
      const entry = doc === null ? null : liveEntrySchema.safeParse(doc.data)
      if (entry?.success === true && entry.data.seq >= seq) return
      const condition = doc === null ? ({ ifAbsent: true } as const) : { ifVersion: doc.version }
      if (await ignoreConflict(() => store.put({ ...key, data: { status, seq } }, condition))) return
    }
    throw new TransientStoreError()
  }

  async function removeLive(id: string): Promise<void> {
    const key = keys.liveEntry(id)
    await store.delete(key.pk, key.sk)
  }

  async function repairLive(id: string, record: CampaignRecord): Promise<void> {
    const key = keys.liveEntry(id)
    const status = record.campaign.status
    const expected = record.snapshot !== undefined && isLiveStatus(status) ? status : null
    const doc = await store.get<unknown>(key.pk, key.sk)
    if (expected === null) {
      if (doc !== null) await ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion: doc.version }))
      return
    }
    await repairEntry(id, doc, expected, record.liveSeq)
  }

  async function repairEntry(
    id: string,
    doc: StoredDocument<unknown> | null,
    status: LiveStatus,
    seq: number,
  ): Promise<void> {
    const key = keys.liveEntry(id)
    const data = { status, seq }
    if (doc === null) {
      const created = await store.put({ ...key, data }, { ifAbsent: true }).catch((error: unknown) => {
        if (isConflict(error)) return null
        throw error
      })
      if (created !== null) await dropUnlessLive(id, created)
      return
    }
    const entry = liveEntrySchema.safeParse(doc.data)
    const current =
      entry.success && entry.data.seq >= seq && (entry.data.seq > seq || entry.data.status === status)
    if (current) return
    await ignoreConflict(() => store.put({ ...key, data }, { ifVersion: doc.version }))
  }

  // The repair works from a copy of the record; an archive that finished meanwhile removed the entry and the
  // record, so an entry created after that is removed again (§15.3).
  async function dropUnlessLive(id: string, entry: StoredDocument<unknown>): Promise<void> {
    const key = keys.campaign(id)
    const doc = await store.get<unknown>(key.pk, key.sk)
    const status = doc === null ? null : statusOf(doc)
    const live = typeof status === 'string' && isLiveStatus(status)
    if (doc !== null && live && parseRecord(doc).snapshot !== undefined) return
    await ignoreConflict(() => store.delete(entry.pk, entry.sk, { ifVersion: entry.version }))
  }

  async function completeArchive(doc: StoredDocument<unknown>): Promise<StoredDocument<unknown>> {
    await removeLive(doc.sk)
    const archived = await store.put({ ...keys.archivedCampaign(doc.sk), data: doc.data })
    const key = keys.campaign(doc.sk)
    await ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion: doc.version }))
    return archived
  }

  function statusOfStored(doc: StoredDocument<unknown>): Campaign['status'] {
    const parsed = campaignStatusSchema.safeParse(statusOf(doc))
    if (!parsed.success) throw new StoredDataError('campaign')
    return parsed.data
  }

  function statusOf(doc: StoredDocument<unknown>): unknown {
    return parseRecord(doc).campaign.status
  }

  async function get(id: string): Promise<LoadedCampaign | null> {
    const key = keys.campaign(id)
    const doc = await store.get<unknown>(key.pk, key.sk)
    if (doc !== null && statusOf(doc) === 'archived') return load(await completeArchive(doc), true)
    if (doc !== null) {
      const loaded = await load(doc, false)
      await repairLive(id, loaded.record)
      return loaded
    }
    const archiveKey = keys.archivedCampaign(id)
    const archived = await store.get<unknown>(archiveKey.pk, archiveKey.sk)
    return archived === null ? null : load(archived, true)
  }

  async function settle(docs: StoredDocument<unknown>[]): Promise<ListedCampaign[]> {
    const active: StoredDocument<unknown>[] = []
    for (const doc of docs) {
      if (statusOf(doc) === 'archived') await completeArchive(doc)
      else active.push(doc)
    }
    if (active.length === 0) return []
    const entries = new Map<string, StoredDocument<unknown>>()
    for (const entry of await queryAll(store, keys.liveEntries())) entries.set(entry.sk, entry)
    const items: ListedCampaign[] = []
    for (const doc of active) {
      const item = listed(doc, false)
      const status = item.record.campaign.status
      const entry = entries.get(doc.sk) ?? null
      if (item.record.snapshot !== undefined && isLiveStatus(status)) {
        await repairEntry(doc.sk, entry, status, item.record.liveSeq)
      } else if (entry !== null) {
        await ignoreConflict(() => store.delete(entry.pk, entry.sk, { ifVersion: entry.version }))
      }
      items.push(item)
    }
    return items
  }

  async function list(options: { archived: boolean; limit: number; cursor?: string }): Promise<CampaignPage> {
    const range = options.archived ? keys.archivedCampaigns() : keys.campaigns()
    const result = await store.query<unknown>(range.pk, {
      reverse: true,
      limit: options.limit,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    })
    const items = options.archived ? result.items.map((doc) => listed(doc, true)) : await settle(result.items)
    return { items, cursor: result.cursor }
  }

  async function listAll(options: { archived: boolean }): Promise<ListedCampaign[]> {
    const range = options.archived ? keys.archivedCampaigns() : keys.campaigns()
    const docs = await queryAll(store, range, { reverse: true })
    return options.archived ? docs.map((doc) => listed(doc, true)) : settle(docs)
  }

  async function countActive(): Promise<number> {
    const docs = await queryAll(store, keys.campaigns())
    return docs.filter((doc) => statusOf(doc) !== 'archived').length
  }

  async function readFrom(
    range: KeyRange,
    cursor: string | null | undefined,
    budget: number,
    visit: (doc: StoredDocument<unknown>) => void,
  ): Promise<void> {
    let next = cursor
    let remaining = budget
    while (next !== null && remaining > 0) {
      const result = await store.query<unknown>(range.pk, {
        reverse: true,
        ...(next === undefined ? {} : { cursor: next }),
        limit: Math.min(remaining, MAX_QUERY_LIMIT),
      })
      for (const doc of result.items) visit(doc)
      remaining -= result.items.length
      next = result.cursor
    }
  }

  async function countByStatus(reuse?: CampaignPage): Promise<CampaignStatusCounts> {
    const counts: CampaignStatusCounts = { draft: 0, in_review: 0, published: 0, paused: 0 }
    const countDoc = (status: Campaign['status']): void => {
      if (status !== 'archived') counts[status] += 1
    }
    for (const item of reuse?.items ?? []) countDoc(item.record.campaign.status)
    await readFrom(
      keys.campaigns(),
      reuse === undefined ? undefined : reuse.cursor,
      MAX_ACTIVE_CAMPAIGNS - (reuse?.items.length ?? 0),
      (doc) => countDoc(statusOfStored(doc)),
    )
    return counts
  }

  async function create(campaign: Campaign): Promise<LoadedCampaign> {
    const id = campaignIdSchema.parse(campaign.id)
    const stored = await toStoredDefinition(campaign.definition)
    const record: CampaignRecord = { campaign: strip(campaign, stored.definition), liveSeq: 0 }
    if (record.campaign.status !== 'draft' || record.campaign.live !== undefined) {
      throw new TypeError('a campaign is created as a draft without a live snapshot')
    }
    assertRecordSize(record)
    if ((await countActive()) >= MAX_ACTIVE_CAMPAIGNS) throw new StorageLimitError('campaigns')
    await writeContents(id, stored.contents)
    const saved = await store.put({ ...keys.campaign(id), data: record }, { ifAbsent: true })
    return {
      campaign: { ...campaign, warnings: [], version: saved.version },
      snapshot: null,
      liveSeq: 0,
      archived: false,
      record,
    }
  }

  function nextSnapshot(
    previous: LoadedCampaign,
    next: Campaign,
    stored: StoredDefinition,
    publishes: boolean,
    options: CommitOptions,
  ): { stored: StoredSnapshot | undefined; loaded: CampaignSnapshot | null } {
    if (!publishes) return { stored: previous.record.snapshot, loaded: previous.snapshot }
    if (options.segments === undefined || next.live === undefined) {
      throw new TypeError('a publication needs the live information and the segment rules of the snapshot')
    }
    const segments = parseSegments(options.segments)
    const sanitizer = next.sanitizer
    return {
      stored: { definition: stored, segments, sanitizer },
      loaded: { definition: next.definition, segments, sanitizer },
    }
  }

  async function afterCommit(
    id: string,
    record: CampaignRecord,
    saved: StoredDocument<unknown>,
    effects: readonly TransitionEffect[],
    stale: Map<string, number>,
  ): Promise<number> {
    let version = saved.version
    if (hasEffect(effects, 'move_to_archive')) {
      version = (await completeArchive(saved)).version
    } else {
      for (const effect of effects) {
        if (effect.type === 'set_live_status') await advanceLive(id, effect.status, record.liveSeq)
        if (effect.type === 'remove_live_entry') await removeLive(id)
      }
    }
    for (const [contentRef, contentVersion] of stale) {
      const key = keys.campaignContent(id, contentRef)
      await ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion: contentVersion }))
    }
    return version
  }

  async function commit(
    previous: LoadedCampaign,
    next: Campaign,
    effects: readonly TransitionEffect[],
    options: CommitOptions = {},
  ): Promise<LoadedCampaign> {
    const id = previous.campaign.id
    if (next.id !== id || previous.archived || hasEffect(effects, 'create_campaign')) {
      throw new TypeError('this change cannot be committed to the stored campaign')
    }
    const stored = await toStoredDefinition(next.definition)
    const publishes = hasEffect(effects, 'store_live_snapshot')
    const snapshot = nextSnapshot(previous, next, stored.definition, publishes, options)
    const changesStatus =
      publishes || hasEffect(effects, 'set_live_status') || hasEffect(effects, 'remove_live_entry')
    const liveSeq = snapshot.stored !== undefined && changesStatus ? previous.liveSeq + 1 : previous.liveSeq
    const record: CampaignRecord = { campaign: strip(next, stored.definition), liveSeq }
    if (snapshot.stored !== undefined) record.snapshot = snapshot.stored
    assertRecordSize(record)

    const before = refsOf(previous.record)
    const after = refsOf(record)
    const added = [...after].filter((contentRef) => !before.has(contentRef))
    const stale = new Map<string, number>()
    if (
      added.length > 0 ||
      [...before].some((contentRef) => !after.has(contentRef)) ||
      effects.length === 0
    ) {
      const existing = await loadContents(id)
      for (const [contentRef, entry] of existing)
        if (!after.has(contentRef)) stale.set(contentRef, entry.version)
      for (const contentRef of after) if (!existing.has(contentRef)) added.push(contentRef)
    }
    const bodies = new Map<string, ContentBody>()
    for (const contentRef of added) {
      const body = stored.contents.get(contentRef)
      if (body !== undefined) bodies.set(contentRef, body)
    }
    await writeContents(id, bodies)
    const saved = await store.put<unknown>(
      { ...keys.campaign(id), data: record },
      { ifVersion: previous.campaign.version },
    )
    let version: number
    try {
      if (hasEffect(effects, 'invalidate_decision_cache')) deps.onLiveChange?.()
      version = await afterCommit(id, record, saved, effects, stale)
    } catch (error) {
      if (isConflict(error) || error instanceof TransientStoreError) {
        throw new IncompleteCommitError({ cause: error })
      }
      throw error
    }
    return {
      campaign: { ...next, warnings: [], version },
      snapshot: snapshot.loaded,
      liveSeq,
      archived: hasEffect(effects, 'move_to_archive'),
      record,
    }
  }

  async function liveEntries(): Promise<LiveEntry[]> {
    const entries: LiveEntry[] = []
    for (const doc of await queryAll(store, keys.liveEntries())) {
      const entry = liveEntrySchema.safeParse(doc.data)
      if (!entry.success || !campaignIdSchema.safeParse(doc.sk).success) continue
      entries.push({ campaignId: doc.sk, status: entry.data.status, seq: entry.data.seq })
    }
    return entries
  }

  async function loadLive(id: string): Promise<LiveRecord | null> {
    const key = keys.campaign(id)
    const doc = await store.get<unknown>(key.pk, key.sk)
    if (doc === null) return null
    const raw = parseRecord(doc)
    if (raw.snapshot === undefined || raw.campaign.status === 'archived') return null
    const loaded = await load(doc, false)
    if (loaded.snapshot === null || loaded.campaign.live === undefined) return null
    return {
      campaignId: id,
      name: loaded.campaign.name,
      status: loaded.campaign.status,
      live: loaded.campaign.live,
      liveSeq: loaded.liveSeq,
      snapshot: loaded.snapshot,
    }
  }

  async function namedImages(item: ListedCampaign): Promise<Set<string>> {
    const named = new Set<string>()
    const unlisted = new Set<string>()
    for (const content of storedContentsOf(item.record)) {
      const images = listedImages(content)
      const contentRef = (content as { contentRef?: unknown } | null)?.contentRef
      if (images !== null) for (const id of images) named.add(id)
      else if (typeof contentRef === 'string') unlisted.add(contentRef)
    }
    if (unlisted.size === 0) return named
    const contents = await loadContents(item.record.campaign.id)
    for (const contentRef of unlisted) {
      const body = contents.get(contentRef)?.body
      if (body !== undefined) for (const id of imageIdsIn(body.html, body.css)) named.add(id)
    }
    return named
  }

  return {
    get,
    list,
    listAll,
    countActive,
    countByStatus,
    create,
    commit,
    liveEntries,
    loadLive,
    namedImages,
  }
}
