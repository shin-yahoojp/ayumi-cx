import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import type { ProfileEraseResponse } from '@ayumi-cx/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveRoutes } from '../../src/kernel/http/routes.js'
import { createModules } from '../../src/modules/index.js'
import { consolePolicy } from '../../src/static/index.js'
import { createDraft } from '../campaigns/helpers.js'
import { onlyVariant } from '../ingestion/fixtures.js'
import { seedOperator, signInOperator } from '../support/auth.js'
import { addOperator, readJson, variantInput } from '../support/campaigns.js'
import { createTestApplication } from '../support/index.js'
import { createVisitor, publishCampaign } from '../support/ingestion.js'
import { scannedApplication, scannedAuthApplication, sourceFiles, SOURCE_ROOT } from './scan.js'
import { routeKey } from './spec-routes.js'

const DAY = 24 * 60 * 60 * 1000

function remaining(expiresAt: number | undefined, now: number): number {
  if (expiresAt === undefined) return Infinity
  return expiresAt * 1000 - now
}
const USER = 'customer-771-jane'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('17 privacy requirements', () => {
  it('PRIV-01: a full round of sign-in, authoring, ingestion and decision opens no outbound connection', async () => {
    const outbound: string[] = []
    const record = (name: string) => (): never => {
      outbound.push(name)
      throw new Error(`unexpected outbound call: ${name}`)
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(record('fetch'))
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(record('net.connect'))
    vi.spyOn(http, 'request').mockImplementation(record('http.request'))
    vi.spyOn(https, 'request').mockImplementation(record('https.request'))
    vi.spyOn(dns, 'lookup').mockImplementation(record('dns.lookup'))
    vi.spyOn(dns.promises, 'lookup').mockImplementation(record('dns.promises.lookup'))

    const { test } = await scannedAuthApplication({ mfa: 'optional' })
    const seeded = await seedOperator(test, { role: 'owner', secondFactor: false })
    const session = await signInOperator(test, seeded)
    const owner = test.operator(session)
    const created = await owner.post('/v1/admin/campaigns', {
      name: 'No egress',
      definition: (await import('../support/campaigns.js')).definitionInput({
        variants: [variantInput({ html: '<p><img src="https://images.example.org/a.png" alt="a">Hi</p>' })],
      }),
    })
    expect(created.status).toBe(201)
    await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    const decided = await visitor.decide([
      visitor.sessionStart(),
      visitor.pageView('https://shop.example.com/a'),
      await visitor.userLink(USER),
    ])
    expect(decided.status).toBe(200)
    expect(decided.body.messages).toHaveLength(1)
    expect((await owner.get('/v1/admin/analytics/overview')).status).toBe(200)
    expect(outbound).toEqual([])
  })

  it('PRIV-01: outside the cloud drivers and the secret providers the source imports no network module and calls no fetch', () => {
    const network =
      /from\s+['"](?:node:)?(?:http|https|http2|net|tls|dgram|dns)['"]|\bfetch\s*\(|\bWebSocket\b|\bXMLHttpRequest\b|\bEventSource\b|navigator\.sendBeacon/u
    const allowed = /^\/(?:drivers|secrets|entry)\//u
    const files = sourceFiles().map((file) => ({
      path: file.path.slice(SOURCE_ROOT.length),
      text: file.text,
    }))
    const using = files
      .filter((file) => !allowed.test(file.path) && network.test(file.text))
      .map((file) => file.path)
    expect(using).toEqual(['/kernel/http/address.ts'])
    const address = files.find((file) => file.path === '/kernel/http/address.ts')?.text ?? ''
    expect(address).toMatch(/import \{ isIPv4, isIPv6 \} from 'node:net'/u)
    expect(address).not.toMatch(/\bnet\./u)
  })

  it('PRIV-02: sign-in throttling stores keyed hashes only, and every one of them expires within 24 hours', async () => {
    const { test, documents, everythingStored } = await scannedAuthApplication({
      environment: { AYUMI_TRUSTED_PROXY_HOPS: '1' },
      logLevel: 'debug',
    })
    const seeded = await seedOperator(test, { role: 'owner', secondFactor: false })
    const address = '192.0.2.201'
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await test.anonymous().post(
        '/v1/admin/auth/login',
        { email: seeded.email, password: `wrong-password-${String(attempt)}` },
        {
          headers: { 'x-forwarded-for': address, 'user-agent': 'ExampleBrowser/2.0 (canary-agent)' },
          bindings: { socketAddress: '10.1.1.1' },
        },
      )
      expect([401, 429]).toContain(response.status)
    }
    const throttles = (await documents()).filter((document) => /THROTTLE/u.test(document.pk))
    expect(throttles.length).toBeGreaterThanOrEqual(2)
    for (const document of throttles) {
      expect(document.expiresAt).toBeDefined()
      expect(remaining(document.expiresAt, test.clock.now())).toBeLessThanOrEqual(DAY)
      expect(remaining(document.expiresAt, test.clock.now())).toBeGreaterThan(0)
    }
    const stored = await everythingStored()
    for (const text of [stored, JSON.stringify(test.logs)]) {
      for (const fragment of [address, '192.0.2', '10.1.1.1', 'canary-agent', 'wrong-password']) {
        expect(text).not.toContain(fragment)
      }
    }
    expect(JSON.stringify(throttles)).not.toContain(seeded.email)
  })

  it('PRIV-03: an application user id is never stored, logged or returned; only its pseudonym is', async () => {
    const { test, everythingStored } = await scannedApplication({ logLevel: 'debug' })
    const visitor = createVisitor(test)
    const reply = await visitor.send([visitor.sessionStart(), await visitor.userLink(USER)])
    expect(reply.body.accepted).toBe(2)
    const key = test.apiKey(test.addApiKey({ scopes: ['events:write'] }))
    const fromServer = await key.post('/v1/server/events', {
      events: [
        {
          id: 'dddddddd-0000-4000-8000-00000000aaaa',
          timestamp: new Date(test.clock.now()).toISOString(),
          type: 'custom',
          name: 'purchase',
          subject: { userId: USER },
        },
      ],
    })
    expect(fromServer.status).toBe(200)
    const profileId = await visitor.profileId()
    expect(profileId).toMatch(/^u:/u)
    expect(profileId).not.toContain(USER)
    const analyst = await addOperator(test, 'admin')
    const lookup = await analyst.http.post('/v1/admin/profiles/lookup', { subject: { userId: USER } })
    expect(lookup.status).toBe(200)
    const texts = [
      await everythingStored(),
      JSON.stringify(test.logs),
      JSON.stringify(reply.body),
      await lookup.text(),
    ]
    for (const text of texts) expect(text).not.toContain(USER)
  })

  it('PRIV-04: profile properties that name a person are stored as pseudonyms, in every spelling of the key', async () => {
    const { test, everythingStored } = await scannedApplication({
      environment: { AYUMI_PII_KEYS: 'loyalty_card', AYUMI_PII_PLAIN_KEYS: 'first_name' },
    })
    const visitor = createVisitor(test)
    const personal = {
      email: 'jane.roe@example.org',
      E_Mail: 'jane.second@example.org',
      phone_number: '+81 90 0000 1111',
      FullName: 'Jane Canary Roe',
      date_of_birth: '1990-02-03',
      IP_Address: '198.51.100.99',
      loyalty_card: 'LC-CANARY-5521',
    }
    const reply = await visitor.send([
      visitor.sessionStart(),
      visitor.profileSet({ ...personal, first_name: 'Janeplain', plan: 'gold' }),
      visitor.custom('signup', { email: 'jane.event@example.org', step: 2 }),
    ])
    expect(reply.status).toBe(200)
    expect(reply.body.warnings.map((warning) => warning.reason)).toContain('pii_property')
    const properties = (await visitor.profile())?.properties ?? {}
    for (const key of Object.keys(personal)) {
      const value = properties[key]
      if (value !== undefined)
        expect([key, typeof value === 'object' ? Object.keys(value) : value]).toEqual([key, ['hashed']])
    }
    expect(
      Object.keys(properties).filter((key) => typeof properties[key] === 'object').length,
    ).toBeGreaterThanOrEqual(5)
    expect(properties.first_name).toBe('Janeplain')
    expect(properties.plan).toBe('gold')
    const stored = await everythingStored()
    for (const value of [...Object.values(personal), 'jane.event@example.org'])
      expect(stored).not.toContain(value)
  })

  it('PRIV-05: e-mail addresses and card numbers are replaced in every free-text field before it is stored', async () => {
    const { test, everythingStored } = await scannedApplication()
    const visitor = createVisitor(test, { platform: 'ios' })
    const reply = await visitor.send([
      visitor.sessionStart(),
      visitor.custom('note', {
        text: 'write to jane.roe@example.org or pay with 4111 1111 1111 1111 today',
        order: '4111-1111-1111-1111',
        plain: 'order 4111 1111 1111 1112 is not a card',
      }),
      visitor.profileSet({ memo: 'contact jane.roe@example.org' }),
      visitor.screenView('Inbox of jane.roe@example.org'),
    ])
    expect([reply.status, reply.body.accepted]).toEqual([200, 4])
    const stored = await everythingStored()
    expect(stored).not.toContain('jane.roe@example.org')
    expect(stored).not.toContain('4111 1111 1111 1111')
    expect(stored).not.toContain('4111-1111-1111-1111')
    expect(stored).toContain('[redacted:email]')
    expect(stored).toContain('[redacted:card]')
    expect(stored).toContain('4111 1111 1111 1112')
  })

  it('PRIV-06: a URL is stored without credentials, fragment, unlisted query parameters and identifiers in its path', async () => {
    const { test, everythingStored } = await scannedApplication()
    const visitor = createVisitor(test)
    const url =
      'https://jane:hunter2secret@shop.example.com/account/550e8400-e29b-41d4-a716-446655440000/orders/' +
      '0123456789abcdef0123456789abcdef?utm_source=mail&session=canarysession&email=jane.roe%40example.org&utm_campaign=spring#canaryfragment'
    const reply = await visitor.send([
      visitor.sessionStart(),
      visitor.event('page_view', {
        page: { url, referrer: 'https://search.example.org/find?q=canaryquery#frag', title: 'Orders' },
      }),
    ])
    expect([reply.status, reply.body.accepted]).toEqual([200, 2])
    const stored = await everythingStored()
    for (const fragment of [
      'hunter2secret',
      'jane:',
      '550e8400',
      '0123456789abcdef0123456789abcdef',
      'canarysession',
      'jane.roe',
      'canaryfragment',
      'canaryquery',
    ]) {
      expect(stored).not.toContain(fragment)
    }
    expect(stored).toContain(
      'https://shop.example.com/account/~/orders/~?utm_source=mail&utm_campaign=spring',
    )
    expect(stored).toContain('https://search.example.org/find')
    const hostile = await visitor.send([
      visitor.event('page_view', { page: { url: ['java', 'script:alert(1)'].join('') } }),
      visitor.event('page_view', { page: { url: 'file:///etc/canary-passwd' } }),
    ])
    expect(hostile.body.accepted).toBe(0)
    expect(await everythingStored()).not.toContain('canary-passwd')
  })

  it('PRIV-07: every stored event and profile carries the expiry of the retention period', async () => {
    const { test, documents } = await scannedApplication({
      environment: { AYUMI_EVENT_RETENTION_DAYS: '30', AYUMI_PROFILE_RETENTION_DAYS: '60' },
    })
    const once = createVisitor(test)
    await once.send([once.sessionStart(), once.custom('viewed')])
    const returning = createVisitor(test)
    await returning.send([returning.sessionStart()])
    test.clock.advance(DAY)
    returning.sessionId = `cccccccc-0000-4000-8000-${'1'.repeat(12)}`
    await returning.send([returning.sessionStart(), await returning.userLink(USER)])
    const now = test.clock.now()
    const all = await documents()
    const events = all.filter((document) => document.pk.startsWith('EVENT#'))
    expect(events.length).toBeGreaterThanOrEqual(4)
    for (const event of events) {
      expect(event.expiresAt).toBeDefined()
      expect(remaining(event.expiresAt, now)).toBeLessThanOrEqual(30 * DAY + 1000)
      expect(remaining(event.expiresAt, now)).toBeGreaterThan(28 * DAY)
    }
    const profiles = all.filter((document) => document.pk.startsWith('PROFILE#'))
    expect(profiles.length).toBeGreaterThanOrEqual(2)
    for (const profile of profiles) {
      expect([profile.pk.slice(0, 10), profile.expiresAt !== undefined]).toEqual([
        profile.pk.slice(0, 10),
        true,
      ])
      expect(remaining(profile.expiresAt, now)).toBeLessThanOrEqual(60 * DAY + 1000)
      expect(remaining(profile.expiresAt, now)).toBeGreaterThan(0)
    }
    const single = all.find(
      (document) => document.pk === `PROFILE#v:${once.visitorId}` && document.sk === 'P',
    )
    expect(remaining(single?.expiresAt, now)).toBeLessThanOrEqual(7 * DAY + 1000)
    expect(remaining(single?.expiresAt, now)).toBeGreaterThan(5 * DAY)
    const linked = all.find((document) => document.pk.startsWith('PROFILE#u:') && document.sk === 'P')
    expect(remaining(linked?.expiresAt, now)).toBeGreaterThan(58 * DAY)
    for (const document of all.filter((item) => /^(?:THROTTLE|SESSION|PREVIEW)/u.test(item.pk))) {
      expect(document.expiresAt).toBeDefined()
    }
  })

  it('PRIV-09: one person can be looked up, exported and erased by user id, with the identifier in the body only and in no log or audit entry', async () => {
    const { test, documents, everythingStored } = await scannedApplication({ logLevel: 'debug' })
    const visitor = createVisitor(test)
    await visitor.send([
      visitor.sessionStart(),
      await visitor.userLink(USER),
      visitor.profileSet({ plan: 'gold' }),
      visitor.custom('purchase', { total: 3 }),
    ])
    const profileId = await visitor.profileId()
    const routes = resolveRoutes(createModules(test.deps)).filter((route) =>
      route.path.includes('/profiles/'),
    )
    expect(routes.map((route) => routeKey(route)).sort()).toEqual([
      'POST /v1/admin/profiles/erase',
      'POST /v1/admin/profiles/events',
      'POST /v1/admin/profiles/export',
      'POST /v1/admin/profiles/lookup',
    ])
    for (const route of routes) expect(route.path).not.toContain(':')

    const admin = await addOperator(test, 'owner')
    const lookup = await admin.http.post('/v1/admin/profiles/lookup', { subject: { userId: USER } })
    expect(lookup.status).toBe(200)
    const found = await readJson<{ handle: string; profile: { properties: Record<string, unknown> } }>(lookup)
    expect(found.profile.properties.plan).toBe('gold')
    const exported = await admin.http.post('/v1/admin/profiles/export', { handle: found.handle })
    expect(exported.status).toBe(200)
    expect(await exported.text()).toContain('purchase')
    const byVisitor = await admin.http.post('/v1/admin/profiles/lookup', {
      subject: { visitorId: visitor.visitorId },
    })
    expect(byVisitor.status).toBe(200)

    let cursor: string | undefined
    for (let call = 0; call < 20; call += 1) {
      const response = await admin.http.post('/v1/admin/profiles/erase', {
        handle: found.handle,
        ...(cursor === undefined ? {} : { cursor }),
      })
      expect(response.status).toBe(200)
      const page = await readJson<ProfileEraseResponse>(response)
      if (page.done) break
      cursor = page.cursor ?? undefined
    }
    const stored = await everythingStored()
    expect(stored).not.toContain(profileId)
    expect(stored).not.toContain(visitor.visitorId)
    const personal = (await documents()).filter((document) => /^(?:PROFILE|EVENT)#/u.test(document.pk))
    expect(personal.map((document) => document.pk)).toEqual([])
    const gone = await admin.http.post('/v1/admin/profiles/lookup', { subject: { userId: USER } })
    expect(gone.status).toBe(404)
    const audit = JSON.stringify((await test.deps.auditLog.list({}, { limit: 100 })).items)
    for (const text of [audit, JSON.stringify(test.logs)]) {
      for (const fragment of [USER, visitor.visitorId, profileId]) expect(text).not.toContain(fragment)
    }
    expect(audit).toContain('profile.erase')
  })

  it('PRIV-10: the public endpoints set no cookie and return no identifier that could follow a visitor across sites', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, onlyVariant())
    const visitor = createVisitor(test)
    const responses = [
      await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()])),
      await visitor.post(
        '/v1/decide',
        visitor.envelope([], {
          sessionId: visitor.sessionId,
          location: { kind: 'page', page: { url: 'https://shop.example.com/' } },
        }),
      ),
      await visitor.post('/v1/events', { broken: true }),
      await test.request('/v1/health'),
      await test.request('/v1/events', {
        method: 'OPTIONS',
        headers: { origin: 'https://shop.example.com', 'access-control-request-method': 'POST' },
      }),
    ]
    for (const response of responses) {
      expect(response.headers.has('set-cookie')).toBe(false)
      expect(response.headers.has('etag')).toBe(false)
      expect(response.headers.get('access-control-allow-credentials')).toBeNull()
      const text = await response.text()
      expect(text).not.toContain(visitor.visitorId)
      expect(text).not.toContain(await visitor.profileId())
    }
    expect(responses[1]?.status).toBe(200)
    expect(responses[1]?.headers.get('cache-control')).toContain('no-store')
  })

  it('PRIV-12: of an operator only the e-mail address and the display name are stored as personal data', async () => {
    const { test, documents, everythingStored } = await scannedAuthApplication({
      environment: { AYUMI_TRUSTED_PROXY_HOPS: '1' },
    })
    const seeded = await seedOperator(test, {
      role: 'owner',
      secondFactor: false,
      displayName: 'Olivia Example',
    })
    const headers = {
      'x-forwarded-for': '192.0.2.210',
      'user-agent': 'ExampleBrowser/3.0 (canary-agent)',
      'accept-language': 'ja-JP-canary',
    }
    const login = await test
      .anonymous()
      .post(
        '/v1/admin/auth/login',
        { email: seeded.email, password: seeded.password },
        { headers, bindings: { socketAddress: '10.2.2.2' } },
      )
    expect(login.status).toBe(200)
    const stored = await everythingStored()
    for (const fragment of ['192.0.2.210', '10.2.2.2', 'canary-agent', 'ExampleBrowser', 'ja-JP-canary']) {
      expect(stored).not.toContain(fragment)
    }
    const operator = (await documents()).find(
      (document) =>
        document.pk.startsWith('OPERATOR') && JSON.stringify(document.data).includes('Olivia Example'),
    )
    if (operator === undefined) throw new Error('the operator document was not found')
    const flat = JSON.stringify(operator.data)
    expect(flat).toContain(seeded.email)
    const names = new Set<string>()
    const walk = (value: unknown): void => {
      if (value === null || typeof value !== 'object') return
      for (const [name, child] of Object.entries(value)) {
        names.add(name)
        walk(child)
      }
    }
    walk(operator.data)
    for (const name of names) {
      expect([
        name,
        /address|agent|phone|birth|locale|language|country|city|avatar|photo|^ip$/iu.test(name),
      ]).toEqual([name, false])
    }
    const sessions = (await documents()).filter((document) => document.pk.startsWith('SESSION'))
    expect(sessions.length).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(sessions)).not.toContain(seeded.email)
    expect(JSON.stringify(sessions)).not.toContain('Olivia')
  })

  it('PRIV-13: a message can load images from the own origins only, so showing it tells no third party', async () => {
    const test = await createTestApplication({
      environment: { AYUMI_ASSET_ORIGINS: 'https://images.example.com', AYUMI_PUBLISH_APPROVAL: 'off' },
    })
    const owner = await addOperator(test, 'owner')
    const html =
      '<p>' +
      '<img src="https://images.example.com/ok.png" alt="ok">' +
      '<img src="https://tracker.example.org/pixel.gif" alt="t">' +
      '<img src="//tracker.example.org/pixel.gif" alt="t">' +
      '<img srcset="https://tracker.example.org/a.png 1x, https://tracker.example.org/b.png 2x" alt="t">' +
      '<picture><source srcset="https://tracker.example.org/c.png"><img src="https://images.example.com/ok2.png" alt="p"></picture>' +
      '<video poster="https://tracker.example.org/poster.png"></video>' +
      '<audio src="https://tracker.example.org/a.mp3"></audio>' +
      '<a href="https://shop.example.com/" ping="https://tracker.example.org/ping">go</a>' +
      '</p>'
    const css =
      'p { background-image: url("https://tracker.example.org/bg.png"); list-style-image: url(https://tracker.example.org/li.png); }' +
      ' p { background: url("https://images.example.com/bg.png"); cursor: url(https://tracker.example.org/c.cur), auto; }'
    const draft = await createDraft(owner, { variants: [variantInput({ html, css })] })
    const content = draft.definition.variants[0]?.content
    const text = `${content?.html ?? ''}\n${content?.css ?? ''}`
    expect(text).not.toContain('tracker.example.org')
    expect(text).toContain('https://images.example.com/ok.png')
    expect(consolePolicy(['https://images.example.com'])).toContain(
      "img-src 'self' data: https://images.example.com;",
    )
    expect(consolePolicy(['https://images.example.com'])).toContain("default-src 'none'")
    expect(consolePolicy(['https://images.example.com'])).toContain("connect-src 'self'")
  })
})

