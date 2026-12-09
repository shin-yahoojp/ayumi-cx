import { describe, expect, it } from 'vitest'
import * as admin from '../../src/model/admin.js'
import {
  minimalCampaign,
  minimalDefinition,
  minimalProfile,
  minimalRule,
  minimalStoredEvent,
  minimalTargeting,
  validCampaign,
  validCampaignState,
  validDefinition,
  validLiveInfo,
  validProfile,
  validRule,
  validVariant,
} from './fixtures.js'
import {
  API_KEY_ID,
  AUDIT_ID,
  CAMPAIGN_ID,
  HASH,
  LATER,
  OPERATOR_ID,
  SEGMENT_ID,
  SESSION_ID,
  TIME,
  ULID,
  VARIANT_ID,
  VISITOR_ID,
  accepts,
  fromJson,
  rejects,
  rejectsUnknownKey,
  without,
} from './helpers.js'

const PASSWORD = 'correct horse battery'
const B64_32 = 'A'.repeat(43)
const ASSERTION = {
  id: B64_32,
  rawId: B64_32,
  type: 'public-key',
  response: { clientDataJSON: 'eyJ9', authenticatorData: 'A'.repeat(50), signature: 'MEUCIQ' },
}
const CREDENTIAL_TOKEN = 'T'.repeat(43)
const RECOVERY_CODES = Array.from({ length: 10 }, (_, index) => `ABCDEFGH2345672${index}`)
const policy = {
  assetOrigins: ['https://cdn.example.com'],
  linkSchemes: ['exampleapp'],
  allowHttpLinks: false,
}
const operator = {
  id: OPERATOR_ID,
  email: 'ada@example.com',
  displayName: 'Ada',
  role: 'owner',
  status: 'active',
  mfaEnrolled: true,
  createdAt: TIME,
  updatedAt: TIME,
  version: 1,
}
const segment = {
  id: SEGMENT_ID,
  name: 'Returning buyers',
  rule: minimalRule(),
  createdAt: TIME,
  updatedAt: TIME,
  createdBy: OPERATOR_ID,
  updatedBy: OPERATOR_ID,
  version: 1,
}
const apiKey = {
  id: API_KEY_ID,
  name: 'Backend',
  scopes: ['events:write'],
  createdBy: OPERATOR_ID,
  createdAt: TIME,
  expiresAt: LATER,
}
const auditEntry = {
  id: AUDIT_ID,
  seq: 1,
  at: TIME,
  actor: { type: 'operator', id: OPERATOR_ID, label: 'ada@example.com' },
  action: 'campaign.publish',
  outcome: 'success',
  requestId: 'req-1',
  prevHash: '0'.repeat(64),
  hash: HASH,
}

