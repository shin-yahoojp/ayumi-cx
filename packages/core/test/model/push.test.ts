import { describe, expect, it } from 'vitest'
import {
  pushApprovalSchema,
  pushCampaignInputSchema,
  pushCampaignSchema,
  pushCampaignSummarySchema,
  pushContentSchema,
  pushCountersSchema,
  pushDefinitionSchema,
  pushDeviceRequestSchema,
  pushFailureReasonSchema,
  pushReportSchema,
  pushStatusSchema,
  pushTestRequestSchema,
  pushTestSchema,
} from '../../src/model/index.js'
import {
  HASH,
  OPERATOR_ID,
  SEGMENT_ID,
  TIME,
  ULID,
  VISITOR_ID,
  accepts,
  rejects,
  rejectsUnknownKey,
  without,
} from './helpers.js'

const PUSH_ID = `psh_${ULID}`
const TEST_ID = `tst_${ULID}`
const TOKEN = `fExample-token_1:APA91b${'Q'.repeat(140)}`

const definition = {
  platforms: ['ios', 'android'],
  audience: 'all',
  segments: { include: [SEGMENT_ID], includeMode: 'any', exclude: [] },
  content: { title: 'Spring sale', body: 'Up to half off.', link: 'https://shop.example.com/' },
  sendAt: null,
  frequency: { maxMessages: 1, windowHours: 24 },
}

const counters = {
  examined: 10,
  matched: 8,
  capped: 1,
  sent: 6,
  failed: 1,
  removed: 0,
  unknown: 0,
  opened: 2,
}

const campaign = {
  id: PUSH_ID,
  name: 'Spring push',
  status: 'scheduled',
  definition,
  definitionHash: HASH,
  approved: {
    definition,
    segments: { [SEGMENT_ID]: { kind: 'group', op: 'and', children: [] } },
    definitionHash: HASH,
    publishedAt: TIME,
    publishedBy: OPERATOR_ID,
  },
  editors: [],
  send: { dueAt: TIME },
  createdAt: TIME,
  updatedAt: TIME,
  createdBy: OPERATOR_ID,
  updatedBy: OPERATOR_ID,
  version: 3,
}

describe('pushDeviceRequestSchema', () => {
  const request = { clientKey: 'ck_ios_x', visitorId: VISITOR_ID, platform: 'ios', token: TOKEN }

  it('accepts a registration and a removal', () => {
    accepts(pushDeviceRequestSchema, request)
    accepts(pushDeviceRequestSchema, { ...request, token: null })
  })

  it('refuses the web, tokens outside the pattern and a missing field', () => {
    rejects(pushDeviceRequestSchema, { ...request, platform: 'web' })
    for (const token of ['a'.repeat(31), 'a'.repeat(4097), `${'a'.repeat(40)}/`, 42]) {
      rejects(pushDeviceRequestSchema, { ...request, token })
    }
    for (const key of Object.keys(request)) rejects(pushDeviceRequestSchema, without(request, key))
    rejects(pushDeviceRequestSchema, { ...request, visitorId: 'x' })
  })
})

describe('pushDefinitionSchema', () => {
  it('accepts the definition of the specification', () => {
    rejectsUnknownKey(pushDefinitionSchema, definition)
    accepts(pushDefinitionSchema, { ...definition, sendAt: TIME })
  })

  it.each([
    ['no platform', { platforms: [] }],
    ['the web', { platforms: ['web'] }],
    ['a repeated platform', { platforms: ['ios', 'ios'] }],
    ['an unknown audience', { audience: 'everyone' }],
    [
      'a repeated segment',
      { segments: { include: [SEGMENT_ID, SEGMENT_ID], includeMode: 'any', exclude: [] } },
    ],
    [
      '11 segments',
      {
        segments: {
          include: Array.from(
            { length: 11 },
            (_, i) => `seg_${ULID.slice(0, -2)}${String(i).padStart(2, '0')}`,
          ),
          includeMode: 'any',
          exclude: [],
        },
      },
    ],
    ['zero messages', { frequency: { maxMessages: 0, windowHours: 24 } }],
    ['21 messages', { frequency: { maxMessages: 21, windowHours: 24 } }],
    ['169 hours', { frequency: { maxMessages: 1, windowHours: 169 } }],
    ['a sendAt that is not a timestamp', { sendAt: 'tomorrow' }],
  ])('refuses %s', (_name, overrides) => {
    rejects(pushDefinitionSchema, { ...definition, ...overrides })
  })

  it('bounds the raw content', () => {
    rejectsUnknownKey(pushContentSchema, definition.content)
    rejects(pushContentSchema, { ...definition.content, title: 'a'.repeat(321) })
    rejects(pushContentSchema, { ...definition.content, link: 'a'.repeat(2049) })
  })
})

describe('the push campaign', () => {
  it('accepts a stored push campaign and refuses unknown keys', () => {
    rejectsUnknownKey(pushCampaignSchema, campaign)
    rejects(pushCampaignSchema, { ...campaign, id: `cmp_${ULID}` })
    rejects(pushCampaignSchema, { ...campaign, status: 'live' })
    rejectsUnknownKey(pushApprovalSchema, campaign.approved)
    rejects(pushApprovalSchema, { ...campaign.approved, segments: { __proto__: null, constructor: {} } })
  })

  it('accepts the input, the summary and the failure reasons', () => {
    rejectsUnknownKey(pushCampaignInputSchema, { name: 'Spring', definition, version: 1 })
    rejectsUnknownKey(pushCampaignSummarySchema, {
      id: PUSH_ID,
      name: 'Spring',
      status: 'sent',
      platforms: ['ios'],
      dueAt: TIME,
      sentCount: 6,
      openedCount: 2,
      updatedAt: TIME,
      updatedBy: OPERATOR_ID,
      version: 4,
    })
    for (const reason of ['not_configured', 'not_authorized', 'invalid_message', 'too_late']) {
      accepts(pushFailureReasonSchema, reason)
    }
    rejects(pushFailureReasonSchema, 'other')
  })
})

describe('reports, status and test sends', () => {
  it('accepts a report with partial platforms and refuses more than 31 days', () => {
    rejectsUnknownKey(pushCountersSchema, counters)
    const report = {
      pushCampaignId: PUSH_ID,
      name: 'Spring',
      status: 'sent',
      platforms: { ios: counters },
      totals: counters,
      openRate: null,
      dailyOpens: [{ day: '20261201', opened: 2 }],
    }
    rejectsUnknownKey(pushReportSchema, report)
    rejects(pushReportSchema, { ...report, platforms: { web: counters } })
    const days = Array.from({ length: 32 }, () => ({ day: '20261201', opened: 0 }))
    rejects(pushReportSchema, { ...report, dailyOpens: days })
  })

  it('accepts the status and the test send', () => {
    rejectsUnknownKey(pushStatusSchema, {
      devices: { ios: 1, android: 2 },
      today: { day: '20261201', examined: 3, limit: 50_000 },
      heartbeatAt: TIME,
    })
    const test = {
      id: TEST_ID,
      pushCampaignId: PUSH_ID,
      platform: 'android',
      status: 'queued',
      requestedAt: TIME,
      requestedBy: OPERATOR_ID,
    }
    rejectsUnknownKey(pushTestSchema, test)
    rejects(pushTestSchema, { ...test, status: 'failed' })
    rejectsUnknownKey(pushTestRequestSchema, { visitorId: VISITOR_ID })
    rejects(pushTestRequestSchema, { visitorId: '' })
    expect(pushTestSchema.safeParse({ ...test, id: PUSH_ID }).success).toBe(false)
  })
})
