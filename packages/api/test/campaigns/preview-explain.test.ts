import { userKey } from '@ayumi-cx/core'
import type { ExplainResponse } from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { keyedHashHex } from '../../src/storage/documents.js'
import { addOperator, readJson, storeProfile } from '../support/campaigns.js'
import type { TestApplication } from '../support/index.js'
import { actOk, auditEntries, createDraft, expectError, setup } from './helpers.js'

let test: TestApplication

afterEach(async () => {
  await test.close()
})

const CODE = 'ABCDE23456'
const VISITOR = 'visitor-0000000000000001'
const PAGE = { kind: 'page', page: { url: 'https://shop.example.com/sale?utm_source=x&secret=1' } }

describe('preview binding', () => {
  it('binds a code to a variant of the working copy for 60 minutes', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const campaign = await createDraft(editor)
    const variantId = campaign.definition.variants[0]?.id ?? ''
    const response = await editor.http.post(`/v1/admin/campaigns/${campaign.id}/preview`, {
      variantId,
      code: CODE,
    })
    expect(response.status).toBe(200)
    const body = await readJson<{ expiresAt: string }>(response)
    expect(Date.parse(body.expiresAt)).toBe(test.clock.now() + 60 * 60 * 1000)
    expect(await test.deps.repositories.previewCodes.lookup(CODE)).toMatchObject({
      campaignId: campaign.id,
      variantId,
      boundBy: editor.id,
    })
    const entry = (await auditEntries(test)).at(-1)
    expect(entry?.action).toBe('campaign.preview')
    expect(JSON.stringify(entry)).not.toContain(CODE)
    test.clock.advance(60 * 60 * 1000 + 1000)
    expect(await test.deps.repositories.previewCodes.lookup(CODE)).toBeNull()
  })

  it('refuses a bad code, an unknown variant, missing permission and anonymous requests', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const viewer = await addOperator(test, 'viewer')
    const campaign = await createDraft(editor)
    const variantId = campaign.definition.variants[0]?.id ?? ''
    const path = `/v1/admin/campaigns/${campaign.id}/preview`
    await expectError(
      await editor.http.post(path, { variantId, code: 'abcde-12345' }),
      400,
      'validation_failed',
    )
    await expectError(
      await editor.http.post(path, { variantId: 'var_01aaaaaaaaaaaaaaaaaaaaaaaa', code: CODE }),
      400,
      'validation_failed',
    )
    await expectError(await viewer.http.post(path, { variantId, code: CODE }), 403, 'forbidden')
    await expectError(await test.anonymous().post(path, { variantId, code: CODE }), 401, 'unauthenticated')
    expect(await test.deps.repositories.previewCodes.lookup(CODE)).toBeNull()
  })
})

describe('explain', () => {
  async function explain(
    operator: Awaited<ReturnType<typeof addOperator>>,
    campaignId: string,
    extra: Record<string, unknown> = {},
  ): Promise<Response> {
    return operator.http.post(`/v1/admin/campaigns/${campaignId}/explain`, {
      subject: { visitorId: VISITOR },
      platform: 'web',
      location: PAGE,
      ...extra,
    })
  }

  it('evaluates the live snapshot for a profile as a new session and writes only the audit entry', async () => {
    test = await setup('off')
    const owner = await addOperator(test, 'owner')
    const draft = await createDraft(owner)
    const published = await actOk(owner, draft, 'publish')
    await storeProfile(test, `v:${VISITOR}`)
    test.store.resetCalls()
    const response = await explain(owner, published.id)
    expect(response.status).toBe(200)
    const body = await readJson<ExplainResponse>(response)
    expect(body.outcome).toBe('eligible')
    expect([published.definition.variants[0]?.id, 'holdout']).toContain(body.arm)
    const written = test.store.calls.filter((call) =>
      ['put', 'delete', 'batchPut', 'increment'].includes(call.operation),
    )
    expect(written.every((call) => call.pk?.startsWith('AUDIT') === true)).toBe(true)
    const entry = (await auditEntries(test)).at(-1)
    expect(entry?.action).toBe('campaign.explain')
    expect(entry?.target).toEqual({
      type: 'profile',
      id: await keyedHashHex(test.secrets.keys.auditTarget, `v:${VISITOR}`),
    })
    expect(entry?.target?.id).not.toBe(await keyedHashHex(test.secrets.keys.audit, `v:${VISITOR}`))
    expect(JSON.stringify(entry)).not.toContain(VISITOR)
  })

  it('reports skip reasons, an unknown profile and the working copy', async () => {
    test = await setup('off')
    const owner = await addOperator(test, 'owner')
    const draft = await createDraft(owner, {
      targeting: {
        platforms: ['web'],
        audience: 'identified',
        segments: { include: [], includeMode: 'any', exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
      },
    })
    expect(await readJson<ExplainResponse>(await explain(owner, draft.id))).toEqual({
      outcome: 'skipped',
      reason: 'profile_not_found',
    })
    await storeProfile(test, `v:${VISITOR}`)
    expect(await readJson<ExplainResponse>(await explain(owner, draft.id, { target: 'live' }))).toEqual({
      outcome: 'skipped',
      reason: 'not_published',
    })
    const working = await readJson<ExplainResponse>(await explain(owner, draft.id))
    expect(working).toMatchObject({ outcome: 'skipped', reason: 'audience' })
    const platform = await readJson<ExplainResponse>(
      await explain(owner, draft.id, {
        platform: 'ios',
        location: { kind: 'screen', screen: { name: 'Home' } },
      }),
    )
    expect(platform).toMatchObject({ outcome: 'skipped', reason: 'platform' })

    const key = await userKey(test.secrets.keys, 'customer-42')
    await storeProfile(test, `u:${key}`, { kind: 'identified' })
    const identified = await readJson<ExplainResponse>(
      await explain(owner, draft.id, { subject: { userId: 'customer-42' } }),
    )
    expect(identified.outcome).toBe('eligible')
  })

  it('requires campaign:read and profile:read', async () => {
    test = await setup()
    const editor = await addOperator(test, 'editor')
    const analyst = await addOperator(test, 'analyst')
    const draft = await createDraft(editor)
    await expectError(await explain(editor, draft.id), 403, 'forbidden')
    expect((await explain(analyst, draft.id)).status).toBe(200)
    await expectError(await explain(analyst, draft.id, { subject: {} }), 400, 'validation_failed')
  })
})