describe('16.8 logs and audit details', () => {
  it('SEC-51: passwords, codes, tokens, e-mail addresses that were typed in and visitor data reach no log record, error message or audit entry', async () => {
    const { test } = await scannedAuthApplication({ mfa: 'required', logLevel: 'debug' })
    const seeded = await seedOperator(test, { role: 'owner', secondFactor: true })
    const typed = 'someone.else@example.org'
    const responses: string[] = []
    const keep = async (response: Response): Promise<Response> => {
      responses.push(await response.clone().text())
      return response
    }
    await keep(
      await test
        .anonymous()
        .post('/v1/admin/auth/login', { email: typed, password: 'typed-wrong-password-1' }),
    )
    await keep(
      await test
        .anonymous()
        .post('/v1/admin/auth/login', { email: seeded.email, password: 'typed-wrong-password-2' }),
    )
    await keep(
      await test.anonymous().post('/v1/admin/auth/token/redeem', {
        token: 'typed-credential-token-canary',
        password: 'typed-new-password-93',
      }),
    )
    const session = await signInOperator(test, seeded)
    const owner = test.operator(session)
    await keep(
      await owner.post('/v1/admin/auth/reauth', { password: 'typed-wrong-password-3', code: '000000' }),
    )
    await keep(
      await owner.post('/v1/admin/auth/password', {
        currentPassword: 'typed-wrong-password-4',
        newPassword: 'typed-new-password-94',
      }),
    )
    await keep(await owner.post('/v1/admin/profiles/lookup', { subject: { userId: 'typed-user-id-canary' } }))
    await keep(
      await owner.post('/v1/admin/operators/invitations', {
        email: 'not an address typed-canary',
        role: 'viewer',
      }),
    )
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.profileSet({ plan: 'typed-property-canary' })])
    const audit = JSON.stringify((await test.deps.auditLog.list({}, { limit: 100 })).items)
    const logs = JSON.stringify(test.logs)
    const secrets = [
      'typed-',
      typed,
      seeded.password,
      session.token,
      session.csrf,
      seeded.totpSecret ?? 'missing',
      visitor.visitorId,
      ...seeded.recoveryCodes,
    ]
    for (const secret of secrets) {
      expect(logs).not.toContain(secret)
      expect(audit).not.toContain(secret)
    }
    const errors = responses.join('\n')
    for (const secret of [
      'typed-wrong',
      'typed-new',
      'typed-credential',
      seeded.password,
      seeded.totpSecret ?? 'missing',
    ]) {
      expect(errors).not.toContain(secret)
    }
    expect(audit.length).toBeGreaterThan(50)
  })
})
