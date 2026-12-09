import {
  PUSH_DEFAULT_FREQUENCY,
  pushCampaignSchema,
  pushCampaignSummaryPageSchema,
  pushReportSchema,
  pushStatusSchema,
  pushTestListSchema,
  pushTestSchema,
  type PushCampaign,
  type PushCampaignInput,
  type PushCampaignSummaryPage,
  type PushDefinition,
  type PushReport,
  type PushStatus,
  type PushTest,
} from '@ayumi-cx/core'
import { z } from 'zod'
import { apiPath, pageQuery, type ApiClient } from '../../api/index.js'

export type PushActionName =
  'submit' | 'withdraw' | 'approve' | 'reject' | 'publish' | 'cancel' | 'stop' | 'archive'

export const pushKeys = {
  all: ['push'] as const,
  list: (archived: boolean, cursor: string | null) => ['push', 'list', archived, cursor ?? ''] as const,
  campaign: (id: string) => ['push', 'campaign', id] as const,
  tests: (id: string) => ['push', 'tests', id] as const,
  report: (id: string) => ['push', 'report', id] as const,
  status: ['push', 'status'] as const,
}

const campaignResponseSchema = z.object({ pushCampaign: pushCampaignSchema })
const campaignReadSchema = z.object({
  pushCampaign: pushCampaignSchema,
  registeredDevices: z.object({ ios: z.number(), android: z.number() }),
})
const testResponseSchema = z.object({ test: pushTestSchema })

export type PushCampaignRead = z.infer<typeof campaignReadSchema>

export function emptyDefinition(): PushDefinition {
  return {
    platforms: ['ios', 'android'],
    audience: 'all',
    segments: { include: [], includeMode: 'any', exclude: [] },
    content: { title: '', body: '' },
    sendAt: null,
    frequency: { ...PUSH_DEFAULT_FREQUENCY },
  }
}

export function listPush(
  client: ApiClient,
  archived: boolean,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<PushCampaignSummaryPage> {
  return client.get('/push-campaigns', pushCampaignSummaryPageSchema, {
    query: pageQuery(cursor, undefined, archived ? { status: 'archived' } : {}),
    ...(signal ? { signal } : {}),
  })
}

export function readPush(client: ApiClient, id: string, signal?: AbortSignal): Promise<PushCampaignRead> {
  return client.get(apiPath`/push-campaigns/${id}`, campaignReadSchema, signal ? { signal } : {})
}

export async function createPush(client: ApiClient, input: PushCampaignInput): Promise<PushCampaign> {
  return (await client.post('/push-campaigns', input, campaignResponseSchema)).pushCampaign
}

export async function savePush(
  client: ApiClient,
  id: string,
  input: PushCampaignInput,
): Promise<PushCampaign> {
  return (await client.put(apiPath`/push-campaigns/${id}`, input, campaignResponseSchema)).pushCampaign
}

export async function duplicatePush(client: ApiClient, id: string): Promise<PushCampaign> {
  return (await client.post(apiPath`/push-campaigns/${id}/duplicate`, {}, campaignResponseSchema))
    .pushCampaign
}

export async function actOnPush(
  client: ApiClient,
  campaign: PushCampaign,
  action: PushActionName,
  note?: string,
): Promise<PushCampaign> {
  const body = note === undefined ? { version: campaign.version } : { version: campaign.version, note }
  const path = apiPath`/push-campaigns/${campaign.id}/${action}`
  return (await client.post(path, body, campaignResponseSchema)).pushCampaign
}

export async function sendPushTest(client: ApiClient, id: string, visitorId: string): Promise<PushTest> {
  return (await client.post(apiPath`/push-campaigns/${id}/test`, { visitorId }, testResponseSchema)).test
}

export async function listPushTests(
  client: ApiClient,
  id: string,
  signal?: AbortSignal,
): Promise<PushTest[]> {
  return (
    await client.get(apiPath`/push-campaigns/${id}/tests`, pushTestListSchema, signal ? { signal } : {})
  ).tests
}

export function readPushReport(client: ApiClient, id: string, signal?: AbortSignal): Promise<PushReport> {
  return client.get(apiPath`/analytics/push-campaigns/${id}`, pushReportSchema, signal ? { signal } : {})
}

export function readPushStatus(client: ApiClient, signal?: AbortSignal): Promise<PushStatus> {
  return client.get('/push/status', pushStatusSchema, signal ? { signal } : {})
}
