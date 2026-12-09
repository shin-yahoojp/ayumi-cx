import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import * as access from '../../src/access/index.js'
import * as model from '../../src/model/index.js'
import type {
  ArmCounters,
  CounterDelta,
  Definition,
  LiveCampaign,
  LiveInfo,
  PreparedEvent,
  RuleGroup,
  StoredEvent,
} from '../../src/model/index.js'
import { validDefinition, validLiveInfo, validRule, validStoredEvent } from './fixtures.js'
import { CAMPAIGN_ID, SEGMENT_ID, USER_KEY, VARIANT_ID, VISITOR_ID, accepts } from './helpers.js'

const SPECIFICATION_TYPES = [
  'Scalar',
  'Properties',
  'ProfileInput',
  'ProfileValue',
  'ProfileProperties',
  'Platform',
  'DeviceType',
  'EventType',
  'PageContext',
  'ScreenContext',
  'ClientEvent',
  'Envelope',
  'Profile',
  'EventCounter',
  'ProfileLink',
  'Rule',
  'RuleGroup',
  'Condition',
  'Operand',
  'ValueOperator',
  'NumericOperator',
  'EventSelector',
  'Segment',
  'Campaign',
  'Definition',
  'LiveInfo',
  'RevisionInfo',
  'CampaignWarning',
  'Targeting',
  'LocationRule',
  'Schedule',
  'WeeklyWindow',
  'Trigger',
  'PropertyCondition',
  'Frequency',
  'Variant',
  'Content',
  'Layout',
  'Goal',
  'CampaignState',
  'ContentPolicy',
  'DecideRequest',
  'DecideResponse',
  'Message',
  'WebContent',
  'AppContent',
  'Operator',
  'ApiKeyScope',
  'ApiKey',
  'StoredEvent',
  'ErrorResponse',
  'IngestResult',
  'EventIssue',
  'ServerEventsRequest',
  'Subject',
  'ServerEvent',
  'SegmentMatchRequest',
  'SegmentMatchResponse',
  'SegmentMatch',
  'SessionState',
  'EnvKind',
  'MetaResponse',
  'SsoCallbackRequest',
  'SessionResponse',
  'OperatorSession',
  'Passkey',
  'PasskeyRegistrationRequest',
  'PasskeyCreationOptions',
  'PasskeyRequestOptions',
  'CampaignInput',
  'VariantInput',
  'ActionInput',
  'CampaignWriteResponse',
  'SanitizationReport',
  'Removal',
  'CampaignSummary',
  'LiveSnapshot',
  'ExplainRequest',
  'ExplainResponse',
  'SegmentUsage',
  'EventName',
  'ArmCounters',
  'Rate',
  'OverviewResponse',
  'CampaignReportRow',
  'CampaignReport',
  'ProfileLookupResponse',
  'ProfileExportPage',
  'Cloud',
  'SettingsResponse',
  'InstallationStatus',
  'ImportBundle',
  'ImportResult',
  'AuditEntry',
  'AuditVerification',
  'WebClientManifest',
]

const ENDPOINT_TYPES = [
  'HealthResponse',
  'LoginRequest',
  'LoginResponse',
  'MfaVerifyRequest',
  'MfaVerifyResponse',
  'MfaEnrollResponse',
  'MfaConfirmRequest',
  'MfaConfirmResponse',
  'RecoveryCodesResponse',
  'ReauthRequest',
  'ReauthResponse',
  'PasswordChangeRequest',
  'OperatorSessionsResponse',
  'TokenInspectRequest',
  'TokenInspectResponse',
  'TokenRedeemRequest',
  'TokenRedeemResponse',
  'CampaignListQuery',
  'CampaignSummaryPage',
  'CampaignResponse',
  'CampaignUpdateRequest',
  'RejectRequest',
  'PreviewRequest',
  'PreviewResponse',
  'SegmentPage',
  'SegmentCreateRequest',
  'SegmentUpdateRequest',
  'SegmentResponse',
  'SegmentDetailResponse',
  'SegmentDeleteQuery',
  'EventNamesResponse',
  'DateRangeQuery',
  'PageQuery',
  'CampaignReportRowPage',
  'CampaignReportQuery',
  'FeedWatchResponse',
  'FeedQuery',
  'StoredEventPage',
  'ProfileLookupRequest',
  'ProfileEventsRequest',
  'ProfileExportRequest',
  'ProfileEraseRequest',
  'ProfileEraseResponse',
  'OperatorsResponse',
  'InvitationRequest',
  'InvitationResponse',
  'OperatorPatchRequest',
  'OperatorResponse',
  'ResetCredentialsResponse',
  'ApiKeysResponse',
  'ApiKeyCreateRequest',
  'ApiKeyCreateResponse',
  'AuditEntryPage',
  'AuditLogQuery',
  'AuditVerifyQuery',
  'ExportRequest',
  'ImportQuery',
  'InstallationSnippetOptions',
  'InstallationSnippet',
]

function schemaNameOf(type: string): string {
  return `${type.charAt(0).toLowerCase()}${type.slice(1)}Schema`
}

