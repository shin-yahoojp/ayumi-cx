import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { z } from 'zod'
import * as core from '../src/index.js'
import * as nodeEntry from '../src/node/index.js'

const PACKAGE = fileURLToPath(new URL('../', import.meta.url))
const SRC = new URL('../src/', import.meta.url)
const DIST = resolve(PACKAGE, 'dist')
const SPEC = readFileSync(new URL('../../../SPEC.md', import.meta.url), 'utf8').split('\n')

const FUNCTIONS = [
  'canonicalJson',
  'fnv1a32',
  'formatTimestamp',
  'parseTimestamp',
  'dayKey',
  'ulid',
  'truncateUnits',
  'constantTimeEqual',
  'validateEventName',
  'validateProperties',
  'validateUserId',
  'validateScreenName',
  'truncateTitle',
  'cleanUrl',
  'cleanReferrer',
  'redactPath',
  'redactText',
  'isPiiKey',
  'userKey',
  'hashedValue',
  'deriveKeys',
  'deriveTokenKey',
  'signDecisionToken',
  'verifyDecisionToken',
  'signPushOpenToken',
  'verifyPushOpenToken',
  'sealPushToken',
  'openPushToken',
  'pushReceiptHash',
  'createIdentityProof',
  'verifyIdentityProof',
  'sealHandle',
  'openHandle',
  'auditHash',
  'evaluateRule',
  'globMatch',
  'matchTargeting',
  'inSchedule',
  'evaluateTriggerConditions',
  'referencedEventKeys',
  'assignArm',
  'checkFrequency',
  'experimentSignature',
  'definitionHash',
  'validateDefinition',
  'campaignTransition',
  'prepareEvents',
  'applyEvents',
  'mergeProfiles',
  'ringKey',
  'exportRows',
  'splitExportRows',
  'exportFileLine',
  'exportSubjectKey',
  'decide',
  'sanitizeContent',
  'findTemplateProblems',
  'requiredVariables',
  'hasRelativeLinks',
  'compileContent',
  'renderWebContent',
  'renderAppContent',
  'renderPreviewDocument',
  'renderSystemMessage',
  'inspectImage',
  'imageFileName',
  'imagePath',
  'imageIdsIn',
  'validateBridgeMessage',
  'contentPolicyHash',
  'installationSnippet',
  'pushContentProblems',
  'pushDefinitionHash',
  'pushTransition',
  'pushAudienceMatches',
  'frequencyCapped',
  'pushTokenValid',
  'pushOpenData',
  'pushRefreshDue',
  'localTimeToInstant',
  'pushSnippet',
  'wilsonInterval',
  'twoProportionTest',
  'buildCampaignReport',
  'csvCell',
  'toCsv',
  'permissionsOf',
  'canManageOperator',
  'validatePassword',
  'generateTotpSecret',
  'totpCode',
  'verifyTotp',
] as const

const CONSTANTS = [
  'BRIDGE_SCRIPT',
  'BRIDGE_SCRIPT_HASH',
  'SANITIZER_POLICY_VERSION',
  'ROLES',
  'PERMISSIONS',
] as const

const NODE_FUNCTIONS = ['hashPassword', 'verifyPassword'] as const

const SPEC_TYPES = [
  'Scalar',
  'Properties',
  'ProfileInput',
  'ProfileValue',
  'ProfileProperties',
  'Platform',
  'Client',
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
  'BridgeMessage',
  'DecideRequest',
  'DecideResponse',
  'Message',
  'WebContent',
  'AppContent',
  'Role',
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
  'LiveCampaign',
  'ImageType',
  'Image',
  'ImageUpload',
  'ImageList',
  'PushDeviceRequest',
  'PushCampaign',
  'PushDefinition',
  'PushContent',
  'PushApproval',
  'PushFailureReason',
  'PushCounters',
  'PushReport',
  'PushCampaignInput',
  'PushCampaignSummary',
  'PushStatus',
  'PushTest',
  'ExportStatus',
] as const

const TYPES_WITHOUT_SCHEMA = [
  'PreparedEvent',
  'CounterDelta',
  'GateStep',
  'StoredDocument',
  'DocumentStore',
  'ObjectMetadata',
  'ObjectStore',
]

const RUNTIME_DEPENDENCIES = ['zod', 'parse5']

const DIRECTORIES = [
  'model',
  'access',
  'conventions',
  'validation',
  'privacy',
  'crypto',
  'credentials',
  'install',
  'content',
  'images',
  'rules',
  'campaigns',
  'stats',
  'profiles',
  'decision',
  'export',
]

function appendixRows(): string[] {
  const start = SPEC.findIndex((line) => line.startsWith('## Appendix A'))
  const end = SPEC.findIndex((line, index) => index > start && line.startsWith('The shapes at the seam'))
  return SPEC.slice(start, end)
}

