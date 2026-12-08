import type { AuditEntry, Campaign, ErrorResponse, SanitizationReport, Segment } from '@ayumi-cx/core'
import { expect } from 'vitest'
import { campaignInput, readJson, segmentInput } from '../support/campaigns.js'
import type { DefinitionInputOverrides, TestOperator } from '../support/campaigns.js'
import { createTestApplication } from '../support/index.js'
import type { CredentialRequests, TestApplication } from '../support/index.js'

export interface WriteResponse {
  campaign: Campaign
  sanitization: SanitizationReport[]
}

export async function setup(approval: 'required' | 'off' = 'required'): Promise<TestApplication> {
  return createTestApplication({ environment: { AYUMI_PUBLISH_APPROVAL: approval } })
}

export async function createDraft(
  operator: TestOperator | CredentialRequests,
  definition: DefinitionInputOverrides = {},
  name = 'Spring welcome',
): Promise<Campaign> {
  const http = 'http' in operator ? operator.http : operator
  const response = await http.post('/v1/admin/campaigns', campaignInput({ name, definition }))
  if (response.status !== 201)
    throw new Error(`create answered ${String(response.status)}: ${await response.text()}`)
  return (await readJson<WriteResponse>(response)).campaign
}

export async function act(
  operator: TestOperator,
  campaign: Pick<Campaign, 'id' | 'version'>,
  action: string,
  extra: Record<string, unknown> = {},
): Promise<Response> {
  return operator.http.post(`/v1/admin/campaigns/${campaign.id}/${action}`, {
    version: campaign.version,
    ...extra,
  })
}

export async function actOk(
  operator: TestOperator,
  campaign: Pick<Campaign, 'id' | 'version'>,
  action: string,
  extra: Record<string, unknown> = {},
): Promise<Campaign> {
  const response = await act(operator, campaign, action, extra)
  if (response.status !== 200) {
    throw new Error(`${action} answered ${String(response.status)}: ${await response.text()}`)
  }
  return (await readJson<{ campaign: Campaign }>(response)).campaign
}

export async function errorCode(response: Response): Promise<string> {
  return (await readJson<ErrorResponse>(response)).error.code
}

export async function expectError(response: Response, status: number, code: string): Promise<ErrorResponse> {
  const body = await readJson<ErrorResponse>(response)
  expect({ status: response.status, code: body.error.code }).toEqual({ status, code })
  return body
}

export async function update(
  operator: TestOperator,
  campaign: Campaign,
  changes: Partial<Pick<Campaign, 'name' | 'description' | 'definition'>> = {},
): Promise<Response> {
  return operator.http.put(`/v1/admin/campaigns/${campaign.id}`, {
    name: changes.name ?? campaign.name,
    ...(changes.description === undefined ? {} : { description: changes.description }),
    definition: changes.definition ?? campaign.definition,
    version: campaign.version,
  })
}

export async function createSegment(
  operator: TestOperator,
  input: { name: string; rule: Segment['rule']; description?: string } = segmentInput(),
): Promise<Segment> {
  const response = await operator.http.post('/v1/admin/segments', input)
  if (response.status !== 201)
    throw new Error(`segment create answered ${String(response.status)}: ${await response.text()}`)
  return (await readJson<{ segment: Segment }>(response)).segment
}

export async function auditEntries(test: TestApplication): Promise<AuditEntry[]> {
  const page = await test.deps.auditLog.list({}, { limit: 100 })
  return [...page.items].reverse()
}

export async function auditActions(test: TestApplication): Promise<string[]> {
  return (await auditEntries(test)).map((entry) => `${entry.action}:${entry.outcome}`)
}

export async function liveCampaignIds(test: TestApplication): Promise<string[]> {
  return (await test.deps.liveSet.get()).campaigns
    .filter((campaign) => campaign.status === 'published')
    .map((campaign) => campaign.campaignId)
}
