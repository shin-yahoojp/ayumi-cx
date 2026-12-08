// @vitest-environment node
import {
  actionInputSchema,
  campaignInputSchema,
  campaignReportRowPageSchema,
  campaignReportSchema,
  campaignResponseSchema,
  campaignSummaryPageSchema,
  campaignUpdateRequestSchema,
  campaignWriteResponseSchema,
  eventNamesResponseSchema,
  explainRequestSchema,
  explainResponseSchema,
  feedWatchResponseSchema,
  importBundleSchema,
  importResultSchema,
  liveSnapshotSchema,
  mfaConfirmResponseSchema,
  mfaEnrollResponseSchema,
  overviewResponseSchema,
  previewRequestSchema,
  previewResponseSchema,
  profileEraseRequestSchema,
  profileEraseResponseSchema,
  profileExportPageSchema,
  profileExportRequestSchema,
  profileLookupRequestSchema,
  profileLookupResponseSchema,
  segmentCreateRequestSchema,
  segmentDetailResponseSchema,
  segmentPageSchema,
  segmentResponseSchema,
  segmentUpdateRequestSchema,
  storedEventPageSchema,
  totpCode,
  totpStep,
  API_KEY_SCOPES,
  apiKeyCreateRequestSchema,
  apiKeyCreateResponseSchema,
  apiKeysResponseSchema,
  auditEntryPageSchema,
  auditVerificationSchema,
  installationStatusSchema,
  invitationRequestSchema,
  invitationResponseSchema,
  mfaVerifyResponseSchema,
  operatorPatchRequestSchema,
  operatorResponseSchema,
  operatorSessionsResponseSchema,
  operatorsResponseSchema,
  passwordChangeRequestSchema,
  recoveryCodesResponseSchema,
  resetCredentialsResponseSchema,
  settingsResponseSchema,
  tokenInspectRequestSchema,
  tokenInspectResponseSchema,
  tokenRedeemRequestSchema,
  tokenRedeemResponseSchema,
  type Campaign,
  type RuleGroup,
  type SessionResponse,
} from '@ayumi-cx/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  CSRF_HEADER,
  apiPath,
  fetchMeta,
  fetchSession,
  isApiError,
  login,
  logout,
  pageQuery,
  reauthenticate,
} from '../../src/api/index.js'
import { exportInBundles } from '../../src/features/campaigns/bundles.js'
import { normalizePreviewCode } from '../../src/features/campaigns/pairing-dialog.js'
import {
  draftFromCampaign,
  newDraft,
  toCampaignInput,
  validateDraft,
} from '../../src/features/campaigns/model.js'
import { ERASURE_START, collectExport, runErasure } from '../../src/features/insights/profile-tasks.js'
import { segmentBody } from '../../src/features/insights/segment-model.js'
import { parseExpiryDays } from '../../src/features/operations/api-keys.js'
import { tokenFromSearch } from '../../src/features/operations/shared.js'
import { snippetFor } from '../../src/features/operations/settings.js'
import { credentialLink } from '../../src/features/operations/shared.js'
import {
  OWNER_EMAIL,
  OWNER_PASSWORD,
  PUBLIC_ORIGIN,
  SITE_ORIGIN,
  WEB_CLIENT_KEY,
  createConsoleClient,
  startContractServer,
  type ConsoleClient,
  type ContractServer,
} from './harness.js'

const VISITOR_ID = 'aaaaaaaa-0000-4000-8000-0000000000f1'
const SESSION_ID = 'cccccccc-0000-4000-8000-0000000000f1'

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
}

let server: ContractServer
let owner: ConsoleClient
let totpSecret = ''
let lastStep = 0
let ownerId = ''
let recoveryCodes: string[] = []

async function nextTotp(): Promise<string> {
  let step = totpStep(Date.now())
  while (step <= lastStep) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    step = totpStep(Date.now())
  }
  lastStep = step
  return totpCode(totpSecret, step)
}

async function readSession(console: ConsoleClient): Promise<SessionResponse> {
  const session = await fetchSession(console.client)
  if (session === null) throw new Error('expected a session')
  console.setCsrfToken(session.csrfToken)
  return session
}

