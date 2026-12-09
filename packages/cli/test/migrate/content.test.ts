import { importBundleSchema } from '@ayumi-cx/core'
import { describe, expect, it } from 'vitest'
import { convertPlaceholders, imageOrigins } from '../../src/migrate/content.js'
import { addFile, migrate, outFile, outJson, ROOT } from './support.js'
import { withFixtures } from './support.js'

interface Report {
  groups: { id: string; selected: boolean }[]
  campaigns: { name: string; variants: number; trigger: string }[]
  unmapped: { file: string; path: string }[]
  contentProblems: { file: string; path: string; reason: string }[]
  externalImageOrigins: string[]
  sanitizerRemovals: { campaign: string; removed: { html: { kind: string; name: string }[] } }[]
}

async function runAll(
  argv: string[] = ['--all'],
): Promise<{ code: number; report: Report; io: ReturnType<typeof withFixtures> }> {
  const io = withFixtures({}, ['site-messages'])
  const code = await migrate(io, ['--non-interactive', '--yes', '--source', 'site-messages', ...argv])
  const report = code === 0 ? (outJson(io, 'report.json') as unknown as Report) : ({} as Report)
  return { code, report, io }
}

describe('placeholders and image origins', () => {
  it('converts placeholders in text and counts the others as unsupported', () => {
    const result = convertPlaceholders(
      '<p title="{{a}}">Hi {{ name }}, ${b} #{c} %d% 50% off</p><script>{{x}}</script>',
    )
    expect(result.html).toBe(
      '<p title="{{a}}">Hi {{ profile.name }}, {{ profile.b }} {{ profile.c }} {{ profile.d }} 50% off</p><script>{{x}}</script>',
    )
    expect(result.unsupported).toBe(2)
  })

  it('collects external image hosts from markup and styles', () => {
    expect(
      imageOrigins(
        '<img src="https://a.example.org/x.png"><img src=//b.example.org/y>',
        '.x{background:url("https://c.example.org/z")}',
      ),
    ).toEqual(['a.example.org', 'b.example.org', 'c.example.org'])
  })
})

describe('message templates and delivery definitions', () => {
  it('lists templates and definitions as candidate groups by file and converts nothing without a selection', async () => {
    const io = withFixtures({}, ['site-messages'])
    expect(
      await migrate(io, ['--non-interactive', '--dry-run', '--format', 'json', '--source', 'site-messages']),
    ).toBe(0)
    const report = JSON.parse(io.stdout.join('\n')) as Report
    expect(report.groups.map((group) => [group.id, group.selected])).toEqual([
      ['definitions:site-messages/delivery.json', false],
      ['templates:site-messages/popups/spring-popup.css', false],
      ['templates:site-messages/popups/spring-popup.html', false],
    ])
    expect(report.campaigns).toEqual([])
  })

  it('maps delivery definitions to draft campaigns and lists unmapped keys', async () => {
    const { code, report, io } = await runAll()
    expect(code).toBe(0)
    const bundle = importBundleSchema.parse(outJson(io, 'import.json'))
    const welcome = bundle.campaigns.find((campaign) => campaign.name === 'Welcome back')
    expect(welcome?.definition.targeting).toMatchObject({
      platforms: ['web'],
      audience: 'identified',
      deviceTypes: ['mobile', 'desktop'],
      pages: {
        include: [{ field: 'path', operator: 'glob', value: '/shop/*' }],
        exclude: [{ field: 'path', operator: 'contains', value: '/shop/checkout' }],
      },
    })
    expect(welcome?.definition.trigger).toEqual({ type: 'dwell', seconds: 5 })
    expect(welcome?.definition.frequency).toMatchObject({
      maxImpressionsTotal: 3,
      maxImpressionsPerSession: 1,
    })
    expect(welcome?.definition.schedule).toEqual({
      startAt: '2026-12-10T00:00:00.000Z',
      endAt: '2026-12-31T00:00:00.000Z',
    })
    expect(welcome?.definition.variants.map((variant) => [variant.name, variant.allocation])).toEqual([
      ['Bold', 4000],
      ['Calm', 4000],
    ])
    expect(welcome?.definition.variants[0]?.content.html).toContain('{{ profile.nickname }}')
    expect(welcome?.definition.variants[0]?.content.layout).toEqual({
      position: 'bottom-right',
      backdrop: false,
      dismissOnBackdrop: false,
      closeButton: true,
    })
    const scroll = bundle.campaigns.find((campaign) => campaign.name === 'Scroll offer')
    expect(scroll?.definition.trigger).toEqual({ type: 'scroll', percent: 60 })
    expect(scroll?.definition.targeting.pages.include).toEqual([
      { field: 'path', operator: 'contains', value: '/blog' },
      { field: 'url', operator: 'equals', value: 'https://www.example.com/news' },
    ])
    expect(report.unmapped).toEqual(
      expect.arrayContaining([
        { file: 'site-messages/delivery.json', path: '$.messages[0].owner' },
        { file: 'site-messages/delivery.json', path: '$.messages[0].variants[2].tone' },
      ]),
    )
    expect(report.unmapped.map((entry) => entry.path)).not.toContain('$.updatedBy')
  })

  it('sanitizes templates, pairs the stylesheet, converts text placeholders and reports the rest', async () => {
    const { code, report, io } = await runAll()
    expect(code).toBe(0)
    const html = outFile(io, 'content/site-messages-popups-spring-popup-html/variant-a.html')
    expect(html).toContain('{{ profile.firstName }}')
    expect(html).toContain('{{ profile.rank }}')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('onclick')
    expect(outFile(io, 'content/site-messages-popups-spring-popup-html/variant-a.css')).toContain('color')
    expect(report.contentProblems).toEqual(
      expect.arrayContaining([
        { file: 'site-messages/popups/spring-popup.html', path: '$', reason: 'unsupported_placeholder' },
      ]),
    )
    expect(report.externalImageOrigins).toEqual(['images.example.org'])
    expect(outFile(io, 'report.md')).toContain('upload the images in the admin console (Images)')
    expect(report.sanitizerRemovals.length).toBeGreaterThan(0)
    expect(report.campaigns.map((campaign) => campaign.name).sort()).toEqual([
      'Scroll offer',
      'Welcome back',
      'site-messages/popups/spring-popup.html',
    ])
  })

  it('treats every object under --definitions as a definition', async () => {
    const io = withFixtures({}, [])
    addFile(
      io,
      `${ROOT}/legacy/rules.json`,
      JSON.stringify([
        { name: 'Plain', html: '<p>Hi</p>' },
        { title: 'Second', html: '<p>Yo</p>', color: 'red' },
      ]),
    )
    expect(await migrate(io, ['--non-interactive', '--yes', '--definitions', 'legacy/rules.json'])).toBe(0)
    const bundle = importBundleSchema.parse(outJson(io, 'import.json'))
    expect(bundle.campaigns.map((campaign) => campaign.name)).toEqual(['Plain', 'Second'])
    expect((outJson(io, 'report.json').unmapped as { path: string }[]).map((entry) => entry.path)).toEqual([
      '$[1].color',
    ])
  })

  it('ignores JSON without content keys and refuses prototype keys', async () => {
    const io = withFixtures({}, [])
    addFile(
      io,
      `${ROOT}/legacy/banner.json`,
      '{"__proto__": {"html": "<p>x</p>", "url": "/"}, "constructor": 1}',
    )
    expect(await migrate(io, ['--non-interactive', '--yes', '--all', '--source', 'legacy'])).toBe(0)
    expect(importBundleSchema.parse(outJson(io, 'import.json')).campaigns).toEqual([])
  })
})
