import { exportEmailSchema } from './email.js'
import { z } from 'zod'
import { base64UrlDecode } from '../conventions/bytes.js'
import { permissionSchema, roleSchema } from '../access/catalogue.js'
import { MAX_EVENT_NAMES, campaignReportRowSchema, eventNameSchema, storedEventSchema } from './analytics.js'
import { MAX_AUDIT_SEQ, auditActionSchema, auditEntrySchema } from './audit.js'
import { pushExportDeviceSchema, pushSettingsSchema } from './push.js'
import {
  MAX_OPERATORS,
  MAX_REVISION,
  MAX_VARIANTS,
  bundleDefinitionSchema,
  campaignReviewSchema,
  campaignSchema,
  campaignStateSchema,
  campaignStatusSchema,
  definitionInputSchema,
  definitionSchema,
  liveInfoSchema,
  noteSchema,
  segmentRefSchema,
  triggerTypeSchema,
} from './campaign.js'
import {
  clientVersionSchema,
  eventTypeSchema,
  previewCodeSchema,
  strictLocationSchema,
  subjectSchema,
} from './events.js'
import {
  DATE_RANGE_ERROR,
  cursorSchema,
  dateRangeShape,
  isDateRange,
  itemsSchema,
  pageLimitSchema,
  pageQueryShape,
  pageSchema,
  queryBooleanSchema,
  queryIntSchema,
  querySchema,
} from './http.js'
import {
  ID_PREFIXES,
  armIdSchema,
  campaignIdSchema,
  clientKeySchema,
  operatorIdSchema,
  operatorSessionIdSchema,
  passkeyIdSchema,
  prefixedIdPattern,
  segmentIdSchema,
  variantIdSchema,
} from './ids.js'
import {
  ENVIRONMENT_PATTERN,
  LINK_SCHEME_PATTERN,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_NAME_UNITS,
  MAX_IMAGE_PIXELS,
  MAX_IMAGE_SIDE,
  MAX_IMAGE_TOTAL_MB,
  MAX_NAME_UNITS,
  MAX_PASSWORD_UNITS,
  MIN_PASSWORD_UNITS,
  PROPERTY_KEY_PATTERN,
  RECOVERY_CODE_COUNT,
  REFERENCE_PATTERN,
} from './limits.js'
import { integritySchema } from './clients.js'
import { safeRecord } from './maps.js'
import {
  MAX_API_KEY_DAYS,
  apiKeySchema,
  apiKeyScopesSchema,
  apiKeySecretSchema,
  operatorSchema,
} from './operators.js'
import {
  MAX_SANITIZED_HTML_BYTES,
  contentPolicySchema,
  platformSchema,
  positionSchema,
  removalSchema,
} from './primitives.js'
import { deviceRecordSchema, profileSchema } from './profile.js'
import { ruleGroupSchema } from './rules.js'
import type { LiveCampaign } from './seam.js'
import { segmentSchema } from './segment.js'
import {
  basisPointsSchema,
  countSchema,
  customEventNameSchema,
  descriptionSchema,
  deviceTypeSchema,
  emailSchema,
  httpUrlSchema,
  nameSchema,
  opaqueTokenSchema,
  propertyKeySchema,
  sha256HexSchema,
  timestampSchema,
  timezoneSchema,
  versionSchema,
} from './values.js'

const CODE_PATTERN = /^[0-9A-Za-z -]{6,40}$/
const CREDENTIAL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/
const TOTP_SECRET_PATTERN = /^[A-Z2-7]{32}$/
const SEGMENT_KEY_PATTERN = prefixedIdPattern(ID_PREFIXES.segment)
const SSO_CODE_PATTERN = /^[\x21-\x7e]{1,2048}$/
const SSO_STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/
const MAX_AUTHORIZATION_URL_UNITS = 8192

export const MAX_SESSIONS_LISTED = 20
export const MAX_SEGMENTS = 200
export const MAX_LOOKUP_DEVICES = 20
export const MAX_EXPORT_CAMPAIGNS = 50
export const MAX_BUNDLE_SEGMENTS = 100
export const MAX_SNAPSHOT_SEGMENTS = 20

export const sessionStateSchema = z.enum(['pending_enrollment', 'pending_mfa', 'full'])
export type SessionState = z.infer<typeof sessionStateSchema>

export const envKindSchema = z.enum(['production', 'staging', 'test', 'development'])
export type EnvKind = z.infer<typeof envKindSchema>

export const cloudSchema = z.enum(['aws', 'gcp', 'azure', 'local'])
export type Cloud = z.infer<typeof cloudSchema>

export const environmentNameSchema = z.string().regex(ENVIRONMENT_PATTERN)
export const mfaModeSchema = z.enum(['required', 'optional'])
export const approvalSettingSchema = z.enum(['required', 'off'])
export const identityVerificationSchema = z.enum(['required', 'unverified'])
export const onOffSchema = z.enum(['on', 'off'])
export const approvalModeSchema = z.enum(['two_person', 'solo', 'off'])
export type ApprovalMode = z.infer<typeof approvalModeSchema>

