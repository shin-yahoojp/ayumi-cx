import { SANITIZER_POLICY_VERSION } from '@ayumi-cx/core'
import type { Campaign, DecideResponse, ImportBundle, ImportResult } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { createMemoryStore } from '../../src/drivers/memory.js'
import { act, actOk, createDraft, createSegment, expectError, setup, update } from '../campaigns/helpers.js'
import type { WriteResponse } from '../campaigns/helpers.js'
import { onlyVariant, variantOf } from '../ingestion/fixtures.js'
import {
  addOperator,
  definitionInput,
  readJson,
  segmentInput,
  segmentRule,
  variantInput,
} from '../support/campaigns.js'
import type { TestOperator } from '../support/campaigns.js'
import { createFakeClock, createTestApplication } from '../support/index.js'
import type { TestApplication } from '../support/index.js'
import { createVisitor, publishCampaign } from '../support/ingestion.js'

const HOSTILE_HTML = [
  '<p onclick="steal()" style="position:fixed">Hi',
  '<script>steal()</script>',
  '<a href="java&#x73;cript:steal()">one</a>',
  '<a href="&#106;avascript&colon;steal()">two</a>',
  '<a href=" jav\tascript:steal()">three</a>',
  '<a href="data:text/html,<script>steal()</script>">four</a>',
  '<img src="https://tracker.example.org/pixel.gif">',
  '<iframe src="https://example.org/"></iframe>',
  '<form action="https://example.org/"><input name="q"></form>',
  '<svg><use href="#x"/></svg><math><mi>x</mi></math>',
  '<style>p{color:blue}</style>',
  '</p>',
].join('')

const HOSTILE_CSS = [
  '@import "https://example.org/a.css";',
  'p { color: red; background: url("https://tracker.example.org/x.png"); }',
  'p::after { content: "</style><script>steal()</script>"; }',
  'a { width: expression(steal()); behavior: url(x.htc); }',
  'p { font-family: "\\3c script\\3e "; }',
  '@font-face { font-family: x; src: url(https://example.org/f.woff2); }',
].join('\n')

const FORBIDDEN = [
  'steal',
  '<script',
  'onclick',
  'javascript',
  'tracker.example.org',
  'data:text',
  '<iframe',
  '<form',
  '<svg',
  '<math',
  '@import',
  'expression(',
  'behavior',
  '@font-face',
]

function contentsOf(campaign: Campaign): string {
  return campaign.definition.variants
    .map((variant) => `${variant.content.html}\n${variant.content.css}`)
    .join('\n')
}

function webContent(message: DecideResponse['messages'][number] | undefined): { html: string; css: string } {
  const content = message?.content
  if (content === null || content === undefined || !('html' in content)) {
    throw new Error('a message with web content was expected')
  }
  return content
}

function expectClean(text: string): void {
  const lower = text.toLowerCase()
  for (const fragment of FORBIDDEN) expect(lower).not.toContain(fragment)
}

async function stored(test: TestApplication, id: string): Promise<Campaign> {
  const loaded = await test.deps.repositories.campaigns.get(id)
  if (loaded === null) throw new Error('the campaign is not stored')
  return loaded.campaign
}

function hostileDefinition(): ReturnType<typeof definitionInput> {
  return definitionInput({ variants: [variantInput({ html: HOSTILE_HTML, css: HOSTILE_CSS })] })
}