describe('meta and authentication', () => {
  it('accepts the meta response', () => {
    const meta = {
      environment: 'prod',
      kind: 'production',
      version: '1.0.0',
      timezone: 'Asia/Tokyo',
      mfa: 'required',
      approval: 'off',
      singleSignOn: 'on',
      passwordSignIn: 'off',
      push: 'on',
    }
    rejectsUnknownKey(admin.metaResponseSchema, meta)
    for (const key of Object.keys(meta)) rejects(admin.metaResponseSchema, without(meta, key))
    rejects(admin.metaResponseSchema, { ...meta, kind: 'live' })
    rejects(admin.metaResponseSchema, { ...meta, mfa: 'off' })
    rejects(admin.metaResponseSchema, { ...meta, approval: 'optional' })
    accepts(admin.environmentNameSchema, 'ab')
    accepts(admin.environmentNameSchema, `a${'b'.repeat(15)}`)
    rejects(admin.environmentNameSchema, `a${'b'.repeat(16)}`)
    rejects(admin.environmentNameSchema, 'a')
    rejects(admin.environmentNameSchema, 'Prod')
    rejects(admin.environmentNameSchema, 'prod-')
  })

  it('accepts a sign-in request and normalizes the e-mail address', () => {
    const login = { email: ' Ada@Example.com ', password: PASSWORD }
    expect(accepts(admin.loginRequestSchema, login)).toEqual({ email: 'ada@example.com', password: PASSWORD })
    rejectsUnknownKey(admin.loginRequestSchema, login)
    accepts(admin.loginRequestSchema, { ...login, password: 'p'.repeat(128) })
    rejects(admin.loginRequestSchema, { ...login, password: 'p'.repeat(129) })
    rejects(admin.loginRequestSchema, { ...login, password: '' })
    rejects(admin.loginRequestSchema, { ...login, email: 'ada' })
    rejects(admin.loginRequestSchema, { email: login.email })
    rejectsUnknownKey(admin.loginResponseSchema, { state: 'pending_mfa' })
    rejects(admin.loginResponseSchema, { state: 'signed_in' })
  })

  it('bounds the single sign-on start response and callback request', () => {
    rejectsUnknownKey(admin.ssoStartResponseSchema, { authorizationUrl: 'https://id.example.com/authorize' })
    rejects(admin.ssoStartResponseSchema, { authorizationUrl: '' })
    rejects(admin.ssoStartResponseSchema, { authorizationUrl: 'x'.repeat(8193) })
    const callback = { code: 'c0de.~-_/+=', state: 'a'.repeat(43) }
    expect(accepts(admin.ssoCallbackRequestSchema, callback)).toEqual(callback)
    rejectsUnknownKey(admin.ssoCallbackRequestSchema, callback)
    accepts(admin.ssoCallbackRequestSchema, { ...callback, code: 'c'.repeat(2048) })
    rejects(admin.ssoCallbackRequestSchema, { ...callback, code: 'c'.repeat(2049) })
    rejects(admin.ssoCallbackRequestSchema, { ...callback, code: '' })
    rejects(admin.ssoCallbackRequestSchema, { ...callback, code: 'with space' })
    rejects(admin.ssoCallbackRequestSchema, { ...callback, state: 'a'.repeat(42) })
    rejects(admin.ssoCallbackRequestSchema, { ...callback, state: `${'a'.repeat(42)}=` })
  })

  it('accepts the session response', () => {
    const session = {
      state: 'full',
      csrfToken: 'c'.repeat(43),
      expiresAt: LATER,
      operator: {
        id: OPERATOR_ID,
        email: 'ada@example.com',
        displayName: 'Ada',
        role: 'owner',
        mfaEnrolled: true,
        credentialsIssuedBy: OPERATOR_ID,
        credentialsIssuedAt: TIME,
        secondFactors: { totp: true, passkeys: 2 },
      },
      permissions: ['campaign:read', 'campaign:approve'],
      reauthUntil: LATER,
      approvalMode: 'two_person',
      identityVerification: 'required',
      contentPolicy: policy,
      sanitizerPolicyVersion: 1,
    }
    expect(accepts(admin.sessionResponseSchema, session)).toEqual(session)
    rejectsUnknownKey(admin.sessionResponseSchema, session)
    const minimal = {
      ...without(session, 'reauthUntil'),
      state: 'pending_mfa',
      permissions: [],
      operator: without(without(session.operator, 'credentialsIssuedBy'), 'credentialsIssuedAt'),
    }
    accepts(admin.sessionResponseSchema, minimal)
    const named = { ...session, operator: { ...session.operator, credentialsIssuedByName: 'Grace' } }
    expect(accepts(admin.sessionResponseSchema, named).operator.credentialsIssuedByName).toBe('Grace')
    const byEmail = {
      ...session,
      operator: { ...session.operator, credentialsIssuedByName: 'Grace@Example.com' },
    }
    expect(accepts(admin.sessionResponseSchema, byEmail).operator.credentialsIssuedByName).toBe(
      'Grace@Example.com',
    )
    rejects(admin.sessionResponseSchema, {
      ...minimal,
      operator: { ...minimal.operator, credentialsIssuedByName: 'Grace' },
    })
    rejects(admin.sessionResponseSchema, {
      ...session,
      operator: { ...session.operator, credentialsIssuedByName: '' },
    })
    rejects(admin.sessionResponseSchema, {
      ...session,
      operator: { ...session.operator, credentialsIssuedByName: 'G\u0007race' },
    })
    rejects(admin.sessionResponseSchema, {
      ...session,
      operator: { ...session.operator, credentialsIssuedByName: 'g'.repeat(255) },
    })
    rejects(admin.sessionResponseSchema, { ...session, operator: { ...session.operator, status: 'active' } })
    rejects(admin.sessionResponseSchema, { ...session, permissions: ['campaign:delete'] })
    rejects(admin.sessionResponseSchema, { ...session, approvalMode: 'required' })
    rejects(admin.sessionResponseSchema, { ...session, identityVerification: 'off' })
    rejects(admin.sessionResponseSchema, { ...session, csrfToken: '' })
    rejects(admin.sessionResponseSchema, { ...session, contentPolicy: { ...policy, extra: 1 } })
    for (const key of [
      'state',
      'csrfToken',
      'expiresAt',
      'operator',
      'permissions',
      'approvalMode',
      'contentPolicy',
    ]) {
      rejects(admin.sessionResponseSchema, without(session, key))
    }
  })

  it('accepts the second-factor requests and responses', () => {
    for (const schema of [admin.mfaVerifyRequestSchema, admin.mfaConfirmRequestSchema]) {
      rejectsUnknownKey(schema, { code: '123456' })
      accepts(schema, { code: 'ABCDEFGH23456723' })
      accepts(schema, { code: 'ABCD-EFGH-2345-6723' })
      rejects(schema, { code: '12345' })
      rejects(schema, { code: 'c'.repeat(41) })
      rejects(schema, { code: '123456\n' })
      rejects(schema, {})
    }
    rejectsUnknownKey(admin.mfaVerifyResponseSchema, { state: 'full' })
    rejects(admin.mfaVerifyResponseSchema, { state: 'pending_mfa' })
    const enroll = {
      secret: 'A'.repeat(32),
      otpauthUri: 'otpauth://totp/Ayumi:ada%40example.com?secret=AAAA',
    }
    rejectsUnknownKey(admin.mfaEnrollResponseSchema, enroll)
    rejects(admin.mfaEnrollResponseSchema, { ...enroll, secret: 'a'.repeat(32) })
    rejects(admin.mfaEnrollResponseSchema, { ...enroll, secret: 'A'.repeat(31) })
    rejects(admin.mfaEnrollResponseSchema, { ...enroll, otpauthUri: 'https://example.com/' })
    const confirm = { state: 'full', recoveryCodes: RECOVERY_CODES }
    rejectsUnknownKey(admin.mfaConfirmResponseSchema, confirm)
    rejects(admin.mfaConfirmResponseSchema, { ...confirm, recoveryCodes: RECOVERY_CODES.slice(1) })
    rejects(admin.mfaConfirmResponseSchema, {
      ...confirm,
      recoveryCodes: [...RECOVERY_CODES, RECOVERY_CODES[0]],
    })
    rejectsUnknownKey(admin.recoveryCodesResponseSchema, { recoveryCodes: RECOVERY_CODES })
    rejects(admin.recoveryCodesResponseSchema, { recoveryCodes: [] })
  })

  it('accepts re-authentication and a change of password', () => {
    rejectsUnknownKey(admin.reauthRequestSchema, { password: PASSWORD, code: '123456' })
    rejectsUnknownKey(admin.reauthRequestSchema, { password: PASSWORD, passkey: ASSERTION })
    rejects(admin.reauthRequestSchema, { password: PASSWORD, code: '123456', passkey: ASSERTION })
    accepts(admin.reauthRequestSchema, { password: PASSWORD })
    rejects(admin.reauthRequestSchema, { code: '123456' })
    rejects(admin.reauthRequestSchema, { password: 'p'.repeat(129) })
    rejectsUnknownKey(admin.reauthResponseSchema, { reauthUntil: LATER })
    rejects(admin.reauthResponseSchema, { reauthUntil: 'soon' })
    rejectsUnknownKey(admin.passwordChangeRequestSchema, { newPassword: PASSWORD })
    accepts(admin.passwordChangeRequestSchema, { newPassword: 'p'.repeat(12) })
    rejects(admin.passwordChangeRequestSchema, { newPassword: 'p'.repeat(11) })
    accepts(admin.passwordChangeRequestSchema, { newPassword: 'p'.repeat(128) })
    rejects(admin.passwordChangeRequestSchema, { newPassword: 'p'.repeat(129) })
  })

  it('accepts a passkey instead of a code, never both', () => {
    rejectsUnknownKey(admin.mfaVerifyRequestSchema, { passkey: ASSERTION })
    rejects(admin.mfaVerifyRequestSchema, { code: '123456', passkey: ASSERTION })
    rejects(admin.mfaVerifyRequestSchema, { passkey: { ...ASSERTION, extra: 1 } })
  })

  it('checks the JSON form of an authentication', () => {
    const response = ASSERTION.response
    rejectsUnknownKey(admin.authenticationResponseJsonSchema, ASSERTION)
    accepts(admin.authenticationResponseJsonSchema, {
      ...ASSERTION,
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: { ...response, userHandle: B64_32 },
    })
    rejects(admin.authenticationResponseJsonSchema, { ...ASSERTION, rawId: 'B'.repeat(43) })
    rejects(admin.authenticationResponseJsonSchema, { ...ASSERTION, type: 'password' })
    rejects(admin.authenticationResponseJsonSchema, { ...ASSERTION, authenticatorAttachment: 'other' })
    rejects(admin.authenticationResponseJsonSchema, { ...ASSERTION, response: { ...response, extra: 'AA' } })
    rejects(admin.authenticationResponseJsonSchema, {
      ...ASSERTION,
      response: { ...response, signature: 'a+b' },
    })
    rejects(admin.authenticationResponseJsonSchema, {
      ...ASSERTION,
      response: { ...response, signature: 'A' },
    })
    rejects(admin.authenticationResponseJsonSchema, {
      ...ASSERTION,
      response: { ...response, signature: 'A'.repeat(1367) },
    })
    rejects(admin.authenticationResponseJsonSchema, {
      ...ASSERTION,
      response: { ...response, authenticatorData: 'A'.repeat(48) },
    })
    rejects(admin.authenticationResponseJsonSchema, {
      ...ASSERTION,
      response: { ...response, userHandle: 'A'.repeat(87) },
    })
    rejects(admin.authenticationResponseJsonSchema, {
      ...ASSERTION,
      id: 'A'.repeat(21),
      rawId: 'A'.repeat(21),
    })
    rejects(admin.authenticationResponseJsonSchema, {
      ...ASSERTION,
      id: 'A'.repeat(1365),
      rawId: 'A'.repeat(1365),
    })
    const tooManyResults = Object.fromEntries(
      Array.from({ length: 17 }, (_, index) => [`e${String(index)}`, 1]),
    )
    rejects(admin.authenticationResponseJsonSchema, { ...ASSERTION, clientExtensionResults: tooManyResults })
    rejects(admin.authenticationResponseJsonSchema, {
      ...ASSERTION,
      clientExtensionResults: JSON.parse('{"__proto__":{"polluted":true}}') as unknown,
    })
  })

  it('checks a passkey registration', () => {
    const credential = {
      id: B64_32,
      rawId: B64_32,
      type: 'public-key',
      response: { clientDataJSON: 'eyJ9', attestationObject: 'oA', transports: ['internal', 'hybrid'] },
      clientExtensionResults: { credProps: { rk: true } },
    }
    const request = { name: 'Laptop', credential }
    rejectsUnknownKey(admin.passkeyRegistrationRequestSchema, request)
    expect(accepts(admin.passkeyRegistrationRequestSchema, { ...request, name: '  Laptop  ' }).name).toBe(
      'Laptop',
    )
    accepts(admin.passkeyRegistrationRequestSchema, {
      ...request,
      credential: {
        ...credential,
        response: {
          ...credential.response,
          authenticatorData: 'AA',
          publicKey: 'AA',
          publicKeyAlgorithm: -7,
        },
      },
    })
    rejects(admin.passkeyRegistrationRequestSchema, { ...request, name: '   ' })
    rejects(admin.passkeyRegistrationRequestSchema, { ...request, name: 'n'.repeat(65) })
    rejects(admin.passkeyRegistrationRequestSchema, { ...request, name: 'a\u0007b' })
    rejects(admin.passkeyRegistrationRequestSchema, {
      ...request,
      credential: { ...credential, response: { ...credential.response, transports: Array(9).fill('usb') } },
    })
    rejects(admin.passkeyRegistrationRequestSchema, {
      ...request,
      credential: { ...credential, response: { ...credential.response, transports: ['USB'] } },
    })
    rejects(admin.passkeyRegistrationRequestSchema, {
      ...request,
      credential: {
        ...credential,
        response: { ...credential.response, attestationObject: 'A'.repeat(21_847) },
      },
    })
    rejects(admin.passkeyRegistrationRequestSchema, {
      ...request,
      credential: { ...credential, response: { ...credential.response, clientDataJSON: 'A'.repeat(5463) } },
    })
  })

  it('accepts the passkey list, options and registration response', () => {
    const passkey = { id: `pk_${ULID}`, name: 'Laptop', createdAt: TIME, lastUsedAt: LATER, backedUp: false }
    rejectsUnknownKey(admin.passkeySchema, passkey)
    rejects(admin.passkeySchema, { ...passkey, id: `key_${ULID}` })
    accepts(admin.passkeysResponseSchema, { items: Array(10).fill(passkey) })
    rejects(admin.passkeysResponseSchema, { items: Array(11).fill(passkey) })
    const registered = { state: 'full', passkey, recoveryCodes: RECOVERY_CODES }
    rejectsUnknownKey(admin.passkeyRegistrationResponseSchema, registered)
    accepts(admin.passkeyRegistrationResponseSchema, { state: 'full', passkey })
    const creation = {
      rp: { id: 'console.example.com', name: 'Ayumi prod' },
      user: { id: B64_32, name: 'ada@example.com', displayName: 'Ada' },
      challenge: B64_32,
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -8 },
        { type: 'public-key', alg: -257 },
      ],
      timeout: 300_000,
      excludeCredentials: [{ type: 'public-key', id: B64_32, transports: ['usb'] }],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      attestation: 'none',
    }
    rejectsUnknownKey(admin.passkeyCreationOptionsSchema, creation)
    rejects(admin.passkeyCreationOptionsSchema, { ...creation, attestation: 'direct' })
    rejects(admin.passkeyCreationOptionsSchema, {
      ...creation,
      pubKeyCredParams: [{ type: 'public-key', alg: -35 }],
    })
    rejects(admin.passkeyCreationOptionsSchema, { ...creation, challenge: 'A'.repeat(42) })
    const request = {
      challenge: B64_32,
      timeout: 300_000,
      rpId: 'console.example.com',
      userVerification: 'preferred',
      allowCredentials: [{ type: 'public-key', id: B64_32 }],
    }
    rejectsUnknownKey(admin.passkeyRequestOptionsSchema, request)
    rejects(admin.passkeyRequestOptionsSchema, { ...request, allowCredentials: [] })
    accepts(admin.passkeyCreationOptionsResponseSchema, { publicKey: creation })
    accepts(admin.passkeyRequestOptionsResponseSchema, { publicKey: request })
  })

  it('accepts the list of sessions', () => {
    const session = { id: SESSION_ID, createdAt: TIME, lastSeenAt: TIME, expiresAt: LATER, current: true }
    rejectsUnknownKey(admin.operatorSessionSchema, session)
    for (const key of Object.keys(session)) rejects(admin.operatorSessionSchema, without(session, key))
    rejects(admin.operatorSessionSchema, { ...session, id: OPERATOR_ID })
    rejectsUnknownKey(admin.operatorSessionsResponseSchema, { items: [session] })
    rejects(admin.operatorSessionsResponseSchema, { items: [{ ...session, token: 'x' }] })
  })

  it('accepts credential tokens only in their random form', () => {
    rejectsUnknownKey(admin.tokenInspectRequestSchema, { token: CREDENTIAL_TOKEN })
    accepts(admin.tokenInspectRequestSchema, { token: 'a'.repeat(64) })
    rejects(admin.tokenInspectRequestSchema, { token: 't'.repeat(31) })
    rejects(admin.tokenInspectRequestSchema, { token: 't'.repeat(129) })
    rejects(admin.tokenInspectRequestSchema, { token: `${'t'.repeat(42)}/` })
    const inspected = { kind: 'invitation', email: 'ada@example.com', expiresAt: LATER }
    rejectsUnknownKey(admin.tokenInspectResponseSchema, inspected)
    accepts(admin.tokenInspectResponseSchema, { ...inspected, kind: 'reset' })
    rejects(admin.tokenInspectResponseSchema, { ...inspected, kind: 'session' })
    const redeem = { token: CREDENTIAL_TOKEN, password: PASSWORD, displayName: 'Ada' }
    rejectsUnknownKey(admin.tokenRedeemRequestSchema, redeem)
    accepts(admin.tokenRedeemRequestSchema, without(redeem, 'displayName'))
    rejects(admin.tokenRedeemRequestSchema, { ...redeem, password: 'short' })
    rejects(admin.tokenRedeemRequestSchema, { ...redeem, displayName: 'n'.repeat(81) })
    rejects(admin.tokenRedeemRequestSchema, without(redeem, 'token'))
    rejectsUnknownKey(admin.tokenRedeemResponseSchema, { email: 'ada@example.com' })
  })
})