beforeAll(async () => {
  server = await startContractServer()
  owner = createConsoleClient(server, OWNER_PASSWORD)
}, 60_000)

afterAll(async () => {
  await server.close()
})

describe('Contract with the real API: sign-in and session', () => {
  it('reads /meta and reports no session before signing in', async () => {
    const meta = await fetchMeta(owner.client)
    expect(meta).toMatchObject({ environment: 'contract', kind: 'development', mfa: 'required' })
    expect(await fetchSession(owner.client)).toBeNull()
  })

  it('signs in, enrolls the second factor and reaches a full session with the same CSRF token', async () => {
    expect(await login(owner.client, { email: OWNER_EMAIL, password: OWNER_PASSWORD })).toEqual({
      state: 'pending_enrollment',
    })
    const pending = await readSession(owner)
    expect(pending.state).toBe('pending_enrollment')
    expect(pending.permissions).toEqual([])

    const enrollment = await owner.client.post('/auth/mfa/enroll', undefined, mfaEnrollResponseSchema)
    totpSecret = enrollment.secret
    const confirmed = await owner.client.post(
      '/auth/mfa/confirm',
      { code: await nextTotp() },
      mfaConfirmResponseSchema,
      { access: 'public' },
    )
    expect(confirmed.state).toBe('full')
    expect(confirmed.recoveryCodes.length).toBeGreaterThan(0)
    recoveryCodes = [...confirmed.recoveryCodes]

    const full = await readSession(owner)
    expect(full.state).toBe('full')
    expect(full.csrfToken).toBe(pending.csrfToken)
    expect(full.permissions).toContain('settings:read')
    ownerId = full.operator.id
  })

  it('sends the CSRF header on every write and never on a read', () => {
    for (const request of owner.browser.requests) {
      if (request.method === 'GET') expect(request.headers.has(CSRF_HEADER)).toBe(false)
    }
    const writes = owner.browser.requests.filter(
      (request) => request.method !== 'GET' && !request.path.endsWith('/auth/login'),
    )
    expect(writes.length).toBeGreaterThan(0)
    for (const request of writes) expect(request.headers.get(CSRF_HEADER)).not.toBeNull()
  })

  it('answers csrf_failed when the console has no token', async () => {
    owner.setCsrfToken(null)
    const failure = await owner.client
      .post('/auth/mfa/recovery-codes', undefined, mfaEnrollResponseSchema)
      .catch((error: unknown) => error)
    expect(isApiError(failure, 'csrf_failed')).toBe(true)
    await readSession(owner)
  })
})