describe('16.3 message content', () => {
  it('SEC-10: create, update, duplicate and import each sanitize content before it is stored', async () => {
    const test = await setup('off')
    const owner = await addOperator(test, 'owner')

    const created = await owner.http.post('/v1/admin/campaigns', {
      name: 'Created',
      definition: hostileDefinition(),
    })
    expect(created.status).toBe(201)
    const createdBody = await readJson<WriteResponse>(created)
    expect(createdBody.sanitization.some((report) => report.removed.length > 0)).toBe(true)
    expectClean(contentsOf(await stored(test, createdBody.campaign.id)))
    expect(contentsOf(await stored(test, createdBody.campaign.id))).toContain('Hi')

    const plain = await createDraft(owner, {}, 'Plain')
    const updated = await update(owner, plain, { definition: hostileDefinition() as Campaign['definition'] })
    expect(updated.status).toBe(200)
    expectClean(contentsOf(await stored(test, plain.id)))

    const raw = await publishCampaign(
      test,
      7,
      { ...onlyVariant(), variants: [variantOf(1, HOSTILE_HTML, {})] },
      { sanitizer: { policyVersion: SANITIZER_POLICY_VERSION, configHash: '0'.repeat(64) } },
    )
    expect(contentsOf(await stored(test, raw.id))).toContain('steal')
    const duplicated = await owner.http.post(`/v1/admin/campaigns/${raw.id}/duplicate`, {})
    expect(duplicated.status).toBe(201)
    const copy = (await readJson<WriteResponse>(duplicated)).campaign
    expectClean(contentsOf(await stored(test, copy.id)))
    expect((await stored(test, copy.id)).sanitizer).toEqual(await test.deps.sanitizerStamp())

    const bundle: ImportBundle = {
      format: 'ayumi-import',
      version: 1,
      generatedAt: '2026-11-01T00:00:00.000Z',
      segments: [],
      campaigns: [{ name: 'Imported', definition: hostileDefinition() }],
    }
    const imported = await owner.http.post('/v1/admin/import', bundle)
    expect(imported.status).toBe(200)
    const result = await readJson<ImportResult>(imported)
    const importedId = result.campaigns[0]?.id ?? ''
    expectClean(contentsOf(await stored(test, importedId)))
  })

  it('SEC-11: only allow-listed elements, attributes, URL schemes, at-rules, properties and functions survive, whatever the spelling', async () => {
    const test = await setup('off')
    const owner = await addOperator(test, 'owner')
    const spellings = [
      '<ScRiPt>steal()</sCrIpT>',
      '<p/onclick=steal()>x</p>',
      '<p onclick\n=\n"steal()">x</p>',
      '<img src=x onerror=steal()>',
      '<a href="JaVaScRiPt:steal()">x</a>',
      '<a href="\u0001javascript:steal()">x</a>',
      '<a href="vbscript:steal()">x</a>',
      '<p style="background:url(javascript:steal())">x</p>',
      '<object data="https://example.org/steal"></object><embed src="https://example.org/steal">',
      '<base href="https://example.org/steal/">',
      '<meta http-equiv="refresh" content="0;url=https://example.org/steal">',
      '<link rel="stylesheet" href="https://example.org/steal.css">',
      '<noscript><p title="</noscript><img src=x onerror=steal()>"></p></noscript>',
      '<template><script>steal()</script></template>',
      '<!--<script>steal()</script>-->',
      '<textarea></textarea><script>steal()</script>',
      '<p is="steal-element" slot="steal" part="steal">x</p>',
    ]
    for (const html of spellings) {
      const campaign = await createDraft(owner, { variants: [variantInput({ html: `<p>kept</p>${html}` })] })
      const text = contentsOf(await stored(test, campaign.id)).toLowerCase()
      expect([html, text.includes('steal')]).toEqual([html, false])
      expect(text).not.toContain('<script')
      expect(text).toContain('kept')
    }
    const css = [
      'p { color: red; -moz-binding: url(steal.xml); }',
      'p { background: \\75rl(https://example.org/steal.png); }',
      'p { background: image-set("https://example.org/steal.png" 1x); }',
      '@namespace steal url(http://www.w3.org/1999/xhtml);',
      '@charset "steal";',
      'p { color: red; } @media screen { @import url(steal.css); }',
      'p { --ayumi-steal: 1; color: red; }',
      'p { --x: url(https://example.org/steal.png); color: red; }',
      'html, body, :root, :host { display: none; } p { color: red; }',
    ]
    for (const sheet of css) {
      const campaign = await createDraft(owner, { variants: [variantInput({ css: sheet })] })
      const text = contentsOf(await stored(test, campaign.id)).toLowerCase()
      expect([sheet, text.includes('steal')]).toEqual([sheet, false])
    }
  })

  it('SEC-12: URL checks run on the decoded value: an encoded scheme, an other origin and a protocol-relative address do not pass', async () => {
    const test = await setup('off')
    const owner = await addOperator(test, 'owner')
    const addresses = [
      'java&#115;cript:leak()',
      '&#x6A;&#x61;&#x76;&#x61;&#x73;&#x63;&#x72;&#x69;&#x70;&#x74;&#x3A;leak()',
      'java\nscript:leak()',
      '//leak.example.org/a.png',
      'https:leak.example.org/a.png',
      'https://shop.example.com@leak.example.org/a.png',
      'https://leak.example.org\\@shop.example.com/a.png',
      'http://leak.example.org/a.png',
      'blob:https://leak.example.org/1',
      'file:///etc/leak',
    ]
    for (const address of addresses) {
      const html = `<p><img src="${address}" alt="a"></p>`
      const campaign = await createDraft(owner, { variants: [variantInput({ html })] })
      const text = contentsOf(await stored(test, campaign.id)).toLowerCase()
      expect([address, text.includes('leak')]).toEqual([address, false])
    }
  })

  it('SEC-14: a stored stylesheet never contains "<" or a backslash', async () => {
    const test = await setup('off')
    const owner = await addOperator(test, 'owner')
    const sheets = [
      HOSTILE_CSS,
      'p { content: "\\3c /style\\3e "; color: red; }',
      'p::before { content: "<\\/style>"; }',
      'p { font-family: "a\\\nb"; color: red; }',
      '.a\\<b { color: red; }',
      'p { color: red; } /* </style> */',
    ]
    for (const css of sheets) {
      const campaign = await createDraft(owner, { variants: [variantInput({ css })] })
      for (const variant of (await stored(test, campaign.id)).definition.variants) {
        expect(variant.content.css).not.toMatch(/[<\\]/u)
      }
    }
  })

  it('SEC-15: a profile value is inserted as text and as attribute text only, never as markup', async () => {
    const test = await createTestApplication()
    const hostile = '"><img src=x onerror=steal()><script>steal()</script>'
    await publishCampaign(test, 1, {
      ...onlyVariant('<p title="{{ profile.plan }}">Hello {{ profile.plan | default: "friend" }}</p>'),
    })
    const visitor = createVisitor(test)
    await visitor.send([visitor.sessionStart(), visitor.profileSet({ plan: hostile })])
    const decided = await visitor.decide()
    expect(decided.status).toBe(200)
    const html = webContent(decided.body.messages[0]).html
    expect(html).toContain('Hello "&gt;&lt;img src=x onerror=steal()&gt;')
    expect(html).toContain('title="&quot;&gt;&lt;img')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('{{')
    expect(html.match(/<[a-z]+/gu)).toEqual(['<p'])
    expect(html).toMatch(/^<p title="[^"]*">[^<]*<\/p>$/u)
  })

  it('SEC-15: a variable outside text and the three text-like attributes is refused on save', async () => {
    const test = await setup('off')
    const owner = await addOperator(test, 'owner')
    const places = [
      '<a href="https://shop.example.com/{{ profile.nickname }}">go</a>',
      '<p class="{{ profile.nickname }}">x</p>',
      '<img src="https://shop.example.com/{{ profile.nickname }}.png" alt="x">',
      '<p>{{ profile.nickname | default: "a"b" }}</p>',
      '<p>{{ profile.__proto__ }}</p>',
      '<p>{{ constructor.constructor("steal()")() }}</p>',
    ]
    for (const html of places) {
      const response = await owner.http.post('/v1/admin/campaigns', {
        name: 'Template',
        definition: definitionInput({ variants: [variantInput({ html })] }),
      })
      expect([html, response.status]).toEqual([html, 400])
    }
    const inCss = await owner.http.post('/v1/admin/campaigns', {
      name: 'Template',
      definition: definitionInput({
        variants: [variantInput({ css: 'p::after { content: "{{ profile.nickname }}"; }' })],
      }),
    })
    expect(inCss.status).toBe(400)
  })

  it('SEC-16: content stored under an older sanitizer version or policy hash is sanitized again before it is delivered', async () => {
    const test = await createTestApplication()
    const current = await test.deps.sanitizerStamp()
    expect(current.policyVersion).toBe(SANITIZER_POLICY_VERSION)
    await publishCampaign(
      test,
      1,
      { ...onlyVariant(), variants: [variantOf(1, HOSTILE_HTML)], priority: 900, coexistence: 'parallel' },
      { sanitizer: { policyVersion: SANITIZER_POLICY_VERSION + 1, configHash: current.configHash } },
    )
    await publishCampaign(
      test,
      2,
      { ...onlyVariant(), variants: [variantOf(1, HOSTILE_HTML)], priority: 800, coexistence: 'parallel' },
      { sanitizer: { policyVersion: SANITIZER_POLICY_VERSION, configHash: 'a'.repeat(64) } },
    )
    const visitor = createVisitor(test)
    const decided = await visitor.decide([visitor.sessionStart()])
    const messages = decided.body.messages
    expect(messages).toHaveLength(2)
    for (const message of messages) {
      const content = webContent(message)
      expectClean(`${content.html}\n${content.css}`)
      expect(content.html).toContain('Hi')
    }
    expect((await test.deps.liveSet.get()).resanitized.size).toBe(2)
  })
})