function appendixNames(rows: readonly string[]): { functions: string[]; constants: string[] } {
  const called = new Set<string>()
  const bare = new Set<string>()
  for (const row of rows) {
    if (row.includes('**Schemas and types**')) continue
    const named = row.replace(/ \((?:[^()`]|`[^`]*`)*\)/g, '')
    for (const match of named.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)(\([^`]*\))?`/g)) {
      const name = match[1] ?? ''
      if (match[2] === undefined) bare.add(name)
      else called.add(name)
    }
  }
  return {
    functions: [...called].sort(),
    constants: [...bare].filter((name) => !called.has(name)).sort(),
  }
}

function specTypeNames(): string[] {
  const names: string[] = []
  let inTypeScript = false
  for (const line of SPEC) {
    if (line.startsWith('```')) {
      inTypeScript = line.startsWith('```ts')
      continue
    }
    if (!inTypeScript) continue
    const match = /^(?:type|interface) ([A-Z][A-Za-z0-9]*)/.exec(line)
    if (match?.[1] !== undefined) names.push(match[1])
  }
  return names
}

function lowerFirst(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1)
}

function sourceFiles(directory: URL): URL[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const url = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, directory)
    if (entry.isDirectory()) return entry.name === 'node' ? [] : sourceFiles(url)
    return entry.name.endsWith('.ts') ? [url] : []
  })
}

function specifiersOf(file: string): string[] {
  const text = readFileSync(file, 'utf8')
  const found: string[] = []
  const patterns = [
    /(?:^|[\s;])(?:import|export)\s[^'"]*?\sfrom\s*['"]([^'"]+)['"]/g,
    /(?:^|[\s;])import\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) found.push(match[1] ?? '')
  }
  return found
}

function walkImports(entry: string): { files: string[]; external: string[] } {
  const files = new Set<string>()
  const external = new Set<string>()
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.pop() ?? ''
    if (files.has(file)) continue
    files.add(file)
    for (const specifier of specifiersOf(file)) {
      if (!specifier.startsWith('.')) external.add(specifier)
      else queue.push(resolve(dirname(file), specifier))
    }
  }
  return { files: [...files].sort(), external: [...external].sort() }
}

describe('Appendix A: names and kinds', () => {
  const exported = core as Record<string, unknown>
  const nodeExported = nodeEntry as Record<string, unknown>

  it('lists exactly the names of the table in the specification', () => {
    const table = appendixNames(appendixRows())
    expect(table.functions).toEqual([...FUNCTIONS, ...NODE_FUNCTIONS].sort())
    expect(table.constants).toEqual([...CONSTANTS].sort())
  })

  it('derives exactly the keys that the row of deriveKeys names', async () => {
    const row = appendixRows().find((line) => line.includes('`deriveKeys('))
    const fields = /in the fields ([^)]*)\)/.exec(row ?? '')?.[1] ?? ''
    const named = [...fields.matchAll(/`([A-Za-z]+)`/g)].map((match) => match[1])
    const keys = await core.deriveKeys('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', 'prod')
    expect(named).toContain('auditTarget')
    expect(Object.keys(keys).sort()).toEqual(named.sort())
  })

  it.each(FUNCTIONS)('exports the function %s from the root entry', (name) => {
    expect(Object.hasOwn(exported, name)).toBe(true)
    expect(typeof exported[name]).toBe('function')
  })

  it.each(NODE_FUNCTIONS)('exports the function %s from the node entry only', (name) => {
    expect(typeof nodeExported[name]).toBe('function')
    expect(name in exported).toBe(false)
  })

  it('exports the constants with their kinds', () => {
    expect(typeof core.BRIDGE_SCRIPT).toBe('string')
    expect(core.BRIDGE_SCRIPT.length).toBeGreaterThan(100)
    expect(core.BRIDGE_SCRIPT_HASH).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/)
    expect(Number.isInteger(core.SANITIZER_POLICY_VERSION)).toBe(true)
    expect(core.SANITIZER_POLICY_VERSION).toBeGreaterThanOrEqual(1)
    expect(core.ROLES).toEqual(['viewer', 'analyst', 'editor', 'publisher', 'admin', 'owner'])
    expect(Array.isArray(core.PERMISSIONS)).toBe(true)
    expect(core.PERMISSIONS).toContain('campaign:approve')
    for (const name of CONSTANTS) expect(typeof exported[name]).not.toBe('function')
  })

  it('keeps everything that needs Node.js out of the root entry', () => {
    for (const name of Object.keys(nodeExported)) expect(name in exported, name).toBe(false)
  })

  it('names every re-exported directory once', () => {
    const text = readFileSync(new URL('index.ts', SRC), 'utf8')
    const directories = [...text.matchAll(/export \* from '\.\/([a-z]+)\/index\.js'/g)].map(
      (match) => match[1],
    )
    expect(directories).toEqual(DIRECTORIES)
    expect(text.trim().split('\n')).toHaveLength(DIRECTORIES.length)
  })
})