describe('Contract with the real API: campaigns', () => {
  let campaign: Campaign

  it('creates, saves, submits and approves (publishes) a campaign built by the editor model', async () => {
    const draft = newDraft('Variant A')
    draft.name = 'Spring welcome'
    expect(validateDraft(draft)).toEqual([])
    const created = await owner.client.post(
      '/campaigns',
      toCampaignInput(draft),
      campaignWriteResponseSchema,
      {
        bodySchema: campaignInputSchema,
      },
    )
    expect(created.campaign.status).toBe('draft')

    const edited = draftFromCampaign(created.campaign)
    edited.description = 'Greets returning visitors'
    const saved = await owner.client.put(
      apiPath`/campaigns/${created.campaign.id}`,
      { ...toCampaignInput(edited), version: created.campaign.version },
      campaignWriteResponseSchema,
      { bodySchema: campaignUpdateRequestSchema },
    )
    expect(saved.campaign.description).toBe('Greets returning visitors')

    let current = saved.campaign
    for (const action of ['submit', 'approve'] as const) {
      const answer = await owner.client.post(
        apiPath`/campaigns/${current.id}/${action}`,
        { version: current.version },
        campaignResponseSchema,
        { bodySchema: actionInputSchema },
      )
      current = answer.campaign
    }
    expect(current.status).toBe('published')
    campaign = current
  })

  it('reads the campaign, its live snapshot and the filtered list', async () => {
    const read = await owner.client.get(apiPath`/campaigns/${campaign.id}`, campaignResponseSchema)
    expect(read.campaign.id).toBe(campaign.id)
    const live = await owner.client.get(apiPath`/campaigns/${campaign.id}/live`, liveSnapshotSchema)
    expect(live.definition.variants).toHaveLength(1)
    const list = await owner.client.get('/campaigns', campaignSummaryPageSchema, {
      query: { status: 'published', q: 'spring' },
    })
    expect(list.items.map((item) => item.id)).toEqual([campaign.id])
  })

  it('duplicates and archives a copy, pauses and republishes the original', async () => {
    const copy = await owner.client.request('POST', apiPath`/campaigns/${campaign.id}/duplicate`, {
      schema: campaignWriteResponseSchema,
    })
    expect(copy.campaign.name).toBe('Spring welcome (copy)')
    const archived = await owner.client.post(
      apiPath`/campaigns/${copy.campaign.id}/archive`,
      { version: copy.campaign.version },
      campaignResponseSchema,
      { bodySchema: actionInputSchema },
    )
    expect(archived.campaign.status).toBe('archived')

    let current = campaign
    for (const [action, status] of [
      ['pause', 'paused'],
      ['publish', 'published'],
    ] as const) {
      const answer = await owner.client.post(
        apiPath`/campaigns/${current.id}/${action}`,
        { version: current.version },
        campaignResponseSchema,
        { bodySchema: actionInputSchema },
      )
      expect(answer.campaign.status).toBe(status)
      current = answer.campaign
    }
    campaign = current
  })

  it('explains the decision for a visitor', async () => {
    const answer = await owner.client.post(
      apiPath`/campaigns/${campaign.id}/explain`,
      {
        subject: { visitorId: VISITOR_ID },
        platform: 'web',
        location: { kind: 'page', page: { url: `${SITE_ORIGIN}/` } },
      },
      explainResponseSchema,
      { bodySchema: explainRequestSchema },
    )
    expect(['eligible', 'skipped']).toContain(answer.outcome)
  })

  it('pairs a preview device by the code it shows', async () => {
    const [variant] = campaign.definition.variants
    if (variant === undefined) throw new Error('expected a variant')
    const answer = await owner.client.post(
      apiPath`/campaigns/${campaign.id}/preview`,
      { variantId: variant.id, code: normalizePreviewCode('abcde-fgh23') },
      previewResponseSchema,
      { bodySchema: previewRequestSchema },
    )
    expect(Date.parse(answer.expiresAt)).toBeGreaterThan(Date.now())
  })

  it('exports a bundle and shows the dry-run import result', async () => {
    const bundles = await exportInBundles(owner.client, [campaign.id])
    expect(bundles).toHaveLength(1)
    const [bundle] = bundles
    if (bundle === undefined) throw new Error('expected a bundle')
    const result = await owner.client.post('/import', bundle, importResultSchema, {
      bodySchema: importBundleSchema,
      query: { dryRun: true },
    })
    expect(result.dryRun).toBe(true)
    expect(result.campaigns).toHaveLength(1)
  })
})

describe('Contract with the real API: segments and event names', () => {
  it('creates, reads, updates and deletes a segment', async () => {
    const rule: RuleGroup = {
      kind: 'group',
      op: 'and',
      children: [{ kind: 'session_count', operator: 'gte', value: 3 }],
    }
    const created = await owner.client.post(
      '/segments',
      segmentBody({ name: 'Frequent visitors', description: '', rule }),
      segmentResponseSchema,
      { bodySchema: segmentCreateRequestSchema },
    )
    const detail = await owner.client.get(
      apiPath`/segments/${created.segment.id}`,
      segmentDetailResponseSchema,
    )
    expect(detail.usedBy).toEqual([])
    const updated = await owner.client.put(
      apiPath`/segments/${created.segment.id}`,
      {
        ...segmentBody({ name: 'Frequent visitors', description: 'Three sessions or more', rule }),
        version: created.segment.version,
      },
      segmentResponseSchema,
      { bodySchema: segmentUpdateRequestSchema },
    )
    const page = await owner.client.get('/segments', segmentPageSchema, { query: pageQuery(null) })
    expect(page.items.map((item) => item.name)).toContain('Frequent visitors')
    await owner.client.requestNoContent('DELETE', apiPath`/segments/${created.segment.id}`, {
      query: { version: updated.segment.version },
    })
    const names = await owner.client.get('/event-names', eventNamesResponseSchema)
    expect(Array.isArray(names.items)).toBe(true)
  })
})