async function submitted(
  author: TestOperator,
  definition: Parameters<typeof createDraft>[1] = {},
): Promise<Campaign> {
  return actOk(author, await createDraft(author, definition), 'submit')
}

describe('16.4 change control', () => {
  it('SEC-21: a write that carries an older version is refused with 409 and changes nothing', async () => {
    const test = await setup('off')
    const first = await addOperator(test, 'publisher')
    const second = await addOperator(test, 'publisher')
    const draft = await createDraft(first)
    const renamed = await update(second, draft, { name: 'Renamed by the second operator' })
    expect(renamed.status).toBe(200)
    await expectError(await update(first, draft, { name: 'Lost update' }), 409, 'version_conflict')
    await expectError(await act(first, draft, 'publish'), 409, 'version_conflict')
    await expectError(await act(first, draft, 'archive'), 409, 'version_conflict')
    const now = await stored(test, draft.id)
    expect([now.name, now.status, now.version]).toEqual(['Renamed by the second operator', 'draft', 2])

    const segment = await createSegment(first)
    const changed = await first.http.put(`/v1/admin/segments/${segment.id}`, {
      ...segmentInput('Renamed segment'),
      version: segment.version,
    })
    expect(changed.status).toBe(200)
    await expectError(
      await second.http.put(`/v1/admin/segments/${segment.id}`, {
        ...segmentInput('Lost segment update'),
        version: segment.version,
      }),
      409,
      'version_conflict',
    )
  })

  it('SEC-21: of two concurrent writes with the same version exactly one succeeds', async () => {
    const test = await setup('off')
    const first = await addOperator(test, 'publisher')
    const second = await addOperator(test, 'publisher')
    const draft = await createDraft(first)
    const responses = await Promise.all([
      update(first, draft, { name: 'First writer' }),
      update(second, draft, { name: 'Second writer' }),
      act(first, draft, 'publish'),
    ])
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409, 409])
    expect((await stored(test, draft.id)).version).toBe(2)
  })

  it('SEC-22: nobody who wrote or submitted a campaign can approve it, and nothing goes live until a second person approves', async () => {
    const test = await setup('required')
    const author = await addOperator(test, 'publisher')
    const owner = await addOperator(test, 'owner')
    const reviewer = await addOperator(test, 'publisher')
    const review = await submitted(author)
    expect(review.status).toBe('in_review')
    await expectError(await act(author, review, 'publish'), 409, 'approval_required')
    await expectError(await act(owner, review, 'publish'), 409, 'approval_required')
    await expectError(await act(author, review, 'approve'), 409, 'self_approval')
    expect((await stored(test, review.id)).status).toBe('in_review')
    expect((await test.deps.liveSet.get()).campaigns).toHaveLength(0)
    const approved = await actOk(reviewer, review, 'approve')
    expect(approved.status).toBe('published')
    test.deps.liveSet.invalidate()
    expect((await test.deps.liveSet.get()).campaigns.map((campaign) => campaign.campaignId)).toEqual([
      review.id,
    ])
  })

  it('SEC-22: a draft cannot be published directly when approval is required', async () => {
    const test = await setup('required')
    const owner = await addOperator(test, 'owner')
    const draft = await createDraft(owner)
    const direct = await act(owner, draft, 'publish')
    await expectError(direct, 409, 'approval_required')
    expect((await stored(test, draft.id)).status).toBe('draft')
    expect((await test.deps.liveSet.get()).campaigns).toHaveLength(0)
  })

  it('SEC-22: a segment rule that changed after the submission makes the approval fail', async () => {
    const test = await setup('required')
    const author = await addOperator(test, 'publisher')
    const reviewer = await addOperator(test, 'publisher')
    const segment = await createSegment(author)
    const review = await submitted(author, {
      targeting: {
        platforms: ['web'],
        audience: 'all',
        segments: { include: [segment.id], includeMode: 'any', exclude: [] },
        pages: { include: [], exclude: [] },
        screens: { include: [], exclude: [] },
      },
    })
    const changed = await author.http.put(`/v1/admin/segments/${segment.id}`, {
      name: segment.name,
      rule: segmentRule([{ kind: 'session_count', operator: 'gte', value: 5 }]),
      version: segment.version,
    })
    expect(changed.status).toBe(200)
    await expectError(await act(reviewer, review, 'approve'), 409, 'review_outdated')
    expect((await stored(test, review.id)).status).toBe('in_review')
  })
})