describe('Appendix A: one schema per type of the specification', () => {
  const exported = core as Record<string, unknown>

  it('covers every type that the specification declares', () => {
    const declared = specTypeNames()
    expect(declared.length).toBeGreaterThan(90)
    expect([...new Set(declared)].sort()).toEqual([...SPEC_TYPES, ...TYPES_WITHOUT_SCHEMA].sort())
  })

  it.each(SPEC_TYPES)('exports a schema for %s', (name) => {
    const schema = exported[`${lowerFirst(name)}Schema`] as { safeParse?: unknown } | undefined
    expect(typeof schema?.safeParse).toBe('function')
  })

  it('exports each type under its own name, equal to what its schema produces', () => {
    expectTypeOf<z.output<typeof core.scalarSchema>>().toEqualTypeOf<core.Scalar>()
    expectTypeOf<z.output<typeof core.propertiesSchema>>().toEqualTypeOf<core.Properties>()
    expectTypeOf<z.output<typeof core.profileInputSchema>>().toEqualTypeOf<core.ProfileInput>()
    expectTypeOf<z.output<typeof core.profileValueSchema>>().toEqualTypeOf<core.ProfileValue>()
    expectTypeOf<z.output<typeof core.profilePropertiesSchema>>().toEqualTypeOf<core.ProfileProperties>()
    expectTypeOf<z.output<typeof core.platformSchema>>().toEqualTypeOf<core.Platform>()
    expectTypeOf<z.output<typeof core.clientSchema>>().toEqualTypeOf<core.Client>()
    expectTypeOf<z.output<typeof core.deviceTypeSchema>>().toEqualTypeOf<core.DeviceType>()
    expectTypeOf<z.output<typeof core.eventTypeSchema>>().toEqualTypeOf<core.EventType>()
    expectTypeOf<z.output<typeof core.pageContextSchema>>().toEqualTypeOf<core.PageContext>()
    expectTypeOf<z.output<typeof core.screenContextSchema>>().toEqualTypeOf<core.ScreenContext>()
    expectTypeOf<z.output<typeof core.clientEventSchema>>().toEqualTypeOf<core.ClientEvent>()
    expectTypeOf<z.output<typeof core.envelopeSchema>>().toEqualTypeOf<core.Envelope>()
    expectTypeOf<z.output<typeof core.profileSchema>>().toEqualTypeOf<core.Profile>()
    expectTypeOf<z.output<typeof core.eventCounterSchema>>().toEqualTypeOf<core.EventCounter>()
    expectTypeOf<z.output<typeof core.profileLinkSchema>>().toEqualTypeOf<core.ProfileLink>()
    expectTypeOf<z.output<typeof core.ruleSchema>>().toEqualTypeOf<core.Rule>()
    expectTypeOf<z.output<typeof core.ruleGroupSchema>>().toEqualTypeOf<core.RuleGroup>()
    expectTypeOf<z.output<typeof core.conditionSchema>>().toEqualTypeOf<core.Condition>()
    expectTypeOf<z.output<typeof core.operandSchema>>().toEqualTypeOf<core.Operand>()
    expectTypeOf<z.output<typeof core.valueOperatorSchema>>().toEqualTypeOf<core.ValueOperator>()
    expectTypeOf<z.output<typeof core.numericOperatorSchema>>().toEqualTypeOf<core.NumericOperator>()
    expectTypeOf<z.output<typeof core.eventSelectorSchema>>().toEqualTypeOf<core.EventSelector>()
    expectTypeOf<z.output<typeof core.segmentSchema>>().toEqualTypeOf<core.Segment>()
    expectTypeOf<z.output<typeof core.campaignSchema>>().toEqualTypeOf<core.Campaign>()
    expectTypeOf<z.output<typeof core.definitionSchema>>().toEqualTypeOf<core.Definition>()
    expectTypeOf<z.output<typeof core.liveInfoSchema>>().toEqualTypeOf<core.LiveInfo>()
    expectTypeOf<z.output<typeof core.revisionInfoSchema>>().toEqualTypeOf<core.RevisionInfo>()
    expectTypeOf<z.output<typeof core.campaignWarningSchema>>().toEqualTypeOf<core.CampaignWarning>()
    expectTypeOf<z.output<typeof core.targetingSchema>>().toEqualTypeOf<core.Targeting>()
    expectTypeOf<z.output<typeof core.locationRuleSchema>>().toEqualTypeOf<core.LocationRule>()
    expectTypeOf<z.output<typeof core.scheduleSchema>>().toEqualTypeOf<core.Schedule>()
    expectTypeOf<z.output<typeof core.weeklyWindowSchema>>().toEqualTypeOf<core.WeeklyWindow>()
    expectTypeOf<z.output<typeof core.triggerSchema>>().toEqualTypeOf<core.Trigger>()
    expectTypeOf<z.output<typeof core.propertyConditionSchema>>().toEqualTypeOf<core.PropertyCondition>()
    expectTypeOf<z.output<typeof core.frequencySchema>>().toEqualTypeOf<core.Frequency>()
    expectTypeOf<z.output<typeof core.variantSchema>>().toEqualTypeOf<core.Variant>()
    expectTypeOf<z.output<typeof core.contentSchema>>().toEqualTypeOf<core.Content>()
    expectTypeOf<z.output<typeof core.layoutSchema>>().toEqualTypeOf<core.Layout>()
    expectTypeOf<z.output<typeof core.goalSchema>>().toEqualTypeOf<core.Goal>()
    expectTypeOf<z.output<typeof core.campaignStateSchema>>().toEqualTypeOf<core.CampaignState>()
    expectTypeOf<z.output<typeof core.contentPolicySchema>>().toEqualTypeOf<core.ContentPolicy>()
    expectTypeOf<z.output<typeof core.bridgeMessageSchema>>().toEqualTypeOf<core.BridgeMessage>()
    expectTypeOf<z.output<typeof core.decideRequestSchema>>().toEqualTypeOf<core.DecideRequest>()
    expectTypeOf<z.output<typeof core.decideResponseSchema>>().toEqualTypeOf<core.DecideResponse>()
    expectTypeOf<z.output<typeof core.messageSchema>>().toEqualTypeOf<core.Message>()
    expectTypeOf<z.output<typeof core.webContentSchema>>().toEqualTypeOf<core.WebContent>()
    expectTypeOf<z.output<typeof core.appContentSchema>>().toEqualTypeOf<core.AppContent>()
    expectTypeOf<z.output<typeof core.roleSchema>>().toEqualTypeOf<core.Role>()
    expectTypeOf<z.output<typeof core.operatorSchema>>().toEqualTypeOf<core.Operator>()
    expectTypeOf<z.output<typeof core.apiKeyScopeSchema>>().toEqualTypeOf<core.ApiKeyScope>()
    expectTypeOf<z.output<typeof core.apiKeySchema>>().toEqualTypeOf<core.ApiKey>()
    expectTypeOf<z.output<typeof core.storedEventSchema>>().toEqualTypeOf<core.StoredEvent>()
    expectTypeOf<z.output<typeof core.errorResponseSchema>>().toEqualTypeOf<core.ErrorResponse>()
    expectTypeOf<z.output<typeof core.ingestResultSchema>>().toEqualTypeOf<core.IngestResult>()
    expectTypeOf<z.output<typeof core.eventIssueSchema>>().toEqualTypeOf<core.EventIssue>()
    expectTypeOf<z.output<typeof core.serverEventsRequestSchema>>().toEqualTypeOf<core.ServerEventsRequest>()
    expectTypeOf<z.output<typeof core.subjectSchema>>().toEqualTypeOf<core.Subject>()
    expectTypeOf<z.output<typeof core.serverEventSchema>>().toEqualTypeOf<core.ServerEvent>()
    expectTypeOf<z.output<typeof core.segmentMatchRequestSchema>>().toEqualTypeOf<core.SegmentMatchRequest>()
    expectTypeOf<
      z.output<typeof core.segmentMatchResponseSchema>
    >().toEqualTypeOf<core.SegmentMatchResponse>()
    expectTypeOf<z.output<typeof core.segmentMatchSchema>>().toEqualTypeOf<core.SegmentMatch>()
    expectTypeOf<z.output<typeof core.sessionStateSchema>>().toEqualTypeOf<core.SessionState>()
    expectTypeOf<z.output<typeof core.envKindSchema>>().toEqualTypeOf<core.EnvKind>()
    expectTypeOf<z.output<typeof core.metaResponseSchema>>().toEqualTypeOf<core.MetaResponse>()
    expectTypeOf<z.output<typeof core.ssoCallbackRequestSchema>>().toEqualTypeOf<core.SsoCallbackRequest>()
    expectTypeOf<z.output<typeof core.sessionResponseSchema>>().toEqualTypeOf<core.SessionResponse>()
    expectTypeOf<z.output<typeof core.operatorSessionSchema>>().toEqualTypeOf<core.OperatorSession>()
    expectTypeOf<z.output<typeof core.passkeySchema>>().toEqualTypeOf<core.Passkey>()
    expectTypeOf<
      z.output<typeof core.passkeyRegistrationRequestSchema>
    >().toEqualTypeOf<core.PasskeyRegistrationRequest>()
    expectTypeOf<
      z.output<typeof core.passkeyCreationOptionsSchema>
    >().toEqualTypeOf<core.PasskeyCreationOptions>()
    expectTypeOf<
      z.output<typeof core.passkeyRequestOptionsSchema>
    >().toEqualTypeOf<core.PasskeyRequestOptions>()
    expectTypeOf<z.output<typeof core.campaignInputSchema>>().toEqualTypeOf<core.CampaignInput>()
    expectTypeOf<z.output<typeof core.variantInputSchema>>().toEqualTypeOf<core.VariantInput>()
    expectTypeOf<z.output<typeof core.actionInputSchema>>().toEqualTypeOf<core.ActionInput>()
    expectTypeOf<
      z.output<typeof core.campaignWriteResponseSchema>
    >().toEqualTypeOf<core.CampaignWriteResponse>()
    expectTypeOf<z.output<typeof core.sanitizationReportSchema>>().toEqualTypeOf<core.SanitizationReport>()
    expectTypeOf<z.output<typeof core.removalSchema>>().toEqualTypeOf<core.Removal>()
    expectTypeOf<z.output<typeof core.campaignSummarySchema>>().toEqualTypeOf<core.CampaignSummary>()
    expectTypeOf<z.output<typeof core.liveSnapshotSchema>>().toEqualTypeOf<core.LiveSnapshot>()
    expectTypeOf<z.output<typeof core.explainRequestSchema>>().toEqualTypeOf<core.ExplainRequest>()
    expectTypeOf<z.output<typeof core.explainResponseSchema>>().toEqualTypeOf<core.ExplainResponse>()
    expectTypeOf<z.output<typeof core.segmentUsageSchema>>().toEqualTypeOf<core.SegmentUsage>()
    expectTypeOf<z.output<typeof core.eventNameSchema>>().toEqualTypeOf<core.EventName>()
    expectTypeOf<z.output<typeof core.armCountersSchema>>().toEqualTypeOf<core.ArmCounters>()
    expectTypeOf<z.output<typeof core.rateSchema>>().toEqualTypeOf<core.Rate>()
    expectTypeOf<z.output<typeof core.overviewResponseSchema>>().toEqualTypeOf<core.OverviewResponse>()
    expectTypeOf<z.output<typeof core.campaignReportRowSchema>>().toEqualTypeOf<core.CampaignReportRow>()
    expectTypeOf<z.output<typeof core.campaignReportSchema>>().toEqualTypeOf<core.CampaignReport>()
    expectTypeOf<
      z.output<typeof core.profileLookupResponseSchema>
    >().toEqualTypeOf<core.ProfileLookupResponse>()
    expectTypeOf<z.output<typeof core.profileExportPageSchema>>().toEqualTypeOf<core.ProfileExportPage>()
    expectTypeOf<z.output<typeof core.cloudSchema>>().toEqualTypeOf<core.Cloud>()
    expectTypeOf<z.output<typeof core.imageTypeSchema>>().toEqualTypeOf<core.ImageType>()
    expectTypeOf<z.output<typeof core.imageSchema>>().toEqualTypeOf<core.Image>()
    expectTypeOf<z.output<typeof core.imageUploadSchema>>().toEqualTypeOf<core.ImageUpload>()
    expectTypeOf<z.output<typeof core.imageListSchema>>().toEqualTypeOf<core.ImageList>()
    expectTypeOf<z.output<typeof core.settingsResponseSchema>>().toEqualTypeOf<core.SettingsResponse>()
    expectTypeOf<z.output<typeof core.installationStatusSchema>>().toEqualTypeOf<core.InstallationStatus>()
    expectTypeOf<z.output<typeof core.importBundleSchema>>().toEqualTypeOf<core.ImportBundle>()
    expectTypeOf<z.output<typeof core.importResultSchema>>().toEqualTypeOf<core.ImportResult>()
    expectTypeOf<z.output<typeof core.auditEntrySchema>>().toEqualTypeOf<core.AuditEntry>()
    expectTypeOf<z.output<typeof core.auditVerificationSchema>>().toEqualTypeOf<core.AuditVerification>()
    expectTypeOf<z.output<typeof core.liveCampaignSchema>>().toEqualTypeOf<core.LiveCampaign>()
  })

  it('exports the seam types that have no schema', () => {
    expectTypeOf<core.PreparedEvent>().not.toBeAny()
    expectTypeOf<core.CounterDelta>().not.toBeAny()
  })
})

