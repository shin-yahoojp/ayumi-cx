import { createHmac, hkdfSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalJson } from '@ayumi-cx/core'
import type { AuditEntry, AuditVerification } from '@ayumi-cx/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveRoutes } from '../../src/kernel/http/routes.js'
import { TransientStoreError } from '../../src/kernel/ports/document-store.js'
import { createModules } from '../../src/modules/index.js'
import { loadStaticSite } from '../../src/static/index.js'
import type { StaticSite } from '../../src/static/index.js'
import { keys } from '../../src/storage/keys.js'
import { actOk, createDraft, expectError } from '../campaigns/helpers.js'
import { CLIENT_BODY, writeStaticTree } from '../cloud/static-tree.js'
import { onlyVariant } from '../ingestion/fixtures.js'
import {
  enrollSecondFactor,
  fakePasswordHash,
  seedOperator,
  signInOperator,
  submitPassword,
} from '../support/auth.js'
import { addOperator, readJson, segmentInput } from '../support/campaigns.js'
import { TEST_SECRET_VALUES, createTestApplication, createTestConfig, testSecret } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { createVisitor, publishCampaign, uniqueId } from '../support/ingestion.js'
import { SOURCE_ROOT, scannedApplication, scannedAuthApplication, sourceFiles } from './scan.js'
import { routeKey } from './spec-routes.js'

const TEN_MINUTES = 10 * 60 * 1000

describe('16.2 second factor and recent authentication', () => {
  it('SEC-03: the second-factor secret, the recovery codes, the password and the session token are stored only encrypted or hashed', async () => {
    const { test, everythingStored } = await scannedAuthApplication({ mfa: 'required' })
    const seeded = await seedOperator(test, { role: 'owner', secondFactor: false })
    const step = await submitPassword(test, seeded.email, seeded.password)
    const pending = await signInOperator(test, seeded)
    const enrolled = await enrollSecondFactor(test, pending)
    expect(enrolled.recoveryCodes).toHaveLength(10)
    for (const code of enrolled.recoveryCodes) expect(code.replace(/[- ]/gu, '')).toMatch(/^[A-Z2-7]{16}$/u)
    expect(enrolled.secret).toMatch(/^[A-Z2-7]{32}$/u)
    const text = await everythingStored()
    const secrets = [
      enrolled.secret,
      Buffer.from(enrolled.secret).toString('base64'),
      seeded.password,
      enrolled.session.token,
      pending.token,
      step.token ?? 'missing',
      ...enrolled.recoveryCodes,
      ...enrolled.recoveryCodes.map((code) => code.replace(/[- ]/gu, '')),
    ]
    for (const secret of secrets) expect(text).not.toContain(secret)
    const stored = await test.deps.repositories.operators.get(seeded.operator.id)
    expect(stored?.credentials.recoveryCodeHashes).toHaveLength(10)
    for (const hash of stored?.credentials.recoveryCodeHashes ?? []) expect(hash).toMatch(/^[0-9a-f]{64}$/u)
    expect(JSON.stringify(test.logs)).not.toContain(enrolled.secret)
  })

  it('SEC-25: exactly the operations of SEC-25 are marked for recent authentication', async () => {
    const test = await createTestApplication()
    const marked = resolveRoutes(createModules(test.deps))
      .filter((route) => route.access.kind === 'operator' && route.access.reauth)
      .map((route) => routeKey(route))
      .sort()
    expect(marked).toEqual(
      [
        'POST /v1/admin/email/:id/approve',
        'POST /v1/admin/operators/invitations',
        'PATCH /v1/admin/operators/:id',
        'POST /v1/admin/operators/:id/reset-credentials',
        'POST /v1/admin/api-keys',
        'POST /v1/admin/profiles/export',
        'POST /v1/admin/profiles/erase',
        'POST /v1/admin/auth/password',
        'POST /v1/admin/auth/mfa/enroll',
        'POST /v1/admin/auth/mfa/confirm',
        'POST /v1/admin/auth/mfa/recovery-codes',
        'POST /v1/admin/auth/mfa/disable',
        'DELETE /v1/admin/auth/mfa/totp',
        'POST /v1/admin/auth/passkeys/registration-options',
        'POST /v1/admin/auth/passkeys',
        'DELETE /v1/admin/auth/passkeys/:id',
      ].sort(),
    )
  })

  it('SEC-25: approving the own submission under the single-approver rule needs recent authentication', async () => {
    const test = await createTestApplication({ environment: { AYUMI_PUBLISH_APPROVAL: 'required' } })
    const stale = await addOperator(test, 'owner', { authenticatedAt: test.clock.now() - TEN_MINUTES - 1000 })
    const review = await actOk(stale, await createDraft(stale), 'submit')
    const refused = await stale.http.post(`/v1/admin/campaigns/${review.id}/approve`, {
      version: review.version,
    })
    await expectError(refused, 403, 'reauth_required')
    expect((await test.deps.repositories.campaigns.get(review.id))?.campaign.status).toBe('in_review')
    const session = await test.signIn({
      role: 'owner',
      operatorId: stale.id,
      authenticatedAt: test.clock.now(),
    })
    const approved = await test
      .operator(session)
      .post(`/v1/admin/campaigns/${review.id}/approve`, { version: review.version })
    expect(approved.status).toBe(200)
    const body = await readJson<{ campaign: { status: string; review?: { solo?: boolean } } }>(approved)
    expect(body.campaign.status).toBe('published')
  })
})