describe('campaign endpoints', () => {
  const input = { name: 'Spring welcome', description: 'Greeting', definition: validDefinition(), version: 3 }

  it('accepts a campaign input with and without ids and version', () => {
    rejectsUnknownKey(admin.campaignInputSchema, input)
    const fresh = {
      name: 'New',
      definition: { ...minimalDefinition(), variants: [without(validVariant(), 'id')] },
    }
    const parsed = accepts(admin.campaignInputSchema, fresh)
    expect(parsed.definition.priority).toBe(500)
    expect(parsed.definition.coexistence).toBe('exclusive')
    rejects(admin.campaignInputSchema, without(input, 'name'))
    rejects(admin.campaignInputSchema, without(input, 'definition'))
    rejects(admin.campaignInputSchema, { ...input, name: 'n'.repeat(121) })
    rejects(admin.campaignInputSchema, { ...input, description: 'd'.repeat(501) })
    rejects(admin.campaignInputSchema, { ...input, version: 0 })
    rejects(admin.campaignInputSchema, { ...input, status: 'published' })
    rejects(admin.campaignInputSchema, { ...input, definition: { ...validDefinition(), extra: 1 } })
  })

  it('requires the version for an update', () => {
    rejectsUnknownKey(admin.campaignUpdateRequestSchema, input)
    rejects(admin.campaignUpdateRequestSchema, without(input, 'version'))
  })

  it('accepts action inputs and requires a note for a rejection', () => {
    rejectsUnknownKey(admin.actionInputSchema, { version: 2, note: 'Looks good' })
    accepts(admin.actionInputSchema, { version: 2 })
    rejects(admin.actionInputSchema, { note: 'x' })
    accepts(admin.actionInputSchema, { version: 2, note: 'n'.repeat(500) })
    rejects(admin.actionInputSchema, { version: 2, note: 'n'.repeat(501) })
    rejects(admin.actionInputSchema, { version: 2, note: '' })
    rejects(admin.actionInputSchema, { version: 2, note: '   ' })
    rejectsUnknownKey(admin.rejectRequestSchema, { version: 2, note: 'Too long' })
    rejects(admin.rejectRequestSchema, { version: 2 })
  })

  it('accepts the campaign responses', () => {
    rejectsUnknownKey(admin.campaignResponseSchema, { campaign: validCampaign() })
    rejects(admin.campaignResponseSchema, {})
    const report = {
      variantId: VARIANT_ID,
      field: 'html',
      removed: [{ kind: 'element', name: 'script', count: 2 }],
    }
    rejectsUnknownKey(admin.sanitizationReportSchema, report)
    rejects(admin.sanitizationReportSchema, { ...report, field: 'js' })
    rejects(admin.sanitizationReportSchema, {
      ...report,
      removed: [{ kind: 'element', name: 'script', count: 0 }],
    })
    const written = { campaign: minimalCampaign(), sanitization: [report] }
    rejectsUnknownKey(admin.campaignWriteResponseSchema, written)
    accepts(admin.campaignWriteResponseSchema, { ...written, sanitization: [] })
    rejects(admin.campaignWriteResponseSchema, without(written, 'sanitization'))
  })

  it('accepts a campaign summary and its page', () => {
    const summary = {
      id: CAMPAIGN_ID,
      name: 'Spring welcome',
      description: 'Greeting',
      status: 'published',
      priority: 500,
      platforms: ['web'],
      triggerType: 'scroll',
      variantCount: 2,
      holdout: 1000,
      position: 'bottom-right',
      hasUnpublishedChanges: true,
      live: validLiveInfo(),
      review: { submittedBy: OPERATOR_ID, submittedAt: TIME, definitionHash: HASH, fromStatus: 'draft' },
      updatedAt: TIME,
      updatedBy: OPERATOR_ID,
      version: 5,
    }
    rejectsUnknownKey(admin.campaignSummarySchema, summary)
    accepts(admin.campaignSummarySchema, without(without(without(summary, 'live'), 'review'), 'description'))
    rejects(admin.campaignSummarySchema, { ...summary, triggerType: 'hover' })
    rejects(admin.campaignSummarySchema, { ...summary, variantCount: 6 })
    rejects(admin.campaignSummarySchema, { ...summary, variantCount: 0 })
    rejects(admin.campaignSummarySchema, { ...summary, holdout: 10_001 })
    rejects(admin.campaignSummarySchema, { ...summary, priority: 1001 })
    rejects(admin.campaignSummarySchema, { ...summary, platforms: [] })
    accepts(admin.campaignSummarySchema, { ...summary, position: null })
    rejects(admin.campaignSummarySchema, { ...summary, position: 'middle' })
    rejects(admin.campaignSummarySchema, without(summary, 'position'))
    rejectsUnknownKey(admin.campaignSummaryPageSchema, { items: [summary], nextCursor: null })
    const counts = { draft: 3, in_review: 0, published: 2, paused: 1 }
    accepts(admin.campaignSummaryPageSchema, { items: [summary], nextCursor: null, counts })
    accepts(admin.campaignSummaryPageSchema, { items: [summary], nextCursor: null })
    rejects(admin.campaignSummaryPageSchema, {
      items: [],
      nextCursor: null,
      counts: { ...counts, archived: 4 },
    })
    rejects(admin.campaignSummaryPageSchema, {
      items: [],
      nextCursor: null,
      counts: { ...counts, draft: null },
    })
    rejects(admin.campaignSummaryPageSchema, {
      items: [],
      nextCursor: null,
      counts: without(counts, 'paused'),
    })
    rejects(admin.campaignSummaryPageSchema, {
      items: [],
      nextCursor: null,
      counts: { ...counts, draft: -1 },
    })
    rejects(admin.campaignSummaryPageSchema, { items: [], nextCursor: null, counts: { ...counts, live: 1 } })
  })

  it('reads the list query', () => {
    expect(accepts(admin.campaignListQuerySchema, {})).toEqual({ limit: 50 })
    expect(accepts(admin.campaignListQuerySchema, { status: 'draft', q: 'spring', limit: '10' })).toEqual({
      status: 'draft',
      q: 'spring',
      limit: 10,
    })
    expect(accepts(admin.campaignListQuerySchema, { status: '', q: '' })).toEqual({ limit: 50 })
    rejects(admin.campaignListQuerySchema, { status: 'live' })
    rejects(admin.campaignListQuerySchema, { q: 'q'.repeat(121) })
    rejects(admin.campaignListQuerySchema, { sort: 'name' })
    expect(accepts(admin.campaignListQuerySchema, { counts: 'true' })).toEqual({ limit: 50, counts: true })
    expect(accepts(admin.campaignListQuerySchema, { counts: 'false' })).toEqual({ limit: 50, counts: false })
    expect(accepts(admin.campaignListQuerySchema, { counts: '' })).toEqual({ limit: 50 })
    rejects(admin.campaignListQuerySchema, { counts: '1' })
    rejects(admin.campaignListQuerySchema, { counts: 'yes' })
  })

  it('accepts a live snapshot and parses its segment rules without a prototype', () => {
    const snapshot = {
      definition: validDefinition(),
      segments: { [SEGMENT_ID]: validRule() },
      live: validLiveInfo(),
    }
    const parsed = accepts(admin.liveSnapshotSchema, snapshot)
    expect(Object.getPrototypeOf(parsed.segments)).toBeNull()
    rejectsUnknownKey(admin.liveSnapshotSchema, snapshot)
    accepts(admin.liveSnapshotSchema, { ...snapshot, segments: {} })
    rejects(admin.liveSnapshotSchema, { ...snapshot, segments: { welcome: validRule() } })
    rejects(admin.liveSnapshotSchema, { ...snapshot, segments: { [SEGMENT_ID]: null } })
    for (const key of ['__proto__', 'prototype', 'constructor']) {
      rejects(admin.liveSnapshotSchema, {
        ...snapshot,
        segments: fromJson(`{"${key}":${JSON.stringify(minimalRule())}}`),
      })
    }
    const many = Object.fromEntries(
      Array.from({ length: 21 }, (_, index) => [
        `seg_${ULID.slice(0, 24)}${String(index).padStart(2, '0')}`,
        minimalRule(),
      ]),
    )
    rejects(admin.liveSnapshotSchema, { ...snapshot, segments: many })
  })

  it('binds a preview code to a variant', () => {
    const request = { variantId: VARIANT_ID, code: 'ABCDEFGHJK' }
    rejectsUnknownKey(admin.previewRequestSchema, request)
    rejects(admin.previewRequestSchema, { ...request, code: 'ABCDE-FGHJK' })
    rejects(admin.previewRequestSchema, { ...request, code: 'abcdefghjk' })
    rejects(admin.previewRequestSchema, { ...request, variantId: 'holdout' })
    rejectsUnknownKey(admin.previewResponseSchema, { expiresAt: LATER })
  })

  it('accepts explain requests and responses', () => {
    const request = {
      subject: { visitorId: VISITOR_ID },
      platform: 'web',
      deviceType: 'mobile',
      location: { kind: 'page', page: { url: 'https://example.com/' } },
      target: 'working',
    }
    rejectsUnknownKey(admin.explainRequestSchema, request)
    accepts(admin.explainRequestSchema, {
      subject: { userId: 'user-123' },
      platform: 'ios',
      location: { kind: 'screen', screen: { name: 'Home' } },
    })
    rejects(admin.explainRequestSchema, {
      ...request,
      subject: { visitorId: VISITOR_ID, userId: 'user-123' },
    })
    rejects(admin.explainRequestSchema, { ...request, platform: 'server' })
    rejects(admin.explainRequestSchema, { ...request, target: 'draft' })
    rejects(admin.explainRequestSchema, {
      ...request,
      location: { kind: 'page', page: { url: 'https://example.com/', extra: 1 } },
    })
    rejects(admin.explainRequestSchema, without(request, 'location'))
    rejectsUnknownKey(admin.explainResponseSchema, { outcome: 'eligible', arm: VARIANT_ID })
    accepts(admin.explainResponseSchema, { outcome: 'eligible', arm: 'holdout' })
    for (const reason of admin.EXPLAIN_REASONS) {
      accepts(admin.explainResponseSchema, { outcome: 'skipped', reason, detail: 'maxImpressionsPerDay' })
    }
    expect(admin.EXPLAIN_REASONS).toHaveLength(12)
    rejects(admin.explainResponseSchema, { outcome: 'skipped', reason: 'unknown' })
    rejects(admin.explainResponseSchema, { outcome: 'maybe' })
    rejects(admin.explainResponseSchema, { outcome: 'skipped', detail: 'd'.repeat(201) })
  })
})