type SpecLiveCampaign = {
  campaignId: string
  name: string
  status: 'published' | 'paused' | 'in_review'
  live: core.LiveInfo
  definition: core.Definition
  segments: Record<string, core.RuleGroup | null>
  requiredVariables: string[]
}

type SpecPreparedEvent = Omit<core.StoredEvent, 'profileId' | 'campaign' | 'preview' | 'push'> & {
  ringKey: string
  subject: { visitorId: string } | { userKey: string }
  link?: { userKey: string }
  decision?: {
    campaignId: string
    arm: string
    revision: number
    issuedAt: number
    preview: boolean
    label?: string
    reason?: 'user' | 'navigation'
    renderError?: string
  }
  pushOpen?: { campaignId: string }
}

type SpecCounterDelta =
  | { kind: 'daily'; day: string; fields: Record<string, number> }
  | {
      kind: 'campaign'
      campaignId: string
      revision: number
      arm: string
      day: string
      fields: Partial<core.ArmCounters>
    }
  | { kind: 'push_open'; pushCampaignId: string; day: string; platform: 'ios' | 'android' }

type SpecApplyContext = {
  profileId: string
  now: number
  timezone: string
  live: readonly core.LiveCampaign[]
  registeredEventNames: ReadonlySet<string>
}

type SpecDecideInput = {
  profile: core.Profile
  live: readonly core.LiveCampaign[]
  platform: core.Platform
  deviceType?: core.DeviceType
  location: core.DecideRequest['location']
  sessionId?: string
  now: number
  timezone: string
  assignKey: CryptoKey
}