describe('16.6 infrastructure and secrets', () => {
  it('SEC-44: no secret appears in a response, a log record or a stored document', async () => {
    const edge = testSecret(0x51)
    const { test, everythingStored } = await scannedApplication({
      logLevel: 'debug',
      environment: { AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'X-Edge-Client' },
      secrets: { edge },
      webManifest: {
        current: '1.2.0',
        files: {
          '1.2.0': {
            file: 'ayumi-1.2.0.js',
            integrity: `sha384-${Buffer.alloc(48, 7).toString('base64')}`,
            bytes: 9100,
            gzipBytes: 4100,
          },
        },
      },
    })
    const through = { 'x-ayumi-edge-auth': edge, 'x-edge-client': '192.0.2.44' }
    const bodies: string[] = []
    const collect = async (response: Response): Promise<void> => {
      bodies.push(await response.text(), JSON.stringify([...response.headers.entries()]))
    }
    await collect(await test.request('/v1/health'))
    await collect(await test.request('/v1/admin/meta', { headers: through }))
    await collect(await test.request('/v1/admin/meta'))
    await collect(
      await test.request('/v1/admin/meta', { headers: { 'x-ayumi-edge-auth': testSecret(0x52) } }),
    )
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    for (const path of ['/v1/admin/settings', '/v1/admin/installation', '/v1/admin/audit-logs']) {
      const response = await owner.get(path, { headers: through })
      expect([path, response.status]).toEqual([path, 200])
      await collect(response)
    }
    const visitor = createVisitor(test)
    const sent = await visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()]), {
      headers: through,
    })
    expect(sent.status).toBe(200)
    await collect(sent)
    const haystacks = [bodies.join('\n'), JSON.stringify(test.logs), await everythingStored()]
    const secrets = [
      TEST_SECRET_VALUES.master,
      TEST_SECRET_VALUES.token,
      TEST_SECRET_VALUES.identity,
      edge,
      Buffer.from(TEST_SECRET_VALUES.master, 'base64').toString('hex'),
      Buffer.from(TEST_SECRET_VALUES.master, 'base64').toString('base64url'),
      Buffer.from(TEST_SECRET_VALUES.token, 'base64').toString('hex'),
      Buffer.from(TEST_SECRET_VALUES.identity, 'base64').toString('hex'),
    ]
    for (const haystack of haystacks) {
      expect(haystack.length).toBeGreaterThan(100)
      for (const secret of secrets) expect(haystack).not.toContain(secret)
    }
  })

  it('SEC-44: the bootstrap password hash is stored only as the credential of the first owner and is never returned or logged', async () => {
    const bootstrapHash = fakePasswordHash('first-owner-passphrase-93')
    const { test, documents } = await scannedAuthApplication({
      logLevel: 'debug',
      environment: { AYUMI_BOOTSTRAP_ADMIN_EMAIL: 'first.owner@example.com' },
      secrets: { bootstrapPasswordHash: bootstrapHash },
    })
    const step = await submitPassword(test, 'first.owner@example.com', 'first-owner-passphrase-93')
    expect(step.response.status).toBe(200)
    const holders = (await documents()).filter((document) => JSON.stringify(document).includes(bootstrapHash))
    expect(holders.map((document) => document.pk.split('#')[0])).toEqual(['OPERATOR'])
    expect(JSON.stringify(test.logs)).not.toContain(bootstrapHash)
    expect(await step.response.text()).not.toContain(bootstrapHash)
  })

  it('SEC-47: a request is logged as one JSON record with request id, route template, status and duration, and nothing of its path values, query or body', async () => {
    const test = await createTestApplication({ logLevel: 'debug' })
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    const id = 'cmp_01HZZZZZZZZZZZZZZZZZZZZZZZ'
    test.logs.length = 0
    const response = await owner.get(`/v1/admin/campaigns/${id}`, { query: { search: 'canary-query' } })
    await owner.post('/v1/admin/profiles/lookup', { subject: { userId: 'canary-user-id' } })
    const unknown = await test.request('/v1/admin/canary-path/canary-segment?canary-query=1')
    expect(unknown.status).toBe(404)
    const requests = test.logs.filter((record) => record.event === 'request')
    expect(requests).toHaveLength(3)
    expect(requests[0]).toEqual({
      time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u) as string,
      level: 'info',
      event: 'request',
      requestId: response.headers.get('x-request-id'),
      method: 'GET',
      route: '/v1/admin/campaigns/:id',
      status: response.status,
      durationMs: expect.any(Number) as number,
    })
    expect(requests[1]?.route).toBe('/v1/admin/profiles/lookup')
    const text = JSON.stringify(test.logs)
    for (const fragment of [id, 'canary', '?', 'cookie']) expect(text).not.toContain(fragment)
    for (const record of test.logs) expect(() => JSON.stringify(record)).not.toThrow()
  })
})