describe('7.9 lifecycle rows of a campaign in review when approval is switched off', () => {
  async function inReviewThenOff(): Promise<{
    off: TestApplication
    review: Campaign
    submitterId: string
    editorId: string
  }> {
    const clock = createFakeClock()
    const store = createMemoryStore({ clock })
    const strict = await createTestApplication({
      clock,
      store,
      environment: { AYUMI_PUBLISH_APPROVAL: 'required' },
    })
    const author = await addOperator(strict, 'editor')
    await addOperator(strict, 'publisher')
    await addOperator(strict, 'publisher')
    const review = await submitted(author)
    const off = await createTestApplication({
      clock,
      store,
      seed: 7741,
      environment: { AYUMI_PUBLISH_APPROVAL: 'off' },
    })
    return { off, review, submitterId: author.id, editorId: author.id }
  }

  function as(
    test: TestApplication,
    operatorId: string,
    role: 'editor' | 'publisher' | 'viewer',
  ): Promise<TestOperator> {
    return test
      .signIn({ role, operatorId })
      .then((session) => ({ session, http: test.operator(session), id: operatorId }))
  }

  it('withdraw: the submitter, or an operator with campaign:approve, takes it back to the status it came from', async () => {
    const first = await inReviewThenOff()
    const submitter = await as(first.off, first.submitterId, 'editor')
    expect((await actOk(submitter, first.review, 'withdraw')).status).toBe('draft')

    const second = await inReviewThenOff()
    const stranger = await addOperator(second.off, 'editor')
    await expectError(await act(stranger, second.review, 'withdraw'), 403, 'forbidden')
    const approver = await addOperator(second.off, 'publisher')
    expect((await actOk(approver, second.review, 'withdraw')).status).toBe('draft')
    expect((await second.off.deps.liveSet.get()).campaigns).toHaveLength(0)
  })

  it('approve: publishes, and the two-person rule still holds for the submitter', async () => {
    const { off, review, submitterId } = await inReviewThenOff()
    const submitter = await as(off, submitterId, 'publisher')
    await expectError(await act(submitter, review, 'approve'), 409, 'self_approval')
    const approver = await addOperator(off, 'publisher')
    expect((await actOk(approver, review, 'approve')).status).toBe('published')
    off.deps.liveSet.invalidate()
    expect((await off.deps.liveSet.get()).campaigns.map((campaign) => campaign.campaignId)).toEqual([
      review.id,
    ])
  })

  it('reject: needs campaign:approve and a note, and takes it back to the status it came from', async () => {
    const { off, review, submitterId } = await inReviewThenOff()
    const submitter = await as(off, submitterId, 'editor')
    await expectError(await act(submitter, review, 'reject', { note: 'Not yet' }), 403, 'forbidden')
    const approver = await addOperator(off, 'publisher')
    expect((await act(approver, review, 'reject')).status).toBe(400)
    const rejected = await actOk(approver, review, 'reject', { note: 'Shorten the headline' })
    expect(rejected.status).toBe('draft')
    expect((await off.deps.liveSet.get()).campaigns).toHaveLength(0)
  })
})