type SpecDecideResult = {
  selected: { campaignId: string; revision: number; arm: string; variant: core.Variant | null }[]
  skipped: { campaignId: string; reason: NonNullable<core.ExplainResponse['reason']>; detail?: string }[]
}

function argumentCount(signature: string): number {
  const inner = signature.slice(1, -1).trim()
  if (inner === '') return 0
  let depth = 0
  let count = 1
  for (const character of inner) {
    if (character === '{' || character === '(') depth += 1
    else if (character === '}' || character === ')') depth -= 1
    else if (character === ',' && depth === 0) count += 1
  }
  return count
}

function appendixArities(): Map<string, number> {
  const arities = new Map<string, number>()
  for (const row of appendixRows()) {
    for (const match of row.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)(\([^`]*\))`/g)) {
      arities.set(match[1] ?? '', argumentCount(match[2] ?? '()'))
    }
  }
  return arities
}

describe('Appendix A: shapes at the seam between Core and the API', () => {
  it('declares LiveCampaign, PreparedEvent and CounterDelta as the specification does', () => {
    expectTypeOf<core.LiveCampaign>().toEqualTypeOf<SpecLiveCampaign>()
    expectTypeOf<core.PreparedEvent>().toEqualTypeOf<SpecPreparedEvent>()
    expectTypeOf<core.CounterDelta>().toEqualTypeOf<SpecCounterDelta>()
  })

  it('gives prepareEvents one input and the three lists as its result', () => {
    expectTypeOf(core.prepareEvents).parameters.toEqualTypeOf<[core.PrepareEventsInput]>()
    expectTypeOf(core.prepareEvents).returns.resolves.toEqualTypeOf<{
      prepared: core.PreparedEvent[]
      rejected: core.EventIssue[]
      warnings: core.EventIssue[]
    }>()
  })

  it('gives applyEvents the profile, the prepared events and the context of the specification', () => {
    expectTypeOf(core.applyEvents).parameter(0).toEqualTypeOf<core.Profile | null>()
    expectTypeOf<core.PreparedEvent[]>().toExtend<Parameters<typeof core.applyEvents>[1]>()
    expectTypeOf(core.applyEvents).parameter(2).toEqualTypeOf<SpecApplyContext>()
    expectTypeOf(core.applyEvents).returns.toEqualTypeOf<{
      profile: core.Profile
      stored: core.StoredEvent[]
      deltas: core.CounterDelta[]
      warnings: core.EventIssue[]
    }>()
  })

  it('gives mergeProfiles both profiles and accepts the context of the specification', () => {
    expectTypeOf(core.mergeProfiles).parameter(0).toEqualTypeOf<core.Profile | null>()
    expectTypeOf(core.mergeProfiles).parameter(1).toEqualTypeOf<core.Profile>()
    expectTypeOf<{
      profileId: string
      visitorId: string
      now: number
      live: readonly core.LiveCampaign[]
    }>().toEqualTypeOf<Parameters<typeof core.mergeProfiles>[2]>()
    expectTypeOf<{ profileId: string; visitorId: string; now: number }>().not.toExtend<
      Parameters<typeof core.mergeProfiles>[2]
    >()
    expectTypeOf(core.mergeProfiles).returns.toEqualTypeOf<core.Profile>()
  })

  it('gives decide the input and the result of the specification', () => {
    expectTypeOf<SpecDecideInput>().toExtend<Parameters<typeof core.decide>[0]>()
    expectTypeOf<Parameters<typeof core.decide>[0]>().toExtend<SpecDecideInput>()
    expectTypeOf(core.decide).returns.resolves.toEqualTypeOf<SpecDecideResult>()
  })

  it('keeps ringKey and the password functions asynchronous over text', () => {
    expectTypeOf(core.ringKey).toEqualTypeOf<(eventId: string) => Promise<string>>()
    expectTypeOf(nodeEntry.hashPassword).toEqualTypeOf<(password: string) => Promise<string>>()
    expectTypeOf(nodeEntry.verifyPassword).toEqualTypeOf<
      (password: string, hash: string) => Promise<boolean>
    >()
  })

  it('takes no more required arguments than the table of the specification names', () => {
    const exported = { ...core, ...nodeEntry } as Record<string, unknown>
    const arities = appendixArities()
    expect(arities.size).toBe(FUNCTIONS.length + NODE_FUNCTIONS.length)
    for (const [name, count] of arities) {
      const required = (exported[name] as { length: number }).length
      expect(required, name).toBeGreaterThanOrEqual(1)
      expect(required, name).toBeLessThanOrEqual(count)
    }
  })
})

describe('the built root entry', () => {
  const entry = resolve(DIST, 'index.js')
  const nodeDirectory = `${resolve(DIST, 'node')}${sep}`

  it('exists, because other packages consume the build', () => {
    expect(existsSync(entry)).toBe(true)
    expect(existsSync(resolve(DIST, 'index.d.ts'))).toBe(true)
    expect(existsSync(resolve(DIST, 'node/index.js'))).toBe(true)
  })

  it('reaches no node: module, nothing under dist/node and only the two runtime dependencies', () => {
    const graph = walkImports(entry)
    expect(graph.files.length).toBeGreaterThan(100)
    for (const file of graph.files) expect(existsSync(file), file).toBe(true)
    expect(graph.external.filter((specifier) => specifier.startsWith('node:'))).toEqual([])
    expect(graph.files.filter((file) => file.startsWith(nodeDirectory))).toEqual([])
    expect(graph.external).toEqual([...RUNTIME_DEPENDENCIES].sort())
  })

  it('would notice a node: module, as the walk of the node entry shows', () => {
    const graph = walkImports(resolve(DIST, 'node/index.js'))
    expect(graph.external).toContain('node:crypto')
    expect(graph.files.some((file) => file.startsWith(nodeDirectory))).toBe(true)
  })

  it('has no source file outside src/node that imports a node: module or the node entry', () => {
    const files = sourceFiles(SRC)
    expect(files.length).toBeGreaterThan(100)
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      expect(text.includes("from 'node:"), file.pathname).toBe(false)
      expect(/from '(?:\.\.?\/)+node\//.test(text), file.pathname).toBe(false)
    }
  })

  it('exports the same names as the sources, so the build is not stale', async () => {
    const built = (await import(pathToFileURL(entry).href)) as Record<string, unknown>
    expect(Object.keys(built).sort()).toEqual(Object.keys(core).sort())
    const builtNode = (await import(pathToFileURL(resolve(DIST, 'node/index.js')).href)) as Record<
      string,
      unknown
    >
    expect(Object.keys(builtNode).sort()).toEqual(Object.keys(nodeEntry).sort())
  })
})

const ALLOWED_TOP_LEVEL = new Set([
  ts.SyntaxKind.ImportDeclaration,
  ts.SyntaxKind.ExportDeclaration,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
])

function topLevelProblems(file: URL): string[] {
  const source = ts.createSourceFile(file.pathname, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2023, true)
  const problems: string[] = []
  for (const statement of source.statements) {
    if (ALLOWED_TOP_LEVEL.has(statement.kind)) continue
    const line = source.getLineAndCharacterOfPosition(statement.getStart()).line + 1
    if (!ts.isVariableStatement(statement)) {
      problems.push(`${file.pathname}:${line} ${ts.SyntaxKind[statement.kind]}`)
      continue
    }
    if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) {
      problems.push(`${file.pathname}:${line} a module-level binding that is not const`)
    }
    if (/\bawait\b/.test(statement.getText())) problems.push(`${file.pathname}:${line} top-level await`)
  }
  return problems
}