describe('segment endpoints', () => {
  it('accepts create and update requests', () => {
    const create = { name: 'Returning buyers', description: 'Twice or more', rule: validRule() }
    rejectsUnknownKey(admin.segmentCreateRequestSchema, create)
    accepts(admin.segmentCreateRequestSchema, { name: 'A', rule: minimalRule() })
    rejects(admin.segmentCreateRequestSchema, { ...create, version: 1 })
    rejects(admin.segmentCreateRequestSchema, { ...create, name: 'n'.repeat(121) })
    rejects(admin.segmentCreateRequestSchema, without(create, 'rule'))
    rejectsUnknownKey(admin.segmentUpdateRequestSchema, { ...create, version: 2 })
    rejects(admin.segmentUpdateRequestSchema, create)
  })

  it('accepts the segment responses', () => {
    rejectsUnknownKey(admin.segmentResponseSchema, { segment })
    const usage = {
      campaignId: CAMPAIGN_ID,
      name: 'Spring welcome',
      status: 'published',
      working: true,
      live: true,
      liveRuleDiffers: false,
    }
    rejectsUnknownKey(admin.segmentUsageSchema, usage)
    for (const key of Object.keys(usage)) rejects(admin.segmentUsageSchema, without(usage, key))
    rejectsUnknownKey(admin.segmentDetailResponseSchema, { segment, usedBy: [usage] })
    rejects(admin.segmentDetailResponseSchema, { segment })
    rejectsUnknownKey(admin.segmentPageSchema, { items: [segment], nextCursor: 'next' })
  })

  it('reads the version of a deletion from the query', () => {
    expect(accepts(admin.segmentDeleteQuerySchema, { version: '3' })).toEqual({ version: 3 })
    rejects(admin.segmentDeleteQuerySchema, {})
    rejects(admin.segmentDeleteQuerySchema, { version: '0' })
    rejects(admin.segmentDeleteQuerySchema, { version: 'three' })
  })

  it('accepts the event-name registry', () => {
    const names = { items: [{ name: 'purchase', source: 'referenced', firstSeenAt: TIME }] }
    rejectsUnknownKey(admin.eventNamesResponseSchema, names)
    rejects(admin.eventNamesResponseSchema, { items: [{ name: 'purchase', source: 'referenced' }] })
  })
})