const releaseVersionSchema = z.string().min(1).max(64)
const passwordSchema = z.string().min(1).max(MAX_PASSWORD_UNITS)
export const newPasswordSchema = z.string().min(MIN_PASSWORD_UNITS).max(MAX_PASSWORD_UNITS)
export const secondFactorCodeSchema = z.string().regex(CODE_PATTERN)
export const credentialTokenSchema = z.string().regex(CREDENTIAL_TOKEN_PATTERN)
const recoveryCodesSchema = z.array(z.string().min(16).max(40)).length(RECOVERY_CODE_COUNT)

export const metaResponseSchema = z.strictObject({
  email: z.literal('on').optional(),
  environment: environmentNameSchema,
  kind: envKindSchema,
  version: releaseVersionSchema,
  timezone: timezoneSchema,
  mfa: mfaModeSchema,
  approval: approvalSettingSchema,
  singleSignOn: onOffSchema,
  passwordSignIn: onOffSchema,
  push: onOffSchema,
})
export type MetaResponse = z.infer<typeof metaResponseSchema>

export const loginRequestSchema = z.strictObject({ email: emailSchema, password: passwordSchema })
export type LoginRequest = z.infer<typeof loginRequestSchema>

export const loginResponseSchema = z.strictObject({ state: sessionStateSchema })
export type LoginResponse = z.infer<typeof loginResponseSchema>

export const ssoStartResponseSchema = z.strictObject({
  authorizationUrl: z.string().min(1).max(MAX_AUTHORIZATION_URL_UNITS),
})
export type SsoStartResponse = z.infer<typeof ssoStartResponseSchema>

export const ssoCallbackRequestSchema = z.strictObject({
  code: z.string().regex(SSO_CODE_PATTERN),
  state: z.string().regex(SSO_STATE_PATTERN),
})
export type SsoCallbackRequest = z.infer<typeof ssoCallbackRequestSchema>

