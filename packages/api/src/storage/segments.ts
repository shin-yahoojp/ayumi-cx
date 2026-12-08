import { MAX_SEGMENTS, normalizeSegmentName, segmentSchema, sha256Hex } from '@ayumi-cx/core'
import type { Segment } from '@ayumi-cx/core'
import { z } from 'zod'
import type { DocumentStore, StoredDocument } from '../kernel/ports/document-store.js'
import { StorageLimitError, StoredDataError, ignoreConflict, queryAll } from './documents.js'
import { keys } from './keys.js'

export class SegmentNameTakenError extends Error {
  override readonly name = 'SegmentNameTakenError'

  constructor(readonly segmentId: string) {
    super('another segment already has this name')
  }
}

export interface SegmentsRepository {
  get(id: string): Promise<Segment | null>
  list(): Promise<Segment[]>
  create(segment: Segment): Promise<Segment>
  update(segment: Segment, ifVersion: number): Promise<Segment>
  remove(id: string, ifVersion: number): Promise<void>
}

const storedSegmentSchema = segmentSchema.omit({ version: true })
const nameSchema = z.strictObject({ segmentId: z.string() })

function toSegment(doc: StoredDocument<unknown>): Segment {
  const parsed = storedSegmentSchema.safeParse(doc.data)
  if (!parsed.success || parsed.data.id !== doc.sk) throw new StoredDataError('segment')
  return { ...parsed.data, version: doc.version }
}

function nameHash(name: string): Promise<string> {
  return sha256Hex(normalizeSegmentName(name))
}

export function createSegmentsRepository(deps: { store: DocumentStore }): SegmentsRepository {
  const { store } = deps

  async function get(id: string): Promise<Segment | null> {
    const key = keys.segment(id)
    const doc = await store.get<unknown>(key.pk, key.sk)
    return doc === null ? null : toSegment(doc)
  }

  async function list(): Promise<Segment[]> {
    return (await queryAll(store, keys.segments())).map(toSegment)
  }

  async function claimName(segment: Segment): Promise<void> {
    const key = keys.segmentName(await nameHash(segment.name))
    const data = { segmentId: segment.id }
    if (await ignoreConflict(() => store.put({ ...key, data }, { ifAbsent: true }))) return
    const doc = await store.get<unknown>(key.pk, key.sk)
    if (doc === null) {
      await store.put({ ...key, data }, { ifAbsent: true })
      return
    }
    const claim = nameSchema.safeParse(doc.data)
    const holderId = claim.success ? claim.data.segmentId : null
    if (holderId === segment.id) return
    const holder = holderId === null ? null : await get(holderId).catch(() => null)
    const held = holder !== null && normalizeSegmentName(holder.name) === normalizeSegmentName(segment.name)
    if (held) throw new SegmentNameTakenError(holder.id)
    await store.put({ ...key, data }, { ifVersion: doc.version })
  }

  async function releaseName(name: string, segmentId: string): Promise<void> {
    const key = keys.segmentName(await nameHash(name))
    const doc = await store.get<unknown>(key.pk, key.sk)
    if (doc === null) return
    const claim = nameSchema.safeParse(doc.data)
    if (claim.success && claim.data.segmentId !== segmentId) return
    await ignoreConflict(() => store.delete(key.pk, key.sk, { ifVersion: doc.version }))
  }

  function dataOf(segment: Segment): z.infer<typeof storedSegmentSchema> {
    const { version: _version, ...rest } = segment
    return storedSegmentSchema.parse(rest)
  }

  return {
    get,
    list,

    async create(segment): Promise<Segment> {
      const data = dataOf(segment)
      const existing = await queryAll(store, keys.segments())
      if (existing.length >= MAX_SEGMENTS) throw new StorageLimitError('segments')
      await claimName(segment)
      const saved = await store.put({ ...keys.segment(segment.id), data }, { ifAbsent: true })
      return { ...data, version: saved.version }
    },

    async update(segment, ifVersion): Promise<Segment> {
      const data = dataOf(segment)
      const previous = await get(segment.id)
      const renamed =
        previous !== null && normalizeSegmentName(previous.name) !== normalizeSegmentName(segment.name)
      if (renamed) await claimName(segment)
      const saved = await store.put({ ...keys.segment(segment.id), data }, { ifVersion })
      if (renamed) await releaseName(previous.name, segment.id)
      return { ...data, version: saved.version }
    },

    async remove(id, ifVersion): Promise<void> {
      const previous = await get(id)
      const key = keys.segment(id)
      await store.delete(key.pk, key.sk, { ifVersion })
      if (previous !== null) await releaseName(previous.name, id)
    },
  }
}