const BROWSER_PROBE = `
const output = globalThis.process.stdout
const removed = ['process', 'Buffer', 'global', 'setImmediate', 'clearImmediate', 'require', 'module', '__dirname', '__filename']
for (const name of removed) delete globalThis[name]
const stillThere = removed.filter((name) => name in globalThis)
const before = new Set(Object.getOwnPropertyNames(globalThis))
const core = await import(ENTRY)
const added = Object.getOwnPropertyNames(globalThis).filter((name) => !before.has(name))
const keys = await core.deriveKeys('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', 'prod')
const profileId = 'v:0b0e7a52-7c1d-4f6e-9a3b-2f8f8e1c4d10'
const handle = await core.sealHandle(keys.handle, profileId, 1000)
const opened = await core.openHandle(keys.handle, handle, 2000)
const policy = { assetOrigins: [], linkSchemes: [], allowHttpLinks: false }
const sanitized = core.sanitizeContent({ html: '<p onclick="x()">Hello<script>x()</script></p>', css: 'p{color:red}' }, policy)
const compiled = core.compileContent(
  { html: '<p>Hello {{profile.name | default:"you"}}</p>', css: '', layout: { position: 'center', backdrop: false, dismissOnBackdrop: false, closeButton: true } },
  policy,
)
const rendered = core.renderWebContent(compiled, { name: 'Aki' })
output.write(JSON.stringify({
  stillThere,
  added,
  exports: Object.keys(core).length,
  canonical: core.canonicalJson({ b: 1, a: [true, null] }),
  day: core.dayKey(0, 'Asia/Tokyo'),
  userKey: await core.userKey(keys, 'user-1'),
  opened,
  html: sanitized.html,
  rendered: rendered.ok ? rendered.content.html : null,
  event: core.validateEventName('signup'),
  schema: core.platformSchema.safeParse('ios').success,
  timestamp: core.formatTimestamp(0),
}))
`