describe('analytics, feed and profile endpoints', () => {
  it('reads the report query', () => {
    expect(accepts(admin.campaignReportQuerySchema, {})).toEqual({})
    expect(
      accepts(admin.campaignReportQuerySchema, {
        revision: '2',
        from: '2026-11-01',
        to: '2026-12-01',
        format: 'csv',
      }),
    ).toEqual({ revision: 2, from: '2026-11-01', to: '2026-12-01', format: 'csv' })
    rejects(admin.campaignReportQuerySchema, { revision: '0' })
    rejects(admin.campaignReportQuerySchema, { revision: '1000000' })
    rejects(admin.campaignReportQuerySchema, { format: 'xlsx' })
    rejects(admin.campaignReportQuerySchema, { from: '2026-08-01', to: '2026-12-01' })
    rejects(admin.campaignReportQuerySchema, { from: '2026-12-02', to: '2026-12-01' })
  })

  it('accepts the feed endpoints', () => {
    rejectsUnknownKey(admin.feedWatchResponseSchema, { until: LATER })
    expect(accepts(admin.feedQuerySchema, { type: 'custom', name: 'purchase', limit: '20' })).toEqual({
      type: 'custom',
      name: 'purchase',
      limit: 20,
    })
    expect(accepts(admin.feedQuerySchema, { type: '', name: '' })).toEqual({ limit: 50 })
    rejects(admin.feedQuerySchema, { type: 'purchase' })
    rejects(admin.feedQuerySchema, { name: 'not a name' })
    rejectsUnknownKey(admin.storedEventPageSchema, { items: [minimalStoredEvent()], nextCursor: null })
  })

  it('accepts a profile lookup', () => {
    rejectsUnknownKey(admin.profileLookupRequestSchema, { subject: { userId: 'user-123' } })
    rejects(admin.profileLookupRequestSchema, { subject: {} })
    rejects(admin.profileLookupRequestSchema, { visitorId: VISITOR_ID })
    const device = { visitorId: VISITOR_ID, linkedAt: TIME, merged: true }
    const response = {
      handle: 'h'.repeat(120),
      profile: validProfile(),
      linked: true,
      devices: [device],
      moreDevices: false,
      segments: [{ id: SEGMENT_ID, name: 'Returning buyers', matches: true }],
      campaigns: [{ campaignId: CAMPAIGN_ID, name: 'Spring welcome', state: validCampaignState() }],
    }
    rejectsUnknownKey(admin.profileLookupResponseSchema, response)
    accepts(admin.profileLookupResponseSchema, {
      ...response,
      profile: minimalProfile(),
      devices: [],
      segments: [],
      campaigns: [],
    })
    const fill = <T>(item: T, count: number): T[] => Array.from({ length: count }, () => item)
    accepts(admin.profileLookupResponseSchema, { ...response, devices: fill(device, 20) })
    rejects(admin.profileLookupResponseSchema, { ...response, devices: fill(device, 21) })
    rejects(admin.profileLookupResponseSchema, { ...response, handle: '' })
    rejects(admin.profileLookupResponseSchema, { ...response, segments: [{ id: SEGMENT_ID, name: 'x' }] })
    for (const key of Object.keys(response))
      rejects(admin.profileLookupResponseSchema, without(response, key))
  })

  it('accepts the history, export and erasure requests', () => {
    const handle = 'opaque-handle'
    expect(accepts(admin.profileEventsRequestSchema, { handle })).toEqual({ handle, limit: 50 })
    rejectsUnknownKey(admin.profileEventsRequestSchema, { handle, limit: 100, cursor: 'c' })
    rejects(admin.profileEventsRequestSchema, { handle, limit: 101 })
    rejects(admin.profileEventsRequestSchema, { handle, limit: 0 })
    rejects(admin.profileEventsRequestSchema, { limit: 10 })
    for (const schema of [admin.profileExportRequestSchema, admin.profileEraseRequestSchema]) {
      rejectsUnknownKey(schema, { handle, cursor: 'c' })
      accepts(schema, { handle })
      rejects(schema, { cursor: 'c' })
      rejects(schema, { handle: 'h'.repeat(1025) })
      rejects(schema, { handle, visitorId: VISITOR_ID })
    }
    const page = {
      profile: minimalProfile(),
      devices: [{ visitorId: VISITOR_ID, linkedAt: TIME, merged: false }],
      events: [minimalStoredEvent()],
      nextCursor: 'next',
    }
    rejectsUnknownKey(admin.profileExportPageSchema, page)
    accepts(admin.profileExportPageSchema, { events: [], nextCursor: null })
    rejects(admin.profileExportPageSchema, { events: [] })
    const erased = { done: false, cursor: 'next', erased: 120 }
    rejectsUnknownKey(admin.profileEraseResponseSchema, erased)
    accepts(admin.profileEraseResponseSchema, { done: true, cursor: null, erased: 0 })
    rejects(admin.profileEraseResponseSchema, { ...erased, erased: -1 })
    rejects(admin.profileEraseResponseSchema, without(erased, 'cursor'))
  })
})