describe('static files under attack', () => {
  const ORIGIN = 'http://localhost:8787'
  let root: string
  let site: StaticSite

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'ayumi-verify-static-'))
    writeStaticTree(root)
    site = await loadStaticSite({ directory: root, config: createTestConfig(), edgeSecrets: [] })
  })

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function get(path: string, headers: Record<string, string> = {}): Response | null {
    return site.respond(new Request(`${ORIGIN}${path}`, { headers }))
  }

  it('SEC-48: every static response carries nosniff and no-referrer, and no cookie', () => {
    for (const path of site.paths) {
      const response = get(path)
      expect([path, response?.headers.get('x-content-type-options')]).toEqual([path, 'nosniff'])
      expect([path, response?.headers.get('referrer-policy')]).toEqual([path, 'no-referrer'])
      expect(response?.headers.has('set-cookie')).toBe(false)
    }
  })

  it('SEC-35: only the client script files are readable across origins, with a wildcard and without credentials', () => {
    for (const path of site.paths) {
      const response = get(path, { origin: 'https://attacker.example.org' })
      const expected = /^\/ayumi[^/]*\.js$/u.test(path) ? '*' : null
      expect([path, response?.headers.get('access-control-allow-origin') ?? null]).toEqual([path, expected])
      expect(response?.headers.has('access-control-allow-credentials')).toBe(false)
    }
  })

  it('SEC-48: a response does not depend on request headers an attacker controls, so a shared cache cannot be poisoned', async () => {
    const hostile = {
      host: 'attacker.example.org',
      'x-forwarded-host': 'attacker.example.org',
      'x-forwarded-proto': 'http',
      'x-forwarded-prefix': '/attacker',
      'x-original-url': '/admin/index.html',
      'x-rewrite-url': '/admin/index.html',
      'x-http-method-override': 'DELETE',
      origin: 'https://attacker.example.org',
      referer: 'https://attacker.example.org/',
      cookie: 'ayumi_session=attacker',
      range: 'bytes=0-3',
      'if-none-match': '"attacker"',
    }
    for (const path of [...site.paths, '/', '/admin']) {
      const plain = get(path)
      const attacked = get(path, hostile)
      expect([path, attacked?.status]).toEqual([path, plain?.status])
      const headers = JSON.stringify([...(attacked?.headers.entries() ?? [])])
      expect(headers).not.toContain('attacker')
      const location = attacked?.headers.get('location')
      if (location !== null && location !== undefined) expect(location.startsWith('/')).toBe(true)
      if (plain?.status === 200) expect(await attacked?.text()).toBe(await plain.text())
    }
    expect(await get('/ayumi.js')?.text()).toBe(CLIENT_BODY)
  })

  it('SEC-48: a compressed response says that it varies by Accept-Encoding, and a query string selects nothing else', async () => {
    const compressed = get('/ayumi.js', { 'accept-encoding': 'gzip' })
    expect(compressed?.headers.get('content-encoding')).toBe('gzip')
    expect(compressed?.headers.get('vary')?.toLowerCase()).toContain('accept-encoding')
    expect(get('/ayumi.js')?.headers.get('vary')?.toLowerCase()).toContain('accept-encoding')
    const withQuery = get('/ayumi.js?callback=%3Cscript%3Esteal()%3C/script%3E&x=/admin/index.html')
    if (withQuery !== null) {
      expect(await withQuery.text()).toBe(CLIENT_BODY)
      expect(JSON.stringify([...withQuery.headers.entries()])).not.toContain('steal')
    }
  })
})