describe('browser safety', () => {
  it('runs nothing at module level except declarations of constants', () => {
    const problems = sourceFiles(SRC).flatMap(topLevelProblems)
    expect(problems).toEqual([])
  })

  it('loads and works in a realm without the Node.js globals', () => {
    const entry = pathToFileURL(resolve(DIST, 'index.js')).href
    const script = BROWSER_PROBE.replace('ENTRY', JSON.stringify(entry))
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const result = JSON.parse(stdout) as Record<string, unknown>
    expect(result.stillThere).toEqual([])
    expect((result.added as string[]).filter((name) => !name.startsWith('__zod_'))).toEqual([])
    expect(result.exports).toBe(Object.keys(core).length)
    expect(result.canonical).toBe('{"a":[true,null],"b":1}')
    expect(result.day).toBe('19700101')
    expect(result.userKey).toMatch(/^k1\.[A-Za-z0-9_-]{43}$/)
    expect(result.opened).toEqual({
      ok: true,
      profileId: 'v:0b0e7a52-7c1d-4f6e-9a3b-2f8f8e1c4d10',
      expiresAt: 901_000,
    })
    expect(result.html).toBe('<p>Hello</p>')
    expect(result.rendered).toContain('Hello Aki')
    expect(result.event).toEqual({ valid: true })
    expect(result.schema).toBe(true)
    expect(result.timestamp).toBe('1970-01-01T00:00:00.000Z')
  })
})