describe('operator, API key and audit endpoints', () => {
  it('accepts the operator endpoints', () => {
    rejectsUnknownKey(admin.operatorsResponseSchema, { items: [operator] })
    const invitation = { email: 'Grace@Example.org', role: 'editor', displayName: 'Grace' }
    expect(accepts(admin.invitationRequestSchema, invitation).email).toBe('grace@example.org')
    rejectsUnknownKey(admin.invitationRequestSchema, invitation)
    accepts(admin.invitationRequestSchema, without(invitation, 'displayName'))
    rejects(admin.invitationRequestSchema, { ...invitation, role: 'root' })
    rejects(admin.invitationRequestSchema, without(invitation, 'role'))
    const invited = {
      operator: { ...operator, status: 'invited' },
      token: CREDENTIAL_TOKEN,
      expiresAt: LATER,
    }
    rejectsUnknownKey(admin.invitationResponseSchema, invited)
    rejects(admin.invitationResponseSchema, without(invited, 'token'))
    rejectsUnknownKey(admin.operatorResponseSchema, { operator })
    rejectsUnknownKey(admin.resetCredentialsResponseSchema, { token: CREDENTIAL_TOKEN, expiresAt: LATER })
    rejects(admin.resetCredentialsResponseSchema, { token: 'short', expiresAt: LATER })
  })

  it('accepts a change of role or status and nothing else', () => {
    rejectsUnknownKey(admin.operatorPatchRequestSchema, { role: 'viewer', status: 'disabled', version: 2 })
    accepts(admin.operatorPatchRequestSchema, { role: 'viewer', version: 2 })
    accepts(admin.operatorPatchRequestSchema, { status: 'active', version: 2 })
    rejects(admin.operatorPatchRequestSchema, { version: 2 })
    rejects(admin.operatorPatchRequestSchema, { role: 'viewer' })
    rejects(admin.operatorPatchRequestSchema, { status: 'invited', version: 2 })
    rejects(admin.operatorPatchRequestSchema, { role: 'root', version: 2 })
    rejects(admin.operatorPatchRequestSchema, { role: 'viewer', version: 2, email: 'x@example.com' })
    rejects(admin.operatorPatchRequestSchema, { role: 'viewer', version: 2, mfaEnrolled: false })
  })

  it('accepts the API key endpoints', () => {
    rejectsUnknownKey(admin.apiKeysResponseSchema, { items: [apiKey] })
    const create = { name: 'Backend', scopes: ['events:write'], expiresInDays: 90 }
    rejectsUnknownKey(admin.apiKeyCreateRequestSchema, create)
    accepts(admin.apiKeyCreateRequestSchema, { ...create, expiresInDays: 1 })
    accepts(admin.apiKeyCreateRequestSchema, { ...create, expiresInDays: 365 })
    rejects(admin.apiKeyCreateRequestSchema, { ...create, expiresInDays: 366 })
    rejects(admin.apiKeyCreateRequestSchema, { ...create, expiresInDays: 0 })
    rejects(admin.apiKeyCreateRequestSchema, { ...create, expiresInDays: 1.5 })
    rejects(admin.apiKeyCreateRequestSchema, { ...create, scopes: [] })
    rejects(admin.apiKeyCreateRequestSchema, { ...create, scopes: ['campaign:write'] })
    rejects(admin.apiKeyCreateRequestSchema, { ...create, name: '' })
    rejects(admin.apiKeyCreateRequestSchema, without(create, 'expiresInDays'))
    const created = { apiKey, secret: `ayk_${ULID}_${'s'.repeat(43)}` }
    rejectsUnknownKey(admin.apiKeyCreateResponseSchema, created)
    rejects(admin.apiKeyCreateResponseSchema, { ...created, secret: 'plain' })
  })

  it('accepts the audit endpoints', () => {
    rejectsUnknownKey(admin.auditEntryPageSchema, { items: [auditEntry], nextCursor: null })
    expect(accepts(admin.auditLogQuerySchema, { action: 'campaign.publish', actor: OPERATOR_ID })).toEqual({
      action: 'campaign.publish',
      actor: OPERATOR_ID,
      limit: 50,
    })
    expect(accepts(admin.auditLogQuerySchema, { action: '', actor: '' })).toEqual({ limit: 50 })
    rejects(admin.auditLogQuerySchema, { action: 'has space' })
    rejects(admin.auditLogQuerySchema, { actor: 'a'.repeat(129) })
    expect(accepts(admin.auditVerifyQuerySchema, { fromSeq: '0', limit: '1000' })).toEqual({
      fromSeq: 0,
      limit: 1000,
    })
    expect(accepts(admin.auditVerifyQuerySchema, {})).toEqual({})
    rejects(admin.auditVerifyQuerySchema, { limit: '1001' })
    rejects(admin.auditVerifyQuerySchema, { limit: '0' })
    rejects(admin.auditVerifyQuerySchema, { fromSeq: '-1' })
    rejects(admin.auditVerifyQuerySchema, { fromSeq: '1000000000000' })
  })
})