describe('16.8 application hardening', () => {
  const files = sourceFiles()

  it('SEC-50: the source contains no dynamic code evaluation', () => {
    expect(files.length).toBeGreaterThan(80)
    const patterns = [
      /\beval\s*\(/u,
      /\bnew\s+Function\b/u,
      /\bFunction\s*\(/u,
      /\bset(?:Timeout|Interval|Immediate)\s*\(\s*['"`]/u,
      /\bvm\.(?:runIn|Script|compileFunction)/u,
      /from\s+['"]node:vm['"]/u,
      /\bimport\s*\(\s*[^'"`)]/u,
      /\brequire\s*\(\s*[^'"`)]/u,
    ]
    for (const file of files) {
      for (const pattern of patterns) {
        expect([file.path.slice(SOURCE_ROOT.length), pattern.source, pattern.test(file.text)]).toEqual([
          file.path.slice(SOURCE_ROOT.length),
          pattern.source,
          false,
        ])
      }
    }
  })

  it('SEC-52: every regular expression in the source is built from literals of the program', () => {
    const constructed = files.flatMap((file) =>
      [...file.text.matchAll(/new RegExp\(([^\n]*)/gu)].map((match) => ({
        file: file.path.slice(SOURCE_ROOT.length),
        argument: match[1] ?? '',
      })),
    )
    for (const use of constructed) {
      const names = [...use.argument.matchAll(/\$\{([^}]*)\}/gu)].map((match) => match[1] ?? '')
      for (const name of names)
        expect([use.file, name]).toEqual([use.file, expect.stringMatching(/^[A-Z][A-Z0-9_]*$/u)])
      expect([use.file, /^[`'"]/u.test(use.argument.trim()) || use.argument.trim() === '']).toEqual([
        use.file,
        true,
      ])
    }
    for (const file of files) {
      expect([
        file.path.slice(SOURCE_ROOT.length),
        /\.(?:match|matchAll|replace|replaceAll|search|split)\(\s*new RegExp/u.test(file.text),
      ]).toEqual([file.path.slice(SOURCE_ROOT.length), false])
    }
  })

  it('SEC-52: text built to make a scanner or a matcher backtrack is handled in linear time', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, {
      ...onlyVariant(),
      targeting: {
        platforms: ['web'],
        audience: 'all',
        segments: { include: [], includeMode: 'any', exclude: [] },
        pages: {
          include: [{ type: 'glob', value: 'https://shop.example.com/*a*a*a*a*a*a*a*a*a*a*a*a*b' }],
          exclude: [],
        },
        screens: { include: [], exclude: [] },
      } as never,
    }).catch(() => undefined)
    const visitor = createVisitor(test)
    const hostile = [
      `${'a@'.repeat(500)}a`,
      `${'a.'.repeat(500)}@${'a-'.repeat(15)}`,
      `${'4111 '.repeat(200)}x`,
      '1-'.repeat(510),
      '%'.repeat(1024),
      `${'a'.repeat(1000)}@${'b'.repeat(23)}`,
    ]
    const started = performance.now()
    for (let round = 0; round < 5; round += 1) {
      const reply = await visitor.send(
        hostile.map((value, index) =>
          visitor.custom(`hostile_${String(index)}`, {
            note: value.slice(0, 1024),
            again: value.slice(0, 1024),
          }),
        ),
      )
      expect(reply.status).toBe(200)
      const decided = await visitor.decide([visitor.pageView(`https://shop.example.com/${'a'.repeat(1900)}`)])
      expect(decided.status).toBe(200)
    }
    expect(performance.now() - started).toBeLessThan(3_000)
  })

  it('SEC-55: every comparison with a secret, token, digest or code goes through a constant-time function', () => {
    const expected: [string, RegExp][] = [
      ['/kernel/security/guards.ts', /constantTimeEqual\(secret, candidate\)/u],
      ['/kernel/security/guards.ts', /constantTimeEqual\(key, candidate\)/u],
      ['/kernel/security/guards.ts', /verifyKeyedHash\(deps\.csrfKey, principal\.sessionId, candidate\)/u],
      [
        '/modules/auth/api-key-authenticator.ts',
        /constantTimeEqual\(digest, record\?\.value\.secretHash \?\? NO_MATCH_DIGEST\)/u,
      ],
      ['/modules/auth/credential-tokens.ts', /constantTimeEqual\(pending, tokenHash\)/u],
      ['/storage/operators.ts', /constantTimeEqual\(device\.hash, deviceHash\)/u],
      ['/storage/environment.ts', /constantTimeEqual\(marker\.value\.check, await checkValue\(\)\)/u],
    ]
    for (const [path, pattern] of expected) {
      const file = files.find((candidate) => candidate.path.endsWith(path))
      expect([path, pattern.source, file !== undefined && pattern.test(file.text)]).toEqual([
        path,
        pattern.source,
        true,
      ])
    }
  })

  it('SEC-55: a wrong credential fails the same way whether its first or its last character is wrong', async () => {
    const test = await createTestApplication({
      environment: { AYUMI_EDGE: 'required', AYUMI_CLIENT_ADDRESS_HEADER: 'X-Edge-Client' },
      secrets: { edge: testSecret(0x51) },
    })
    const secret = testSecret(0x51)
    const candidates = [
      `X${secret.slice(1)}`,
      `${secret.slice(0, -2)}X=`,
      secret.slice(0, 10),
      `${secret}${secret}`,
      '',
      ' ',
    ]
    for (const candidate of candidates) {
      const response = await test.request('/v1/admin/meta', { headers: { 'x-ayumi-edge-auth': candidate } })
      expect([candidate, response.status]).toEqual([candidate, 403])
      expect((await readJson<{ error: { code: string } }>(response)).error.code).toBe('edge_required')
    }
    expect((await test.request('/v1/admin/meta', { headers: { 'x-ayumi-edge-auth': secret } })).status).toBe(
      200,
    )
  })

  it('SEC-59: a failing store never shows through: no driver message, query text, path or stack in any error response', async () => {
    const test = await createTestApplication()
    await publishCampaign(test, 1, onlyVariant())
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    const key = test.apiKey(test.addApiKey({ scopes: ['events:write'] }))
    const visitor = createVisitor(test)
    const canary =
      'SELECT canary FROM documents WHERE pk = /Users/canary/driver.sqlite at Driver.run (file:///canary.js:1:1)'
    const requests: (() => Promise<Response>)[] = [
      () => owner.get('/v1/admin/campaigns'),
      () => owner.get('/v1/admin/audit-logs'),
      () => owner.get('/v1/admin/audit-logs/verify'),
      () => owner.get('/v1/admin/analytics/overview'),
      () => owner.post('/v1/admin/segments', segmentInput('Canary')),
      () => owner.post('/v1/admin/profiles/lookup', { subject: { userId: 'someone' } }),
      () =>
        key.post('/v1/server/events', {
          events: [
            {
              id: uniqueId('dddddddd'),
              timestamp: new Date(test.clock.now()).toISOString(),
              type: 'custom',
              name: 'purchase',
              subject: { userId: 'someone' },
            },
          ],
        }),
      () => visitor.post('/v1/events', visitor.envelope([visitor.sessionStart()])),
    ]
    for (const [index, send] of requests.entries()) {
      for (const error of [
        new TransientStoreError({ cause: new Error(canary) }),
        new Error(canary),
        new TypeError(canary),
      ]) {
        test.store.clearFailures()
        test.store.failNext('any', { times: 50, error })
        const response = await send()
        test.store.clearFailures()
        const text = await response.text()
        expect([index, response.status >= 500]).toEqual([index, true])
        for (const fragment of ['canary', 'SELECT', '/Users', 'file://', ' at ', 'Driver', 'stack']) {
          expect([index, fragment, text.includes(fragment)]).toEqual([index, fragment, false])
        }
        const body = JSON.parse(text) as { error: { code: string; message: string; requestId: string } }
        expect(['unavailable', 'internal_error']).toContain(body.error.code)
        expect(Object.keys(body.error).sort()).toEqual(['code', 'message', 'requestId'])
      }
    }
    expect(JSON.stringify(test.logs)).not.toContain('canary')
  })

  it('SEC-59: a request that is not valid JSON, has no route or uses another method is answered without internals', async () => {
    const test = await createTestApplication()
    const responses = [
      await test.request('/v1/events', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{"a":',
      }),
      await test.request('/v1/%E0%A4%A'),
      await test.request('/v1/admin/../../etc/passwd'),
      await test.request('/v1/events', { method: 'DELETE' }),
      await test.request('/v1/admin/campaigns', { method: 'PUT' }),
    ]
    for (const response of responses) {
      const text = await response.text()
      expect(response.status).toBeGreaterThanOrEqual(400)
      expect(response.status).toBeLessThan(500)
      for (const fragment of [
        'SyntaxError',
        'Unexpected',
        ' at ',
        'node:',
        '/src/',
        '.ts',
        '.js',
        'position',
      ]) {
        expect([response.status, fragment, text.includes(fragment)]).toEqual([
          response.status,
          fragment,
          false,
        ])
      }
    }
  })

  it('SEC-65: the container runs as a non-root user from a pinned slim image and starts no shell', () => {
    const dockerfile = readFileSync(join(SOURCE_ROOT, '..', 'Dockerfile'), 'utf8')
    const runtime = dockerfile.slice(dockerfile.lastIndexOf('FROM '))
    expect(dockerfile).toMatch(/^ARG NODE_IMAGE=node:24-[a-z]+-slim@sha256:[0-9a-f]{64}$/mu)
    expect(runtime).toMatch(/^USER node$/mu)
    expect(runtime).not.toMatch(/^USER (?:root|0)\b/mu)
    expect(runtime.indexOf('USER node')).toBeLessThan(runtime.indexOf('CMD '))
    expect(runtime).toMatch(/^CMD \["node", /mu)
    expect(runtime).not.toMatch(/^(?:RUN|ADD|VOLUME) /mu)
    expect(runtime).not.toMatch(/AYUMI_[A-Z_]*(?:SECRET|PASSWORD|HASH)/u)
    expect(dockerfile).toContain('--frozen-lockfile --ignore-scripts')
  })

  it('SEC-65: the server process writes no file: outside the local object directory nothing in the source opens a file for writing', () => {
    const writers =
      /\b(?:writeFile|appendFile|createWriteStream|mkdir|mkdtemp|rename|unlink|rm|copyFile|symlink|chmod)(?:Sync)?\s*\(/u
    const using = files
      .filter((file) => writers.test(file.text))
      .map((file) => file.path.slice(SOURCE_ROOT.length))
    expect(using).toEqual(['/drivers/object-directory.ts'])
  })
})

function auditKey(test: TestApplication): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(TEST_SECRET_VALUES.master, 'base64'),
      test.config.env,
      'ayumi/audit/v1',
      32,
    ),
  )
}

async function chain(test: TestApplication): Promise<AuditEntry[]> {
  return [...(await test.deps.auditLog.list({}, { limit: 100 })).items].reverse()
}

async function someAuditedActions(test: TestApplication): Promise<void> {
  const owner = await addOperator(test, 'owner')
  const draft = await createDraft(owner)
  const published = await actOk(owner, draft, 'publish')
  await actOk(owner, published, 'pause')
  await owner.http.post('/v1/admin/segments', segmentInput('Audited'))
}

describe('16.10 audit log', () => {
  it('SEC-72: every hash is HMAC-SHA-256 under the audit key over the previous hash, a line feed and the canonical entry without its hash', async () => {
    const test = await createTestApplication({ environment: { AYUMI_PUBLISH_APPROVAL: 'off' } })
    await someAuditedActions(test)
    const entries = await chain(test)
    expect(entries.length).toBeGreaterThanOrEqual(3)
    const key = auditKey(test)
    let previous = '0'.repeat(64)
    for (const [index, entry] of entries.entries()) {
      const { hash, ...rest } = entry
      expect(entry.seq).toBe(index + 1)
      expect(entry.prevHash).toBe(previous)
      expect(hash).toBe(
        createHmac('sha256', key)
          .update(`${previous}\n${canonicalJson(rest)}`)
          .digest('hex'),
      )
      previous = hash
    }
  })

  it('SEC-72: concurrent changes end in one chain without a gap, a duplicate or a fork', async () => {
    const test = await createTestApplication({ environment: { AYUMI_PUBLISH_APPROVAL: 'off' } })
    const owner = await addOperator(test, 'owner')
    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        owner.http.post('/v1/admin/segments', segmentInput(`Segment ${String(index)}`)),
      ),
    )
    const created = responses.filter((response) => response.status === 201).length
    expect(created).toBeGreaterThanOrEqual(1)
    for (const response of responses) expect([201, 503]).toContain(response.status)
    const entries = await chain(test)
    expect(entries.map((entry) => entry.seq)).toEqual(entries.map((_, index) => index + 1))
    expect(
      entries.filter((entry) => entry.action === 'segment.create' && entry.outcome === 'success').length,
    ).toBeGreaterThanOrEqual(created)
    const verified = await readJson<AuditVerification>(await owner.http.get('/v1/admin/audit-logs/verify'))
    expect([verified.valid, verified.checked]).toEqual([true, entries.length])
  })

  it('SEC-74: after every append the log holds a checkpoint with the sequence number and the hash of that entry', async () => {
    const test = await createTestApplication({ environment: { AYUMI_PUBLISH_APPROVAL: 'off' } })
    await someAuditedActions(test)
    const entries = await chain(test)
    const checkpoints = test.logs.filter((record) => record.event === 'audit_checkpoint')
    expect(checkpoints.map((record) => [record.auditSeq, record.auditChain])).toEqual(
      entries.map((entry) => [entry.seq, entry.hash]),
    )
    for (const record of checkpoints) {
      expect(Object.keys(record).sort()).toEqual(['auditChain', 'auditSeq', 'event', 'level', 'time'])
    }
  })

  it('SEC-75: verification over HTTP finds an entry that was changed, removed or re-chained by somebody with database access', async () => {
    const test = await createTestApplication({ environment: { AYUMI_PUBLISH_APPROVAL: 'off' } })
    await someAuditedActions(test)
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    const verify = async (): Promise<AuditVerification> => {
      const response = await owner.get('/v1/admin/audit-logs/verify')
      expect(response.status).toBe(200)
      return readJson<AuditVerification>(response)
    }
    const entries = await chain(test)
    const intact = await verify()
    expect(intact).toEqual({ valid: true, checked: entries.length, headSeq: entries.length, nextSeq: null })

    const target = keys.auditEntry(2)
    const original = await test.store.inner.get<Record<string, unknown>>(target.pk, target.sk)
    if (original === null) throw new Error('the second entry is not stored')
    const rewrite = async (data: Record<string, unknown>): Promise<void> => {
      await test.store.inner.put({ pk: target.pk, sk: target.sk, data })
    }
    await rewrite({ ...original.data, action: 'campaign.archive' })
    expect(await verify()).toMatchObject({ valid: false, firstInvalidSeq: 2 })

    const forged = { ...original.data, action: 'campaign.archive' } as Record<string, unknown>
    const withoutHash = Object.fromEntries(Object.entries(forged).filter(([name]) => name !== 'hash'))
    const wrongKey = createHmac('sha256', Buffer.alloc(32, 9))
      .update(`${String(forged.prevHash)}\n${canonicalJson(withoutHash)}`)
      .digest('hex')
    await rewrite({ ...forged, hash: wrongKey })
    expect(await verify()).toMatchObject({ valid: false, firstInvalidSeq: 2 })

    await test.store.inner.delete(target.pk, target.sk)
    expect((await verify()).valid).toBe(false)

    await rewrite(original.data)
    expect(await verify()).toEqual(intact)
  })

  it('SEC-73: no route changes or deletes an audit entry', async () => {
    const test = await createTestApplication()
    const routes = resolveRoutes(createModules(test.deps)).filter((route) => route.path.includes('audit'))
    expect(routes.map((route) => routeKey(route)).sort()).toEqual([
      'GET /v1/admin/audit-logs',
      'GET /v1/admin/audit-logs/verify',
    ])
    const owner = test.operator(await test.signIn({ role: 'owner' }))
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of ['/v1/admin/audit-logs', '/v1/admin/audit-logs/1', '/v1/admin/audit-logs/verify']) {
        const response = await owner.request(method, path, {})
        expect([method, path, [404, 405].includes(response.status)]).toEqual([method, path, true])
      }
    }
  })
})