export const MAX_PASSKEYS = 10
export const MAX_PASSKEY_NAME_UNITS = 64
export const MAX_PASSKEY_TRANSPORTS = 8
export const MAX_CLIENT_EXTENSION_RESULTS = 16
export const PASSKEY_TIMEOUT_MS = 300_000
export const PASSKEY_TRANSPORTS = ['ble', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'] as const

export const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const TRANSPORT_PATTERN = /^[a-z-]{1,32}$/

function base64UrlBytes(minBytes: number, maxBytes: number) {
  return z
    .string()
    .min(Math.ceil((minBytes * 4) / 3))
    .max(Math.ceil((maxBytes * 4) / 3))
    .regex(BASE64URL_PATTERN)
    .refine((text) => base64UrlDecode(text) !== null, { error: 'is not base64url' })
}

const credentialIdSchema = base64UrlBytes(16, 1023)
const passkeyAlgorithmSchema = z.union([z.literal(-7), z.literal(-8), z.literal(-257)])
const transportsSchema = z.array(z.string().regex(TRANSPORT_PATTERN)).max(MAX_PASSKEY_TRANSPORTS)
const credentialEnvelopeShape = {
  id: credentialIdSchema,
  rawId: credentialIdSchema,
  type: z.literal('public-key'),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  clientExtensionResults: safeRecord(z.unknown(), { maxKeys: MAX_CLIENT_EXTENSION_RESULTS }).optional(),
}

function sameIds(credential: { id: string; rawId: string }): boolean {
  return credential.id === credential.rawId
}

export const passkeyNameSchema = nameSchema(MAX_PASSKEY_NAME_UNITS)

export const registrationResponseJsonSchema = z
  .strictObject({
    ...credentialEnvelopeShape,
    response: z.strictObject({
      clientDataJSON: base64UrlBytes(1, 4096),
      attestationObject: base64UrlBytes(1, 16_384),
      transports: transportsSchema.optional(),
      authenticatorData: base64UrlBytes(1, 16_384).optional(),
      publicKey: base64UrlBytes(1, 16_384).optional(),
      publicKeyAlgorithm: z.int().min(-65_536).max(65_535).optional(),
    }),
  })
  .refine(sameIds, { error: 'id must equal rawId', path: ['id'] })
export type RegistrationResponseJSON = z.infer<typeof registrationResponseJsonSchema>

export const authenticationResponseJsonSchema = z
  .strictObject({
    ...credentialEnvelopeShape,
    response: z.strictObject({
      clientDataJSON: base64UrlBytes(1, 4096),
      authenticatorData: base64UrlBytes(37, 1024),
      signature: base64UrlBytes(1, 1024),
      userHandle: base64UrlBytes(1, 64).optional(),
    }),
  })
  .refine(sameIds, { error: 'id must equal rawId', path: ['id'] })
export type AuthenticationResponseJSON = z.infer<typeof authenticationResponseJsonSchema>

export const passkeySchema = z.strictObject({
  id: passkeyIdSchema,
  name: passkeyNameSchema,
  createdAt: timestampSchema,
  lastUsedAt: timestampSchema.optional(),
  backedUp: z.boolean(),
})
export type Passkey = z.infer<typeof passkeySchema>

export const passkeyRegistrationRequestSchema = z.strictObject({
  name: passkeyNameSchema,
  credential: registrationResponseJsonSchema,
})
export type PasskeyRegistrationRequest = z.infer<typeof passkeyRegistrationRequestSchema>

const credentialDescriptorSchema = z.strictObject({
  type: z.literal('public-key'),
  id: credentialIdSchema,
  transports: z.array(z.enum(PASSKEY_TRANSPORTS)).max(MAX_PASSKEY_TRANSPORTS).optional(),
})

export const passkeyCreationOptionsSchema = z.strictObject({
  rp: z.strictObject({ id: z.string().min(1).max(253), name: z.string().min(1).max(128) }),
  user: z.strictObject({
    id: base64UrlBytes(32, 32),
    name: emailSchema,
    displayName: z.string().min(1).max(254),
  }),
  challenge: base64UrlBytes(32, 32),
  pubKeyCredParams: z
    .array(z.strictObject({ type: z.literal('public-key'), alg: passkeyAlgorithmSchema }))
    .min(1)
    .max(3),
  timeout: z.int().min(1).max(PASSKEY_TIMEOUT_MS),
  excludeCredentials: z.array(credentialDescriptorSchema).max(MAX_PASSKEYS),
  authenticatorSelection: z.strictObject({
    residentKey: z.literal('preferred'),
    userVerification: z.literal('preferred'),
  }),
  attestation: z.literal('none'),
})
export type PasskeyCreationOptions = z.infer<typeof passkeyCreationOptionsSchema>

export const passkeyRequestOptionsSchema = z.strictObject({
  challenge: base64UrlBytes(32, 32),
  timeout: z.int().min(1).max(PASSKEY_TIMEOUT_MS),
  rpId: z.string().min(1).max(253),
  userVerification: z.literal('preferred'),
  allowCredentials: z.array(credentialDescriptorSchema).min(1).max(MAX_PASSKEYS),
})
export type PasskeyRequestOptions = z.infer<typeof passkeyRequestOptionsSchema>

export const passkeyCreationOptionsResponseSchema = z.strictObject({
  publicKey: passkeyCreationOptionsSchema,
})
export type PasskeyCreationOptionsResponse = z.infer<typeof passkeyCreationOptionsResponseSchema>

export const passkeyRequestOptionsResponseSchema = z.strictObject({ publicKey: passkeyRequestOptionsSchema })
export type PasskeyRequestOptionsResponse = z.infer<typeof passkeyRequestOptionsResponseSchema>

export const passkeysResponseSchema = itemsSchema(passkeySchema, MAX_PASSKEYS)
export type PasskeysResponse = z.infer<typeof passkeysResponseSchema>

export const secondFactorsSchema = z.strictObject({
  totp: z.boolean(),
  passkeys: z.int().min(0).max(MAX_PASSKEYS),
})
export type SecondFactors = z.infer<typeof secondFactorsSchema>

export const sessionOperatorSchema = operatorSchema
  .pick({
    id: true,
    email: true,
    displayName: true,
    role: true,
    mfaEnrolled: true,
    credentialsIssuedBy: true,
    credentialsIssuedAt: true,
  })
  .extend({
    credentialsIssuedByName: z.union([nameSchema(80), emailSchema]).optional(),
    secondFactors: secondFactorsSchema,
  })
  .refine(
    (operator) =>
      operator.credentialsIssuedByName === undefined || operator.credentialsIssuedBy !== undefined,
    {
      error: 'credentialsIssuedByName needs credentialsIssuedBy',
      path: ['credentialsIssuedByName'],
    },
  )

export const sessionResponseSchema = z.strictObject({
  state: sessionStateSchema,
  csrfToken: z.string().min(1).max(128),
  expiresAt: timestampSchema,
  operator: sessionOperatorSchema,
  permissions: z.array(permissionSchema).max(permissionSchema.options.length),
  reauthUntil: timestampSchema.optional(),
  approvalMode: approvalModeSchema,
  identityVerification: identityVerificationSchema,
  contentPolicy: contentPolicySchema,
  sanitizerPolicyVersion: z.int().min(1),
})
export type SessionResponse = z.infer<typeof sessionResponseSchema>

export const operatorSessionSchema = z.strictObject({
  id: operatorSessionIdSchema,
  createdAt: timestampSchema,
  lastSeenAt: timestampSchema,
  expiresAt: timestampSchema,
  current: z.boolean(),
})
export type OperatorSession = z.infer<typeof operatorSessionSchema>

export const mfaVerifyRequestSchema = z.union([
  z.strictObject({ code: secondFactorCodeSchema }),
  z.strictObject({ passkey: authenticationResponseJsonSchema }),
])
export type MfaVerifyRequest = z.infer<typeof mfaVerifyRequestSchema>

export const mfaVerifyResponseSchema = z.strictObject({ state: z.literal('full') })
export type MfaVerifyResponse = z.infer<typeof mfaVerifyResponseSchema>

export const mfaEnrollResponseSchema = z.strictObject({
  secret: z.string().regex(TOTP_SECRET_PATTERN),
  otpauthUri: z.string().max(512).startsWith('otpauth://totp/'),
})
export type MfaEnrollResponse = z.infer<typeof mfaEnrollResponseSchema>

export const mfaConfirmRequestSchema = z.strictObject({ code: secondFactorCodeSchema })
export type MfaConfirmRequest = z.infer<typeof mfaConfirmRequestSchema>

export const mfaConfirmResponseSchema = z.strictObject({
  state: z.literal('full'),
  recoveryCodes: recoveryCodesSchema,
})
export type MfaConfirmResponse = z.infer<typeof mfaConfirmResponseSchema>

export const recoveryCodesResponseSchema = z.strictObject({ recoveryCodes: recoveryCodesSchema })
export type RecoveryCodesResponse = z.infer<typeof recoveryCodesResponseSchema>

export const passkeyRegistrationResponseSchema = z.strictObject({
  state: z.literal('full'),
  passkey: passkeySchema,
  recoveryCodes: recoveryCodesSchema.optional(),
})
export type PasskeyRegistrationResponse = z.infer<typeof passkeyRegistrationResponseSchema>

export const reauthRequestSchema = z
  .strictObject({
    password: passwordSchema,
    code: secondFactorCodeSchema.optional(),
    passkey: authenticationResponseJsonSchema.optional(),
  })
  .refine((request) => request.code === undefined || request.passkey === undefined, {
    error: 'give either a code or a passkey',
    path: ['passkey'],
  })
export type ReauthRequest = z.infer<typeof reauthRequestSchema>

export const reauthResponseSchema = z.strictObject({ reauthUntil: timestampSchema })
export type ReauthResponse = z.infer<typeof reauthResponseSchema>

export const passwordChangeRequestSchema = z.strictObject({ newPassword: newPasswordSchema })
export type PasswordChangeRequest = z.infer<typeof passwordChangeRequestSchema>

export const operatorSessionsResponseSchema = itemsSchema(operatorSessionSchema, MAX_SESSIONS_LISTED)
export type OperatorSessionsResponse = z.infer<typeof operatorSessionsResponseSchema>

export const tokenInspectRequestSchema = z.strictObject({ token: credentialTokenSchema })
export type TokenInspectRequest = z.infer<typeof tokenInspectRequestSchema>

export const tokenInspectResponseSchema = z.strictObject({
  kind: z.enum(['invitation', 'reset']),
  email: emailSchema,
  expiresAt: timestampSchema,
})
export type TokenInspectResponse = z.infer<typeof tokenInspectResponseSchema>

export const tokenRedeemRequestSchema = z.strictObject({
  token: credentialTokenSchema,
  password: newPasswordSchema,
  displayName: nameSchema(80).optional(),
})
export type TokenRedeemRequest = z.infer<typeof tokenRedeemRequestSchema>

export const tokenRedeemResponseSchema = z.strictObject({ email: emailSchema })
export type TokenRedeemResponse = z.infer<typeof tokenRedeemResponseSchema>

const campaignInputShape = {
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  definition: definitionInputSchema,
}

export const campaignInputSchema = z.strictObject({
  ...campaignInputShape,
  version: versionSchema.optional(),
})
export type CampaignInput = z.infer<typeof campaignInputSchema>

export const campaignUpdateRequestSchema = z.strictObject({ ...campaignInputShape, version: versionSchema })
export type CampaignUpdateRequest = z.infer<typeof campaignUpdateRequestSchema>

export const actionInputSchema = z.strictObject({ version: versionSchema, note: noteSchema.optional() })
export type ActionInput = z.infer<typeof actionInputSchema>

export const rejectRequestSchema = z.strictObject({ version: versionSchema, note: noteSchema })
export type RejectRequest = z.infer<typeof rejectRequestSchema>

export const sanitizationReportSchema = z.strictObject({
  variantId: variantIdSchema,
  field: z.enum(['html', 'css']),
  removed: z.array(removalSchema).max(1000),
})
export type SanitizationReport = z.infer<typeof sanitizationReportSchema>

const sanitizationListSchema = z.array(sanitizationReportSchema).max(10)

export const campaignResponseSchema = z.strictObject({ campaign: campaignSchema })
export type CampaignResponse = z.infer<typeof campaignResponseSchema>

export const campaignWriteResponseSchema = z.strictObject({
  campaign: campaignSchema,
  sanitization: sanitizationListSchema,
})
export type CampaignWriteResponse = z.infer<typeof campaignWriteResponseSchema>

export const campaignSummarySchema = z.strictObject({
  id: campaignIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  status: campaignStatusSchema,
  priority: z.int().min(0).max(1000),
  platforms: z.array(platformSchema).min(1).max(platformSchema.options.length),
  triggerType: triggerTypeSchema,
  variantCount: z.int().min(1).max(5),
  holdout: basisPointsSchema,
  position: positionSchema.nullable(),
  hasUnpublishedChanges: z.boolean(),
  live: liveInfoSchema.optional(),
  review: campaignReviewSchema.optional(),
  updatedAt: timestampSchema,
  updatedBy: operatorIdSchema,
  version: versionSchema,
})
export type CampaignSummary = z.infer<typeof campaignSummarySchema>

const campaignCountSchema = z.int().min(0)
export const campaignCountsSchema = z.strictObject({
  draft: campaignCountSchema,
  in_review: campaignCountSchema,
  published: campaignCountSchema,
  paused: campaignCountSchema,
})
export type CampaignCounts = z.infer<typeof campaignCountsSchema>

export const campaignSummaryPageSchema = pageSchema(campaignSummarySchema).extend({
  counts: campaignCountsSchema.optional(),
})
export type CampaignSummaryPage = z.infer<typeof campaignSummaryPageSchema>

export const campaignListQuerySchema = querySchema({
  ...pageQueryShape,
  status: campaignStatusSchema.optional(),
  q: z.string().max(120).optional(),
  counts: queryBooleanSchema.optional(),
})
export type CampaignListQuery = z.infer<typeof campaignListQuerySchema>

export const liveSnapshotSchema = z.strictObject({
  definition: definitionSchema,
  segments: safeRecord(ruleGroupSchema, { keyPattern: SEGMENT_KEY_PATTERN, maxKeys: MAX_SNAPSHOT_SEGMENTS }),
  live: liveInfoSchema,
})
export type LiveSnapshot = z.infer<typeof liveSnapshotSchema>

export const MAX_REQUIRED_VARIABLES =
  MAX_VARIANTS * Math.floor(MAX_SANITIZED_HTML_BYTES / '{{profile.a}}'.length)

export const liveCampaignSchema: z.ZodType<LiveCampaign> = z.strictObject({
  campaignId: campaignIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  status: z.enum(['published', 'paused', 'in_review']),
  live: liveInfoSchema,
  definition: definitionSchema,
  segments: safeRecord(ruleGroupSchema.nullable(), {
    keyPattern: SEGMENT_KEY_PATTERN,
    maxKeys: MAX_SNAPSHOT_SEGMENTS,
  }),
  requiredVariables: z.array(propertyKeySchema).max(MAX_REQUIRED_VARIABLES),
})

export const previewRequestSchema = z.strictObject({ variantId: variantIdSchema, code: previewCodeSchema })
export type PreviewRequest = z.infer<typeof previewRequestSchema>

export const previewResponseSchema = z.strictObject({ expiresAt: timestampSchema })
export type PreviewResponse = z.infer<typeof previewResponseSchema>

export const explainRequestSchema = z.strictObject({
  subject: subjectSchema,
  platform: platformSchema,
  deviceType: deviceTypeSchema.optional(),
  location: strictLocationSchema,
  target: z.enum(['live', 'working']).optional(),
})
export type ExplainRequest = z.infer<typeof explainRequestSchema>

export const EXPLAIN_REASONS = [
  'not_published',
  'schedule',
  'platform',
  'audience',
  'device_type',
  'segment',
  'rule',
  'location',
  'missing_variable',
  'no_arm',
  'frequency',
  'profile_not_found',
] as const
export const explainReasonSchema = z.enum(EXPLAIN_REASONS)
export type ExplainReason = z.infer<typeof explainReasonSchema>

export const explainResponseSchema = z.strictObject({
  outcome: z.enum(['eligible', 'skipped']),
  reason: explainReasonSchema.optional(),
  detail: z.string().max(200).optional(),
  arm: armIdSchema.optional(),
})
export type ExplainResponse = z.infer<typeof explainResponseSchema>

const segmentInputShape = {
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  rule: ruleGroupSchema,
}

export const segmentCreateRequestSchema = z.strictObject(segmentInputShape)
export type SegmentCreateRequest = z.infer<typeof segmentCreateRequestSchema>

export const segmentUpdateRequestSchema = z.strictObject({ ...segmentInputShape, version: versionSchema })
export type SegmentUpdateRequest = z.infer<typeof segmentUpdateRequestSchema>

export const segmentResponseSchema = z.strictObject({ segment: segmentSchema })
export type SegmentResponse = z.infer<typeof segmentResponseSchema>

export const segmentUsageSchema = z.strictObject({
  campaignId: campaignIdSchema,
  name: nameSchema(MAX_NAME_UNITS),
  status: campaignStatusSchema,
  working: z.boolean(),
  live: z.boolean(),
  liveRuleDiffers: z.boolean(),
})
export type SegmentUsage = z.infer<typeof segmentUsageSchema>

export const segmentDetailResponseSchema = z.strictObject({
  segment: segmentSchema,
  usedBy: z.array(segmentUsageSchema).max(500),
})
export type SegmentDetailResponse = z.infer<typeof segmentDetailResponseSchema>

export const segmentPageSchema = pageSchema(segmentSchema)
export type SegmentPage = z.infer<typeof segmentPageSchema>

export const segmentListQuerySchema = querySchema({ ...pageQueryShape, q: z.string().max(120).optional() })
export type SegmentListQuery = z.infer<typeof segmentListQuerySchema>

export const segmentDeleteQuerySchema = querySchema({ version: queryIntSchema(1, Number.MAX_SAFE_INTEGER) })
export type SegmentDeleteQuery = z.infer<typeof segmentDeleteQuerySchema>

export const eventNamesResponseSchema = itemsSchema(eventNameSchema, MAX_EVENT_NAMES)
export type EventNamesResponse = z.infer<typeof eventNamesResponseSchema>

export const campaignReportRowPageSchema = pageSchema(campaignReportRowSchema)
export type CampaignReportRowPage = z.infer<typeof campaignReportRowPageSchema>

export const campaignReportQuerySchema = querySchema({
  ...dateRangeShape,
  revision: queryIntSchema(1, MAX_REVISION).optional(),
  format: z.enum(['json', 'csv']).optional(),
}).refine(isDateRange, { error: DATE_RANGE_ERROR, path: ['to'] })
export type CampaignReportQuery = z.infer<typeof campaignReportQuerySchema>

export const feedWatchResponseSchema = z.strictObject({ until: timestampSchema })
export type FeedWatchResponse = z.infer<typeof feedWatchResponseSchema>

export const feedQuerySchema = querySchema({
  ...pageQueryShape,
  type: eventTypeSchema.optional(),
  name: customEventNameSchema.optional(),
})
export type FeedQuery = z.infer<typeof feedQuerySchema>

export const storedEventPageSchema = pageSchema(storedEventSchema)
export type StoredEventPage = z.infer<typeof storedEventPageSchema>

export const profileHandleSchema = opaqueTokenSchema

export const profileLookupRequestSchema = z.strictObject({ subject: subjectSchema })
export type ProfileLookupRequest = z.infer<typeof profileLookupRequestSchema>

const lookupDevicesSchema = z.array(deviceRecordSchema).max(MAX_LOOKUP_DEVICES)

export const profileLookupResponseSchema = z.strictObject({
  handle: profileHandleSchema,
  profile: profileSchema,
  linked: z.boolean(),
  devices: lookupDevicesSchema,
  moreDevices: z.boolean(),
  segments: z
    .array(z.strictObject({ id: segmentIdSchema, name: nameSchema(MAX_NAME_UNITS), matches: z.boolean() }))
    .max(MAX_SEGMENTS),
  campaigns: z
    .array(
      z.strictObject({
        campaignId: campaignIdSchema,
        name: nameSchema(MAX_NAME_UNITS),
        state: campaignStateSchema,
      }),
    )
    .max(50),
})
export type ProfileLookupResponse = z.infer<typeof profileLookupResponseSchema>

export const profileEventsRequestSchema = z.strictObject({
  handle: profileHandleSchema,
  limit: pageLimitSchema,
  cursor: cursorSchema.optional(),
})
export type ProfileEventsRequest = z.infer<typeof profileEventsRequestSchema>

export const profileExportRequestSchema = z.strictObject({
  handle: profileHandleSchema,
  cursor: cursorSchema.optional(),
})
export type ProfileExportRequest = z.infer<typeof profileExportRequestSchema>

export const profileExportPageSchema = z.strictObject({
  emailSubscription: exportEmailSchema.optional(),
  profile: profileSchema.optional(),
  devices: lookupDevicesSchema.optional(),
  pushDevices: z
    .array(pushExportDeviceSchema)
    .max(MAX_LOOKUP_DEVICES + 1)
    .optional(),
  events: z.array(storedEventSchema).max(1000),
  nextCursor: cursorSchema.nullable(),
})
export type ProfileExportPage = z.infer<typeof profileExportPageSchema>

export const profileEraseRequestSchema = z.strictObject({
  handle: profileHandleSchema,
  cursor: cursorSchema.optional(),
})
export type ProfileEraseRequest = z.infer<typeof profileEraseRequestSchema>

export const profileEraseResponseSchema = z.strictObject({
  done: z.boolean(),
  cursor: cursorSchema.nullable(),
  erased: countSchema,
})
export type ProfileEraseResponse = z.infer<typeof profileEraseResponseSchema>

export const operatorsResponseSchema = itemsSchema(operatorSchema, MAX_OPERATORS)
export type OperatorsResponse = z.infer<typeof operatorsResponseSchema>

export const invitationRequestSchema = z.strictObject({
  email: emailSchema,
  role: roleSchema,
  displayName: nameSchema(80).optional(),
})
export type InvitationRequest = z.infer<typeof invitationRequestSchema>

export const invitationResponseSchema = z.strictObject({
  operator: operatorSchema,
  token: credentialTokenSchema,
  expiresAt: timestampSchema,
})
export type InvitationResponse = z.infer<typeof invitationResponseSchema>

export const operatorPatchRequestSchema = z
  .strictObject({
    role: roleSchema.optional(),
    status: z.enum(['active', 'disabled']).optional(),
    version: versionSchema,
  })
  .refine((patch) => patch.role !== undefined || patch.status !== undefined, {
    error: 'a change of role or status is required',
  })
export type OperatorPatchRequest = z.infer<typeof operatorPatchRequestSchema>

export const operatorResponseSchema = z.strictObject({ operator: operatorSchema })
export type OperatorResponse = z.infer<typeof operatorResponseSchema>

export const resetCredentialsResponseSchema = z.strictObject({
  token: credentialTokenSchema,
  expiresAt: timestampSchema,
})
export type ResetCredentialsResponse = z.infer<typeof resetCredentialsResponseSchema>

export const apiKeysResponseSchema = itemsSchema(apiKeySchema, 1000)
export type ApiKeysResponse = z.infer<typeof apiKeysResponseSchema>

export const apiKeyCreateRequestSchema = z.strictObject({
  name: nameSchema(80),
  scopes: apiKeyScopesSchema,
  expiresInDays: z.int().min(1).max(MAX_API_KEY_DAYS),
})
export type ApiKeyCreateRequest = z.infer<typeof apiKeyCreateRequestSchema>

export const apiKeyCreateResponseSchema = z.strictObject({ apiKey: apiKeySchema, secret: apiKeySecretSchema })
export type ApiKeyCreateResponse = z.infer<typeof apiKeyCreateResponseSchema>

export const auditEntryPageSchema = pageSchema(auditEntrySchema)
export type AuditEntryPage = z.infer<typeof auditEntryPageSchema>

export const auditLogQuerySchema = querySchema({
  ...pageQueryShape,
  action: auditActionSchema.optional(),
  actor: z.string().regex(REFERENCE_PATTERN).optional(),
})
export type AuditLogQuery = z.infer<typeof auditLogQuerySchema>

export const auditVerifyQuerySchema = querySchema({
  fromSeq: queryIntSchema(0, MAX_AUDIT_SEQ).optional(),
  limit: queryIntSchema(1, 1000).optional(),
})
export type AuditVerifyQuery = z.infer<typeof auditVerifyQuerySchema>

const originListSchema = z.array(z.string().min(1).max(255)).max(100)
const keyListSchema = z.array(z.string().regex(PROPERTY_KEY_PATTERN)).max(200)

export const settingsResponseSchema = z.strictObject({
  environment: environmentNameSchema,
  kind: envKindSchema,
  cloud: cloudSchema,
  region: z.string().min(1).max(64).optional(),
  version: releaseVersionSchema,
  publicUrl: httpUrlSchema,
  timezone: timezoneSchema,
  storage: z.enum(['memory', 'sqlite', 'dynamodb', 'firestore', 'cosmosdb']),
  mfa: mfaModeSchema,
  approval: approvalSettingSchema,
  identityVerification: identityVerificationSchema,
  edge: z.enum(['required', 'none']),
  liveFeed: z.enum(['on', 'off']),
  retention: z.strictObject({
    eventDays: z.int().min(1).max(3650),
    profileDays: z.int().min(30).max(3650),
  }),
  allowedOrigins: originListSchema,
  assetOrigins: originListSchema,
  linkSchemes: z.array(z.string().regex(LINK_SCHEME_PATTERN)).max(20),
  allowHttpLinks: z.boolean(),
  piiKeys: keyListSchema,
  piiPlainKeys: keyListSchema,
  urlQueryAllowlist: z.array(z.string().min(1).max(64)).max(100),
  urlPathRedact: z.array(z.string().min(1).max(512)).max(100),
  clientKeys: z.strictObject({
    web: clientKeySchema.optional(),
    ios: clientKeySchema.optional(),
    android: clientKeySchema.optional(),
  }),
  webClient: z.strictObject({
    version: clientVersionSchema,
    url: httpUrlSchema,
    integrity: integritySchema,
    aliasUrl: httpUrlSchema,
  }),
  push: pushSettingsSchema,
})
export type SettingsResponse = z.infer<typeof settingsResponseSchema>

export const exportRequestSchema = z.strictObject({
  campaignIds: z
    .array(campaignIdSchema)
    .min(1)
    .max(MAX_EXPORT_CAMPAIGNS)
    .refine((ids) => new Set(ids).size === ids.length, { error: 'a campaign may be listed once' }),
})
export type ExportRequest = z.infer<typeof exportRequestSchema>

export const bundleSegmentSchema = z.strictObject({
  ref: segmentRefSchema,
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  rule: ruleGroupSchema,
})
export type BundleSegment = z.infer<typeof bundleSegmentSchema>

export const bundleCampaignSchema = z.strictObject({
  name: nameSchema(MAX_NAME_UNITS),
  description: descriptionSchema.optional(),
  definition: bundleDefinitionSchema,
})
export type BundleCampaign = z.infer<typeof bundleCampaignSchema>

function referencedSegments(campaign: BundleCampaign): string[] {
  return [
    ...campaign.definition.targeting.segments.include,
    ...campaign.definition.targeting.segments.exclude,
  ]
}

export const importBundleSchema = z
  .strictObject({
    format: z.literal('ayumi-import'),
    version: z.literal(1),
    generatedAt: timestampSchema,
    segments: z.array(bundleSegmentSchema).max(MAX_BUNDLE_SEGMENTS),
    campaigns: z.array(bundleCampaignSchema).max(MAX_EXPORT_CAMPAIGNS),
  })
  .refine(
    (bundle) => new Set(bundle.segments.map((segment) => segment.ref)).size === bundle.segments.length,
    {
      error: 'segment references are unique within a bundle',
      path: ['segments'],
    },
  )
  .refine(
    (bundle) => {
      const refs = new Set(bundle.segments.map((segment) => segment.ref))
      return bundle.campaigns.every((campaign) => referencedSegments(campaign).every((ref) => refs.has(ref)))
    },
    { error: 'every segment reference of a campaign names a segment of the bundle', path: ['campaigns'] },
  )
export type ImportBundle = z.infer<typeof importBundleSchema>

export const importQuerySchema = querySchema({ dryRun: queryBooleanSchema.optional() })
export type ImportQuery = z.infer<typeof importQuerySchema>

export const importResultSchema = z.strictObject({
  dryRun: z.boolean(),
  segments: z
    .array(
      z.strictObject({
        ref: segmentRefSchema,
        name: nameSchema(MAX_NAME_UNITS),
        action: z.enum(['create', 'reuse']),
        id: segmentIdSchema.optional(),
      }),
    )
    .max(MAX_BUNDLE_SEGMENTS),
  campaigns: z
    .array(
      z.strictObject({
        name: nameSchema(MAX_NAME_UNITS),
        id: campaignIdSchema.optional(),
        sanitization: sanitizationListSchema,
        problems: z
          .array(z.strictObject({ path: z.string().max(512), message: z.string().max(500) }))
          .max(200),
      }),
    )
    .max(MAX_EXPORT_CAMPAIGNS),
})
export type ImportResult = z.infer<typeof importResultSchema>

export const IMAGE_TYPES = ['png', 'jpeg', 'gif', 'webp'] as const
export const imageTypeSchema = z.enum(IMAGE_TYPES)
export type ImageType = z.infer<typeof imageTypeSchema>

export const imageIdSchema = sha256HexSchema
export const imageStateSchema = z.enum(['pending', 'stored', 'deleting'])
export type ImageState = z.infer<typeof imageStateSchema>

const imageSideSchema = z.int().min(1).max(MAX_IMAGE_SIDE)
const imageBytesSchema = z
  .int()
  .min(0)
  .max(MAX_IMAGE_BYTES * MAX_IMAGES)

export const imageSchema = z.strictObject({
  id: imageIdSchema,
  name: nameSchema(MAX_IMAGE_NAME_UNITS),
  type: imageTypeSchema,
  state: imageStateSchema,
  bytes: z.int().min(1).max(MAX_IMAGE_BYTES),
  width: imageSideSchema,
  height: imageSideSchema,
  url: httpUrlSchema,
  createdAt: timestampSchema,
  createdBy: operatorIdSchema,
})
export type Image = z.infer<typeof imageSchema>

export const imageUploadSchema = z.strictObject({
  name: nameSchema(MAX_IMAGE_NAME_UNITS),
  data: z.string().min(1),
})
export type ImageUpload = z.infer<typeof imageUploadSchema>

export const imageUploadResponseSchema = z.strictObject({ image: imageSchema, created: z.boolean() })
export type ImageUploadResponse = z.infer<typeof imageUploadResponseSchema>

export const imageListSchema = pageSchema(imageSchema).extend({
  usage: z.strictObject({ count: z.int().min(0).max(MAX_IMAGES), bytes: imageBytesSchema }),
  limits: z.strictObject({
    maxFileBytes: z.int().min(1).max(MAX_IMAGE_BYTES),
    maxSide: z.int().min(1).max(MAX_IMAGE_SIDE),
    maxPixels: z.int().min(1).max(MAX_IMAGE_PIXELS),
    maxCount: z.int().min(1).max(MAX_IMAGES),
    maxTotalBytes: z
      .int()
      .min(0)
      .max(MAX_IMAGE_TOTAL_MB * 1_048_576),
    types: z.array(imageTypeSchema).max(IMAGE_TYPES.length),
  }),
})
export type ImageList = z.infer<typeof imageListSchema>

export const imageListQuerySchema = querySchema(pageQueryShape)
export type ImageListQuery = z.infer<typeof imageListQuerySchema>

export const imageDeleteQuerySchema = querySchema({
  force: z.union([z.literal(true), z.literal('true').transform(() => true)]).optional(),
})
export type ImageDeleteQuery = z.infer<typeof imageDeleteQuerySchema>