function isExported(statement: ts.FunctionDeclaration): boolean {
  return statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true
}

function declarationsOf(file: URL): { functions: string[]; patterns: string[] } {
  const source = ts.createSourceFile(file.pathname, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2023, true)
  const functions = source.statements.flatMap((statement) =>
    ts.isFunctionDeclaration(statement) && statement.name !== undefined && isExported(statement)
      ? [statement.name.text]
      : [],
  )
  const patterns: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isRegularExpressionLiteral(node) && node.text.startsWith('/^')) patterns.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { functions, patterns }
}

function heldByMoreThanOneFile(pick: (file: URL) => readonly string[]): string[] {
  const holders = new Map<string, Set<string>>()
  for (const file of sourceFiles(SRC)) {
    for (const item of pick(file)) {
      const files = holders.get(item) ?? new Set<string>()
      files.add(file.pathname.slice(SRC.pathname.length))
      holders.set(item, files)
    }
  }
  return [...holders].flatMap(([item, files]) =>
    files.size > 1 ? [`${item}: ${[...files].sort().join(', ')}`] : [],
  )
}

describe('one source of truth', () => {
  it('writes every anchored pattern in exactly one file', () => {
    expect(heldByMoreThanOneFile((file) => declarationsOf(file).patterns)).toEqual([])
  })

  it('declares every exported function in exactly one file', () => {
    expect(heldByMoreThanOneFile((file) => declarationsOf(file).functions)).toEqual([])
  })

  it('keeps the patterns that the clients share in model/limits.ts', () => {
    const limits = declarationsOf(new URL('model/limits.ts', SRC)).patterns
    expect(limits).toContain(core.CLIENT_ID_PATTERN.toString())
    expect(limits).toContain(core.PROPERTY_KEY_PATTERN.toString())
    expect(limits).toContain(core.CUSTOM_EVENT_NAME_PATTERN.toString())
    expect(limits).toContain(core.CLIENT_KEY_PATTERN.toString())
    expect(limits).toContain(core.INTEGRITY_PATTERN.toString())
    expect(limits).toContain(core.ENVIRONMENT_PATTERN.toString())
  })
})