const exported = model as Record<string, unknown>

describe('the model barrel', () => {
  it.each(SPECIFICATION_TYPES)('exports a schema for the specification type %s', (type) => {
    expect(exported[schemaNameOf(type)]).toBeInstanceOf(z.ZodType)
  })

  it.each(ENDPOINT_TYPES)('exports a schema for the endpoint type %s', (type) => {
    expect(exported[schemaNameOf(type)]).toBeInstanceOf(z.ZodType)
  })

  it('names every exported schema <type>Schema in camel case', () => {
    const schemas = Object.entries(exported).filter(([, value]) => value instanceof z.ZodType)
    expect(schemas.length).toBeGreaterThan(200)
    for (const [name] of schemas) expect(name).toMatch(/^[a-z][A-Za-z0-9]*Schema$/)
  })

  it('exports the shared limits and primitives next to the schemas', () => {
    expect(model.MAX_PUBLIC_EVENTS).toBe(50)
    expect(model.FORBIDDEN_KEYS).toEqual(['__proto__', 'prototype', 'constructor'])
    expect(model.platformSchema).toBeInstanceOf(z.ZodType)
    expect(typeof model.safeRecord).toBe('function')
  })

  it('shares no export name with the access barrel', () => {
    const names = new Set(Object.keys(model))
    expect(Object.keys(access).filter((name) => names.has(name))).toEqual([])
    expect(access.roleSchema).toBeInstanceOf(z.ZodType)
    expect(access.permissionSchema).toBeInstanceOf(z.ZodType)
  })
})

describe('the seam types', () => {
  it('describes one entry of the live set', () => {
    const live: LiveCampaign = {
      campaignId: CAMPAIGN_ID,
      name: 'Spring welcome',
      status: 'in_review',
      live: accepts(model.liveInfoSchema, validLiveInfo()),
      definition: accepts(model.definitionSchema, validDefinition()),
      segments: { [SEGMENT_ID]: accepts(model.ruleGroupSchema, validRule()), seg_missing: null },
      requiredVariables: ['first_name'],
    }
    expect(Object.keys(live)).toHaveLength(7)
    expectTypeOf<LiveCampaign['status']>().toEqualTypeOf<'published' | 'paused' | 'in_review'>()
    expectTypeOf<LiveCampaign['live']>().toEqualTypeOf<LiveInfo>()
    expectTypeOf<LiveCampaign['definition']>().toEqualTypeOf<Definition>()
    expectTypeOf<LiveCampaign['segments']>().toEqualTypeOf<Record<string, RuleGroup | null>>()
    expectTypeOf<LiveCampaign['requiredVariables']>().toEqualTypeOf<string[]>()
  })

  it('describes a prepared event as a stored event without its resolution', () => {
    const stored = accepts(model.storedEventSchema, validStoredEvent())
    const { profileId: _profileId, campaign: _campaign, preview: _preview, ...rest } = stored
    const prepared: PreparedEvent = {
      ...rest,
      ringKey: 'AbCdEfGhIj_-',
      subject: { visitorId: VISITOR_ID },
      link: { userKey: USER_KEY },
      decision: {
        campaignId: CAMPAIGN_ID,
        arm: VARIANT_ID,
        revision: 2,
        issuedAt: 1_796_117_400_000,
        preview: false,
        label: 'primary',
        reason: 'user',
        renderError: 'timeout',
      },
    }
    expect(prepared).not.toHaveProperty('profileId')
    expectTypeOf<PreparedEvent>().not.toHaveProperty('profileId')
    expectTypeOf<PreparedEvent>().not.toHaveProperty('campaign')
    expectTypeOf<PreparedEvent>().not.toHaveProperty('preview')
    expectTypeOf<PreparedEvent['subject']>().toEqualTypeOf<{ visitorId: string } | { userKey: string }>()
    expectTypeOf<PreparedEvent['id']>().toEqualTypeOf<StoredEvent['id']>()
    expectTypeOf<PreparedEvent['properties']>().toEqualTypeOf<StoredEvent['properties']>()
    expectTypeOf<NonNullable<PreparedEvent['decision']>['issuedAt']>().toEqualTypeOf<number>()
    expectTypeOf<NonNullable<PreparedEvent['link']>>().toEqualTypeOf<{ userKey: string }>()
  })

  it('describes the two kinds of counter delta', () => {
    const deltas: CounterDelta[] = [
      { kind: 'daily', day: '20261201', fields: { 'e:page_view': 1, activeProfiles: 1 } },
      {
        kind: 'campaign',
        campaignId: CAMPAIGN_ID,
        revision: 2,
        arm: 'holdout',
        day: '20261201',
        fields: { exposures: 1 },
      },
    ]
    expect(deltas.map((delta) => delta.kind)).toEqual(['daily', 'campaign'])
    expectTypeOf<Extract<CounterDelta, { kind: 'campaign' }>['fields']>().toEqualTypeOf<
      Partial<ArmCounters>
    >()
    expectTypeOf<Extract<CounterDelta, { kind: 'daily' }>['fields']>().toEqualTypeOf<Record<string, number>>()
  })
})