describe('settings, export and import', () => {
  const settings = {
    environment: 'prod',
    kind: 'production',
    cloud: 'aws',
    region: 'ap-northeast-1',
    version: '1.0.0',
    publicUrl: 'https://ayumi.example.com',
    timezone: 'Asia/Tokyo',
    storage: 'dynamodb',
    mfa: 'required',
    approval: 'required',
    identityVerification: 'required',
    edge: 'required',
    liveFeed: 'on',
    retention: { eventDays: 180, profileDays: 395 },
    allowedOrigins: ['https://www.example.com'],
    assetOrigins: ['https://cdn.example.com'],
    linkSchemes: ['exampleapp'],
    allowHttpLinks: false,
    piiKeys: ['member_code'],
    piiPlainKeys: ['first_name'],
    urlQueryAllowlist: ['utm_source'],
    urlPathRedact: ['/orders/*'],
    clientKeys: { web: `ck_web_${'a'.repeat(32)}`, ios: `ck_ios_${'b'.repeat(32)}` },
    webClient: {
      version: '1.2.0',
      url: 'https://ayumi.example.com/ayumi-1.2.0.js',
      integrity: `sha384-${'A'.repeat(64)}`,
      aliasUrl: 'https://ayumi.example.com/ayumi.js',
    },
    push: {
      configured: true,
      projectId: 'example-project',
      credentials: 'aws',
      tickMinutes: 1,
      dailyLimit: 50_000,
      maxDevices: 200_000,
    },
  }

  it('accepts the settings response', () => {
    expect(accepts(admin.settingsResponseSchema, settings)).toEqual(settings)
    rejectsUnknownKey(admin.settingsResponseSchema, settings)
    accepts(admin.settingsResponseSchema, { ...without(settings, 'region'), clientKeys: {} })
    for (const key of Object.keys(without(settings, 'region'))) {
      rejects(admin.settingsResponseSchema, without(settings, key))
    }
  })

  it('never carries a secret and bounds its values', () => {
    for (const key of ['masterSecret', 'tokenSecret', 'identitySecret', 'edgeSecret']) {
      rejects(admin.settingsResponseSchema, { ...settings, [key]: 'x' })
    }
    rejects(admin.settingsResponseSchema, { ...settings, cloud: 'onprem' })
    rejects(admin.settingsResponseSchema, { ...settings, storage: 'postgres' })
    rejects(admin.settingsResponseSchema, { ...settings, edge: 'optional' })
    rejects(admin.settingsResponseSchema, { ...settings, liveFeed: 'yes' })
    rejects(admin.settingsResponseSchema, { ...settings, retention: { eventDays: 0, profileDays: 395 } })
    rejects(admin.settingsResponseSchema, { ...settings, retention: { eventDays: 3651, profileDays: 395 } })
    rejects(admin.settingsResponseSchema, { ...settings, retention: { eventDays: 180, profileDays: 29 } })
    rejects(admin.settingsResponseSchema, { ...settings, retention: { eventDays: 180, profileDays: 3651 } })
    rejects(admin.settingsResponseSchema, { ...settings, clientKeys: { web: 'secret' } })
    rejects(admin.settingsResponseSchema, { ...settings, clientKeys: { server: `ck_web_${'a'.repeat(32)}` } })
    rejects(admin.settingsResponseSchema, { ...settings, linkSchemes: ['Bad Scheme'] })
    rejects(admin.settingsResponseSchema, { ...settings, publicUrl: 'ayumi.example.com' })
    rejects(admin.settingsResponseSchema, {
      ...settings,
      webClient: { ...settings.webClient, integrity: 'sha256-x' },
    })
    rejects(admin.settingsResponseSchema, { ...settings, webClient: without(settings.webClient, 'aliasUrl') })
  })

  it('exports 1-50 distinct campaigns', () => {
    const ids = (count: number): string[] =>
      Array.from({ length: count }, (_, index) => `cmp_${ULID.slice(0, 24)}${String(index).padStart(2, '0')}`)
    rejectsUnknownKey(admin.exportRequestSchema, { campaignIds: [CAMPAIGN_ID] })
    accepts(admin.exportRequestSchema, { campaignIds: ids(50) })
    rejects(admin.exportRequestSchema, { campaignIds: ids(51) })
    rejects(admin.exportRequestSchema, { campaignIds: [] })
    rejects(admin.exportRequestSchema, { campaignIds: [CAMPAIGN_ID, CAMPAIGN_ID] })
    rejects(admin.exportRequestSchema, { campaignIds: ['campaign-1'] })
  })

  const bundleSegment = { ref: 'buyers', name: 'Returning buyers', description: 'Twice', rule: validRule() }
  const bundleCampaign = {
    name: 'Spring welcome',
    description: 'Greeting',
    definition: {
      ...validDefinition(),
      targeting: {
        ...minimalTargeting(),
        segments: { include: ['buyers'], includeMode: 'any', exclude: [] },
      },
    },
  }
  const bundle = {
    format: 'ayumi-import',
    version: 1,
    generatedAt: TIME,
    segments: [bundleSegment],
    campaigns: [bundleCampaign],
  }

  it('accepts an import bundle', () => {
    accepts(admin.importBundleSchema, bundle)
    rejectsUnknownKey(admin.importBundleSchema, bundle)
    accepts(admin.importBundleSchema, { ...bundle, segments: [], campaigns: [] })
    for (const key of Object.keys(bundle)) rejects(admin.importBundleSchema, without(bundle, key))
    rejects(admin.importBundleSchema, { ...bundle, format: 'other' })
    rejects(admin.importBundleSchema, { ...bundle, version: 2 })
  })

  it('bounds a bundle and resolves its segment references', () => {
    const segments = (count: number): unknown[] =>
      Array.from({ length: count }, (_, index) => ({ ...bundleSegment, ref: `s${index}` }))
    const campaigns = (count: number): unknown[] =>
      Array.from({ length: count }, () => ({ name: 'C', definition: minimalDefinition() }))
    accepts(admin.importBundleSchema, { ...bundle, segments: segments(100), campaigns: campaigns(50) })
    rejects(admin.importBundleSchema, { ...bundle, segments: segments(101), campaigns: [] })
    rejects(admin.importBundleSchema, { ...bundle, segments: [], campaigns: campaigns(51) })
    rejects(admin.importBundleSchema, { ...bundle, segments: [bundleSegment, bundleSegment] })
    rejects(admin.importBundleSchema, { ...bundle, segments: [] })
    rejects(admin.importBundleSchema, { ...bundle, campaigns: [{ ...bundleCampaign, version: 1 }] })
    rejects(admin.importBundleSchema, { ...bundle, campaigns: [{ ...bundleCampaign, status: 'published' }] })
    rejects(admin.importBundleSchema, { ...bundle, segments: [{ ...bundleSegment, id: SEGMENT_ID }] })
    rejects(admin.importBundleSchema, { ...bundle, segments: [{ ...bundleSegment, ref: 'has space' }] })
  })

  it('reads the dry-run flag and accepts the result', () => {
    expect(accepts(admin.importQuerySchema, { dryRun: 'true' })).toEqual({ dryRun: true })
    expect(accepts(admin.importQuerySchema, {})).toEqual({})
    rejects(admin.importQuerySchema, { dryRun: 'yes' })
    const result = {
      dryRun: false,
      segments: [{ ref: 'buyers', name: 'Returning buyers', action: 'create', id: SEGMENT_ID }],
      campaigns: [
        {
          name: 'Spring welcome',
          id: CAMPAIGN_ID,
          sanitization: [],
          problems: [{ path: 'definition.trigger', message: 'a scroll trigger targets the web only' }],
        },
      ],
    }
    rejectsUnknownKey(admin.importResultSchema, result)
    accepts(admin.importResultSchema, {
      dryRun: true,
      segments: [{ ref: 'buyers', name: 'Returning buyers', action: 'reuse' }],
      campaigns: [{ name: 'Spring welcome', sanitization: [], problems: [] }],
    })
    rejects(admin.importResultSchema, { ...result, segments: [{ ...result.segments[0], action: 'update' }] })
    rejects(admin.importResultSchema, {
      ...result,
      campaigns: [without(result.campaigns[0] ?? {}, 'problems')],
    })
    rejects(admin.importResultSchema, without(result, 'dryRun'))
  })
})