describe('Contract with the real API: insights and profiles', () => {
  it('ingests events from a visitor of the site', async () => {
    const now = new Date().toISOString()
    const response = await fetch(`${server.origin}/v1/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', Origin: SITE_ORIGIN },
      body: JSON.stringify({
        clientKey: WEB_CLIENT_KEY,
        platform: 'web',
        visitorId: VISITOR_ID,
        clientVersion: '1.0.0',
        clientTime: now,
        events: [
          { id: crypto.randomUUID(), type: 'session_start', timestamp: now, sessionId: SESSION_ID },
          {
            id: crypto.randomUUID(),
            type: 'custom',
            name: 'add_to_cart',
            timestamp: now,
            sessionId: SESSION_ID,
            properties: { sku: 'tea-01' },
          },
        ],
      }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ accepted: 2 })
  })

  it('reads the overview, the live campaigns and a campaign report with its CSV', async () => {
    const overview = await owner.client.get('/analytics/overview', overviewResponseSchema, {
      query: { from: daysAgo(6), to: daysAgo(0) },
    })
    expect(overview.days.length).toBeGreaterThan(0)
    const rows = await owner.client.get('/analytics/campaigns', campaignReportRowPageSchema, {
      query: pageQuery(null),
    })
    const [row] = rows.items
    if (row === undefined) throw new Error('expected a live campaign row')
    const report = await owner.client.get(
      apiPath`/analytics/campaigns/${row.campaignId}`,
      campaignReportSchema,
      { query: { from: daysAgo(29), to: daysAgo(0) } },
    )
    expect(report.campaignId).toBe(row.campaignId)
    const csv = await owner.client.getText(apiPath`/analytics/campaigns/${row.campaignId}`, 'text/csv', {
      query: { from: daysAgo(29), to: daysAgo(0), format: 'csv' },
    })
    expect(csv.contentType.split(';')[0]).toBe('text/csv')
    expect(csv.text.length).toBeGreaterThan(0)
  })

  it('watches the live feed with background requests', async () => {
    await owner.client.post('/feed/watch', undefined, feedWatchResponseSchema)
    const feed = await owner.client.get('/feed', storedEventPageSchema, {
      query: { type: 'custom', name: 'add_to_cart' },
      background: true,
    })
    expect(Array.isArray(feed.items)).toBe(true)
  })

  it('looks up a profile, reads its history, exports and erases it', async () => {
    const lookup = await owner.client.post(
      '/profiles/lookup',
      { subject: { visitorId: VISITOR_ID } },
      profileLookupResponseSchema,
      { bodySchema: profileLookupRequestSchema },
    )
    expect(lookup.profile.sessionCount).toBeGreaterThan(0)
    const history = await owner.client.post(
      '/profiles/events',
      { handle: lookup.handle, limit: 50 },
      storedEventPageSchema,
    )
    expect(history.items.length).toBeGreaterThan(0)
    const exported = await collectExport(
      (cursor) =>
        owner.client.post(
          '/profiles/export',
          { handle: lookup.handle, ...(cursor ? { cursor } : {}) },
          profileExportPageSchema,
          { bodySchema: profileExportRequestSchema },
        ),
      { now: () => new Date() },
    )
    expect(exported.events.length).toBeGreaterThan(0)
    const erased = await runErasure(
      (cursor) =>
        owner.client.post(
          '/profiles/erase',
          { handle: lookup.handle, ...(cursor ? { cursor } : {}) },
          profileEraseResponseSchema,
          { bodySchema: profileEraseRequestSchema },
        ),
      ERASURE_START,
      { onProgress: () => undefined },
    )
    expect(erased.done).toBe(true)
    const gone = await owner.client
      .post('/profiles/lookup', { subject: { visitorId: VISITOR_ID } }, profileLookupResponseSchema)
      .catch((error: unknown) => error)
    expect(isApiError(gone, 'not_found')).toBe(true)
  })
})

describe('Contract with the real API: team, API keys, audit log and settings', () => {
  const invitedEmail = 'aiko.editor@example.com'
  const invitedPassword = 'quiet-meadow-copper-48'
  let invitedId = ''

  it('invites an operator who redeems the link and signs in', async () => {
    const invitation = await owner.client.post(
      '/operators/invitations',
      { email: invitedEmail, role: 'editor', displayName: 'Aiko Editor' },
      invitationResponseSchema,
      { bodySchema: invitationRequestSchema },
    )
    invitedId = invitation.operator.id
    const link = credentialLink(invitation.token, { origin: PUBLIC_ORIGIN, pathname: '/admin/' })
    const fragment = new URL(link).hash
    expect(fragment.startsWith('#/redeem?')).toBe(true)
    expect(new URL(link).pathname).toBe('/admin/')
    expect(tokenFromSearch(fragment.slice(fragment.indexOf('?')))).toBe(invitation.token)

    const invited = createConsoleClient(server, invitedPassword)
    const inspected = await invited.client.post(
      '/auth/token/inspect',
      { token: invitation.token },
      tokenInspectResponseSchema,
      { access: 'public', bodySchema: tokenInspectRequestSchema },
    )
    expect(inspected).toMatchObject({ kind: 'invitation', email: invitedEmail })
    const redeemed = await invited.client.post(
      '/auth/token/redeem',
      { token: invitation.token, password: invitedPassword, displayName: 'Aiko Editor' },
      tokenRedeemResponseSchema,
      { access: 'public', bodySchema: tokenRedeemRequestSchema },
    )
    expect(redeemed.email).toBe(invitedEmail)
    expect(await login(invited.client, { email: invitedEmail, password: invitedPassword })).toEqual({
      state: 'pending_enrollment',
    })
    const session = await readSession(invited)
    expect(session.operator.credentialsIssuedBy).toBe(ownerId)
  })

  it('lists operators, changes a role, resets credentials and disables the operator', async () => {
    const team = await owner.client.get('/operators', operatorsResponseSchema)
    const target = team.items.find((item) => item.id === invitedId)
    if (target === undefined) throw new Error('expected the invited operator')
    const changed = await owner.client.patch(
      apiPath`/operators/${target.id}`,
      { role: 'analyst', version: target.version },
      operatorResponseSchema,
      { bodySchema: operatorPatchRequestSchema },
    )
    expect(changed.operator.role).toBe('analyst')
    const reset = await owner.client.post(
      apiPath`/operators/${target.id}/reset-credentials`,
      undefined,
      resetCredentialsResponseSchema,
    )
    expect(reset.token.length).toBeGreaterThan(0)
    const latest = (await owner.client.get('/operators', operatorsResponseSchema)).items.find(
      (item) => item.id === invitedId,
    )
    if (latest === undefined) throw new Error('expected the operator')
    const disabled = await owner.client.patch(
      apiPath`/operators/${target.id}`,
      { status: 'disabled', version: latest.version },
      operatorResponseSchema,
      { bodySchema: operatorPatchRequestSchema },
    )
    expect(disabled.operator.status).toBe('disabled')
  })

  it('withdraws an invitation that was never redeemed', async () => {
    const invitation = await owner.client.post(
      '/operators/invitations',
      { email: 'kenji.viewer@example.com', role: 'viewer' },
      invitationResponseSchema,
      { bodySchema: invitationRequestSchema },
    )
    await owner.client.requestNoContent('DELETE', apiPath`/operators/${invitation.operator.id}/invitation`)
    const team = await owner.client.get('/operators', operatorsResponseSchema)
    expect(team.items.some((item) => item.id === invitation.operator.id)).toBe(false)
  })

  it('creates an API key whose secret is shown once, lists and revokes it', async () => {
    const created = await owner.client.post(
      '/api-keys',
      {
        name: 'Order backend',
        scopes: API_KEY_SCOPES.filter((scope) => scope === 'events:write'),
        expiresInDays: parseExpiryDays('30'),
      },
      apiKeyCreateResponseSchema,
      { bodySchema: apiKeyCreateRequestSchema },
    )
    expect(created.secret.startsWith('ayk_')).toBe(true)
    const listed = await owner.client.get('/api-keys', apiKeysResponseSchema)
    expect(JSON.stringify(listed)).not.toContain(created.secret)
    await owner.client.requestNoContent('DELETE', apiPath`/api-keys/${created.apiKey.id}`)
    const after = await owner.client.get('/api-keys', apiKeysResponseSchema)
    expect(after.items.find((key) => key.id === created.apiKey.id)?.revokedAt).toBeDefined()
  })

  it('lists and filters the audit log and verifies the chain', async () => {
    const page = await owner.client.get('/audit-logs', auditEntryPageSchema, {
      query: pageQuery(null, 50, { action: 'apikey.create' }),
    })
    expect(page.items.map((entry) => entry.action)).toEqual(['apikey.create'])
    const verification = await owner.client.get('/audit-logs/verify', auditVerificationSchema, {
      query: { fromSeq: 1, limit: 1000 },
    })
    expect(verification.valid).toBe(true)
  })

  it('reads settings, builds every snippet and reads the installation status', async () => {
    const settings = await owner.client.get('/settings', settingsResponseSchema)
    const snippet = snippetFor('web', settings)
    expect(snippet).toMatchObject({ ok: true })
    expect(snippet?.code).toContain(settings.webClient.integrity)
    const installation = await owner.client.get('/installation', installationStatusSchema)
    expect(installation.platforms.web?.clientVersion).toBe('1.0.0')
    expect(installation.firstCampaignPublished).toBe(true)
  })
})

describe('Contract with the real API: account', () => {
  it('lists the own sessions, issues new recovery codes and re-authenticates', async () => {
    const second = createConsoleClient(server, OWNER_PASSWORD)
    await login(second.client, { email: OWNER_EMAIL, password: OWNER_PASSWORD })
    await readSession(second)
    await second.client.post('/auth/mfa/verify', { code: recoveryCodes[0] }, mfaVerifyResponseSchema, {
      access: 'public',
    })
    const sessions = await owner.client.get('/auth/sessions', operatorSessionsResponseSchema)
    expect(sessions.items.filter((item) => item.current)).toHaveLength(1)
    const other = sessions.items.find((item) => !item.current)
    if (other === undefined) throw new Error('expected a second session')
    await owner.client.requestNoContent('DELETE', apiPath`/auth/sessions/${other.id}`)
    expect(await fetchSession(second.client)).toBeNull()

    const codes = await owner.client.post('/auth/mfa/recovery-codes', undefined, recoveryCodesResponseSchema)
    expect(codes.recoveryCodes.length).toBeGreaterThan(0)
    const reauth = await reauthenticate(owner.client, {
      password: OWNER_PASSWORD,
      code: codes.recoveryCodes[0] ?? '',
    })
    expect(Date.parse(reauth.reauthUntil)).toBeGreaterThan(Date.now())
  })

  it('keeps the session when a wrong code is confirmed for a new second factor', async () => {
    await owner.client.post('/auth/mfa/enroll', undefined, mfaEnrollResponseSchema)
    const failure = await owner.client
      .post('/auth/mfa/confirm', { code: '000000' }, mfaConfirmResponseSchema, { endSessionOn401: false })
      .catch((error: unknown) => error)
    expect(isApiError(failure, 'validation_failed')).toBe(true)
    expect((await readSession(owner)).state).toBe('full')
  })

  it('changes the password, keeps the session through the re-issued cookie and signs out', async () => {
    const newPassword = 'amber-harbor-thistle-93'
    await owner.client.requestNoContent('POST', '/auth/password', {
      body: { newPassword },
      bodySchema: passwordChangeRequestSchema,
    })
    const session = await readSession(owner)
    expect(session.state).toBe('full')
    await logout(owner.client)
    expect(await fetchSession(owner.client)).toBeNull()
  })
})
