import { CLIENTS, PLATFORMS, installationSnippet, settingsResponseSchema } from '@ayumi-cx/core'
import type {
  InstallationStatus,
  Page,
  SettingsResponse,
  StoredEvent,
  WebClientManifest,
} from '@ayumi-cx/core'
import { afterEach, describe, expect, it } from 'vitest'
import { TEST_CLIENT_KEYS, TEST_SECRET_VALUES, testPasswordHash, testSecret } from '../support/config.js'
import { createVisitor, publishCampaign } from '../support/ingestion.js'
import type { TestApplication } from '../support/index.js'
import { ROLES, expectAbsent, expectError, expectOk, operators, setup } from './helpers.js'

let test: TestApplication

afterEach(async () => {
  await test.close()
})

const INTEGRITY = `sha384-${Buffer.alloc(48, 7).toString('base64')}`
const MANIFEST: WebClientManifest = {
  current: '1.2.0',
  files: {
    '1.1.0': {
      file: 'ayumi-1.1.0.js',
      integrity: `sha384-${Buffer.alloc(48, 3).toString('base64')}`,
      bytes: 9000,
      gzipBytes: 4000,
    },
    '1.2.0': { file: 'ayumi-1.2.0.js', integrity: INTEGRITY, bytes: 9100, gzipBytes: 4100 },
  },
}

async function feedItems(test: TestApplication, query: Record<string, string> = {}): Promise<StoredEvent[]> {
  const { analyst } = await operators(test)
  const page = await expectOk<Page<StoredEvent>>(await analyst.http.get('/v1/admin/feed', { query }))
  return page.items
}

describe('live feed', () => {
  it('copies events only while watched, within the budget, and filters by type and name', async () => {
    test = await setup()
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    expect(await feedItems(test)).toEqual([])

    const { analyst, editor } = await operators(test)
    const watch = await expectOk<{ until: string }>(await analyst.http.post('/v1/admin/feed/watch'))
    expect(watch.until).toBe(new Date(test.clock.now() + 600_000).toISOString())
    expect((await editor.http.post('/v1/admin/feed/watch')).status).toBe(200)

    await visitor.send([visitor.custom('signup'), visitor.custom('purchase'), visitor.pageView()])
    const all = await feedItems(test)
    expect(all).toHaveLength(3)
    expect(all.map((event) => event.type).sort()).toEqual(['custom', 'custom', 'page_view'])
    const named = await feedItems(test, { type: 'custom', name: 'signup' })
    expect(named.map((event) => event.name)).toEqual(['signup'])
    expect(await feedItems(test, { type: 'page_view' })).toHaveLength(1)

    const burst = Array.from({ length: 40 }, () => visitor.custom('burst'))
    await visitor.send(burst.slice(0, 20))
    await visitor.send(burst.slice(20))
    expect((await feedItems(test, { name: 'burst', limit: '100' })).length).toBeLessThanOrEqual(20)

    test.clock.advance(11 * 60_000)
    await test.deps.repositories.feed.refresh()
    const late = createVisitor(test)
    await late.send([late.custom('afterwards')])
    expect(await feedItems(test, { name: 'afterwards' })).toEqual([])
  })

  it('checks permission, CSRF and query input', async () => {
    test = await setup()
    const { viewer, analyst } = await operators(test)
    await expectError(await viewer.http.post('/v1/admin/feed/watch'), 403, 'forbidden')
    await expectError(await viewer.http.get('/v1/admin/feed'), 403, 'forbidden')
    await expectError(await test.anonymous().get('/v1/admin/feed'), 401, 'unauthenticated')
    const withoutToken = await test.request('/v1/admin/feed/watch', {
      method: 'POST',
      headers: {
        Cookie: analyst.session.cookie,
        Origin: test.config.publicUrl,
        'Content-Type': 'application/json',
      },
    })
    await expectError(withoutToken, 403, 'csrf_failed')
    await expectError(
      await analyst.http.get('/v1/admin/feed', { query: { type: 'nonsense' } }),
      400,
      'validation_failed',
    )
    await expectError(
      await analyst.http.get('/v1/admin/feed', { query: { limit: '101' } }),
      400,
      'validation_failed',
    )
    const key = test.addApiKey({ scopes: ['analytics:read'] })
    expect([401, 403]).toContain((await test.apiKey(key).get('/v1/admin/feed')).status)
  })

  it('copies nothing when the feed is switched off', async () => {
    test = await setup({ environment: { AYUMI_LIVE_FEED: 'off' } })
    const { analyst } = await operators(test)
    expect((await analyst.http.post('/v1/admin/feed/watch')).status).toBe(200)
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart()])
    expect(await feedItems(test)).toEqual([])
  })
})

describe('settings', () => {
  const bootstrapEmail = 'first-owner@example.com'

  it('returns the effective configuration without any secret, for the roles that hold settings:read', async () => {
    test = await setup({
      webManifest: MANIFEST,
      environment: {
        AYUMI_REGION: 'ap-northeast-1',
        AYUMI_BOOTSTRAP_ADMIN_EMAIL: bootstrapEmail,
        AYUMI_PII_KEYS: 'member_code',
        AYUMI_ASSET_ORIGINS: 'https://images.example.org',
      },
      secrets: {
        ...TEST_SECRET_VALUES,
        bootstrapPasswordHash: testPasswordHash(),
        recoveryPasswordHash: testPasswordHash('C'),
        edge: testSecret(9),
      },
    })
    const all = await operators(test)
    for (const role of ROLES) {
      const status = (await all[role].http.get('/v1/admin/settings')).status
      expect([role, status]).toEqual([
        role,
        ['editor', 'publisher', 'admin', 'owner'].includes(role) ? 200 : 403,
      ])
    }
    const response = await all.admin.http.get('/v1/admin/settings')
    const raw = await response.text()
    const settings: SettingsResponse = settingsResponseSchema.parse(JSON.parse(raw))
    expect(settings).toMatchObject({
      environment: 'test',
      kind: 'test',
      cloud: 'local',
      region: 'ap-northeast-1',
      storage: 'memory',
      liveFeed: 'on',
      piiKeys: ['member_code'],
      assetOrigins: ['https://images.example.org'],
      clientKeys: TEST_CLIENT_KEYS,
      webClient: {
        version: '1.2.0',
        url: 'http://localhost:8787/ayumi-1.2.0.js',
        integrity: INTEGRITY,
        aliasUrl: 'http://localhost:8787/ayumi.js',
      },
    })
    expectAbsent(raw, [
      TEST_SECRET_VALUES.master,
      TEST_SECRET_VALUES.token,
      TEST_SECRET_VALUES.identity,
      testSecret(9),
      testPasswordHash(),
      testPasswordHash('C'),
      bootstrapEmail,
      'master',
      'Secret',
    ])
    expect(Object.keys(settings.clientKeys)).toEqual([...PLATFORMS])
    for (const client of CLIENTS) {
      const snippet = installationSnippet(client, {
        endpoint: new URL(settings.publicUrl).origin,
        clientKeys: settings.clientKeys,
        webClient: { url: settings.webClient.url, integrity: settings.webClient.integrity },
      })
      const platforms = client === 'flutter' ? (['ios', 'android'] as const) : [client]
      for (const platform of platforms) expect(snippet.code).toContain(settings.clientKeys[platform])
      if (client === 'web') expect(snippet.code).toContain(INTEGRITY)
    }
    const key = test.addApiKey({ scopes: ['analytics:read', 'campaign:read'] })
    expect([401, 403]).toContain((await test.apiKey(key).get('/v1/admin/settings')).status)
  })

  it('answers 503 when the release manifest of the web client is missing', async () => {
    test = await setup({ webManifest: null })
    const { owner } = await operators(test)
    await expectError(await owner.http.get('/v1/admin/settings'), 503, 'unavailable')
  })

  it('reports installation status and whether a campaign was ever published', async () => {
    test = await setup({ webManifest: MANIFEST })
    const { editor, analyst } = await operators(test)
    const initial = await expectOk<InstallationStatus>(await editor.http.get('/v1/admin/installation'))
    expect(initial).toEqual({ platforms: {}, firstCampaignPublished: false })
    const visitor = createVisitor(test, { platform: 'ios', clientVersion: '2.0.1' })
    await visitor.send([visitor.sessionStart()])
    await publishCampaign(test, 1)
    const status = await expectOk<InstallationStatus>(await editor.http.get('/v1/admin/installation'))
    expect(status.firstCampaignPublished).toBe(true)
    expect(status.platforms.ios?.lastAcceptedAt).toBe(new Date(test.clock.now()).toISOString())
    await expectError(await analyst.http.get('/v1/admin/installation'), 403, 'forbidden')
  })
})
