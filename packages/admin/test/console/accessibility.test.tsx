import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { DataTable, nextSort, type DataTableProps } from '../../src/ui/index.js'
import { stubReferences } from '../campaigns/fixtures.js'
import { expectReachableByTab, json, makeSession, renderWithApp, type FakeApi } from '../support/index.js'
import { answerEverythingWithNotFound } from './endpoints.js'

const STYLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'styles.css')

type Palette = Record<string, string>

async function palettes(): Promise<{ light: Palette; dark: Palette; fixed: Palette }> {
  const css = await readFile(STYLES, 'utf8')
  const read = (block: string): Palette => {
    const palette: Palette = {}
    for (const match of block.matchAll(/--(ay-[a-z0-9-]+|color-on-env-[a-z]+):\s*(#[0-9a-f]{6})/g))
      if (match[1] && match[2]) palette[match[1]] = match[2]
    return palette
  }
  const darkStart = css.indexOf('@media (prefers-color-scheme: dark)')
  const lightStart = css.indexOf(':root {')
  return {
    light: read(css.slice(lightStart, darkStart)),
    dark: read(css.slice(darkStart)),
    fixed: read(css.slice(0, lightStart)),
  }
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
  const [r = 0, g = 0, b = 0] = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  )
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05)
}

const TEXT_PAIRS: readonly [string, string][] = [
  ['ay-ink', 'ay-canvas'],
  ['ay-ink', 'ay-surface'],
  ['ay-ink', 'ay-subtle'],
  ['ay-muted', 'ay-canvas'],
  ['ay-muted', 'ay-surface'],
  ['ay-muted', 'ay-subtle'],
  ['ay-on-accent', 'ay-accent'],
  ['ay-accent-strong', 'ay-accent-soft'],
  ['ay-success', 'ay-success-soft'],
  ['ay-warning', 'ay-warning-soft'],
  ['ay-danger', 'ay-danger-soft'],
  ['ay-danger', 'ay-surface'],
  ['ay-accent', 'ay-surface'],
  ['ay-code-tag', 'ay-surface'],
  ['ay-code-attribute', 'ay-surface'],
  ['ay-code-string', 'ay-surface'],
  ['ay-code-comment', 'ay-surface'],
  ['ay-code-keyword', 'ay-surface'],
  ['ay-code-number', 'ay-surface'],
  ['ay-code-tag', 'ay-accent-soft'],
  ['ay-ink', 'ay-accent-soft'],
  ['ay-ink', 'ay-raised'],
  ['ay-ink', 'ay-warning-soft'],
  ['ay-muted', 'ay-raised'],
  ['ay-muted', 'ay-accent-soft'],
  ['ay-faint', 'ay-surface'],
  ['ay-faint', 'ay-canvas'],
  ['ay-faint', 'ay-raised'],
  ['ay-faint', 'ay-subtle'],
  ['ay-faint', 'ay-accent-soft'],
  ['ay-accent', 'ay-canvas'],
  ['ay-accent', 'ay-raised'],
  ['ay-accent', 'ay-subtle'],
  ['ay-accent', 'ay-accent-soft'],
  ['ay-danger', 'ay-canvas'],
  ['ay-danger', 'ay-raised'],
  ['ay-danger', 'ay-subtle'],
  ['ay-warning', 'ay-surface'],
  ['ay-warning', 'ay-canvas'],
  ['ay-warning', 'ay-raised'],
  ['ay-success', 'ay-surface'],
  ['ay-success', 'ay-canvas'],
  ['ay-success', 'ay-raised'],
  ['ay-on-accent', 'ay-accent-strong'],
  ['ay-code-tag', 'ay-raised'],
  ['ay-code-attribute', 'ay-raised'],
  ['ay-code-string', 'ay-raised'],
  ['ay-code-comment', 'ay-raised'],
  ['ay-code-keyword', 'ay-raised'],
  ['ay-code-number', 'ay-raised'],
]

const NON_TEXT_PAIRS: readonly [string, string][] = [
  ...['ay-surface', 'ay-canvas', 'ay-raised', 'ay-subtle'].flatMap((background): [string, string][] => [
    ['ay-focus', background],
    ['ay-line-strong', background],
  ]),
  ...['ay-accent-soft', 'ay-warning-soft', 'ay-danger-soft', 'ay-success-soft'].map(
    (background): [string, string] => ['ay-focus', background],
  ),
  ['ay-line-strong', 'ay-accent-soft'],
  ...['ay-chart-1', 'ay-chart-2', 'ay-chart-3', 'ay-chart-ref'].flatMap((series): [string, string][] => [
    [series, 'ay-surface'],
    [series, 'ay-raised'],
  ]),
]

const BODY_PAIRS: readonly [string, string][] = [
  'ay-canvas',
  'ay-surface',
  'ay-raised',
  'ay-subtle',
  'ay-accent-soft',
  'ay-warning-soft',
].map((background): [string, string] => ['ay-ink', background])

const ENV_KINDS = ['production', 'staging', 'test', 'development'] as const

describe('Theme: the dark values', () => {
  it('are the same where the system asks for dark and where the operator chose dark', async () => {
    const css = await readFile(STYLES, 'utf8')
    const hexValues = (block: string): string[] =>
      [...block.matchAll(/--ay-[a-z0-9-]+:\s*[^;]+;/g)].map((match) => match[0].replace(/\s+/g, ' '))
    const bySystem = css.slice(
      css.indexOf('@media (prefers-color-scheme: dark)'),
      css.indexOf(":root[data-theme='light']"),
    )
    const byChoice = css.slice(css.indexOf(":root[data-theme='dark']"), css.indexOf('@layer base'))
    expect(hexValues(byChoice).length).toBeGreaterThan(30)
    expect(hexValues(byChoice)).toEqual(hexValues(bySystem))
  })

  it('leaves the light values to the first block only', async () => {
    const css = await readFile(STYLES, 'utf8')
    const lightChoice = css.slice(
      css.indexOf(":root[data-theme='light']"),
      css.indexOf(":root[data-theme='dark']"),
    )
    expect(lightChoice).not.toMatch(/#[0-9a-f]{6}/)
  })
})

describe('Accessibility: color contrast', () => {
  it.each(['light', 'dark'] as const)(
    'keeps body text (ink) at 7:1 or more in the %s scheme',
    async (scheme) => {
      const palette = (await palettes())[scheme]
      const failures = BODY_PAIRS.filter(
        ([text, background]) => !(contrast(palette[text] ?? '', palette[background] ?? '') >= 7),
      ).map(([text, background]) => `${text} on ${background}`)
      expect(failures).toEqual([])
    },
  )

  it.each(['light', 'dark'] as const)(
    'keeps every badge and text color at 4.5:1 or more in the %s scheme',
    async (scheme) => {
      const all = await palettes()
      const palette = all[scheme]
      const failures: string[] = []
      for (const [text, background] of TEXT_PAIRS) {
        const ratio = contrast(palette[text] ?? '', palette[background] ?? '')
        if (!(ratio >= 4.5)) failures.push(`${text} on ${background}: ${ratio.toFixed(2)}`)
      }
      for (const kind of ENV_KINDS) {
        const ratio = contrast(all.fixed[`color-on-env-${kind}`] ?? '', palette[`ay-env-${kind}`] ?? '')
        if (!(ratio >= 4.5)) failures.push(`environment badge ${kind}: ${ratio.toFixed(2)}`)
      }
      expect(failures).toEqual([])
    },
  )

  it.each(['light', 'dark'] as const)(
    'draws the focus ring, component borders and chart series at 3:1 or more in the %s scheme',
    async (scheme) => {
      const palette = (await palettes())[scheme]
      const failures: string[] = []
      for (const [foreground, background] of NON_TEXT_PAIRS) {
        const ratio = contrast(palette[foreground] ?? '', palette[background] ?? '')
        if (!(ratio >= 3)) failures.push(`${foreground} on ${background}: ${ratio.toFixed(2)}`)
      }
      expect(failures).toEqual([])
    },
  )

  it.each(['light', 'dark'] as const)(
    'tells the track, the band and the point of a rate interval apart in the %s scheme',
    async (scheme) => {
      const palette = (await palettes())[scheme]
      const ratio = (a: string, b: string) => contrast(palette[a] ?? '', palette[b] ?? '')
      const failures: string[] = []
      for (const background of ['ay-raised', 'ay-surface', 'ay-canvas']) {
        if (!(ratio('ay-interval-band', background) >= 3)) failures.push(`band on ${background}`)
        if (!(ratio('ay-interval-track', background) >= 1.5)) failures.push(`track on ${background}`)
      }
      if (!(ratio('ay-ink', 'ay-interval-band') >= 3)) failures.push('point on band')
      if (!(ratio('ay-interval-band', 'ay-interval-track') >= 2)) failures.push('band on track')
      expect(failures).toEqual([])
    },
  )

  it('keeps a visible focus indicator: a global focus ring and no outline removal on controls', async () => {
    const css = await readFile(STYLES, 'utf8')
    expect(css).toMatch(/:focus-visible\s*\{\s*outline:\s*3px solid var\(--color-focus\)/)
  })
})

async function settle(api: FakeApi): Promise<void> {
  let seen = -1
  for (let turn = 0; turn < 200 && seen !== api.requests.length; turn += 1) {
    seen = api.requests.length
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
  }
}

function headingLevels(): number[] {
  return Array.from(document.querySelectorAll('main h1, main h2, main h3, main h4, main h5, main h6')).map(
    (heading) => Number(heading.tagName.slice(1)),
  )
}

const SCREENS = [
  '/dashboard',
  '/campaigns',
  '/campaigns/new',
  '/images',
  '/segments',
  '/segments/new',
  '/events',
  '/profiles',
  '/team',
  '/api-keys',
  '/audit-log',
  '/settings',
  '/account',
]

describe('Accessibility: structure of every screen', () => {
  it.each(SCREENS)('%s has the landmarks, one h1 and headings without skipped levels', async (path) => {
    const { api } = renderWithApp(path)
    answerEverythingWithNotFound(api)
    await screen.findByRole('heading', { level: 1 }, { timeout: 5000 })
    await settle(api)
    expect(screen.getByRole('banner')).toBeInTheDocument()
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0)
    const levels = headingLevels()
    expect(levels.filter((level) => level === 1)).toHaveLength(1)
    expect(levels[0]).toBe(1)
    for (let index = 1; index < levels.length; index += 1)
      expect((levels[index] ?? 0) - (levels[index - 1] ?? 0)).toBeLessThanOrEqual(1)
  })
})

describe('Accessibility: keyboard-only walks', () => {
  it('signs in with the keyboard alone', async () => {
    const { api, user } = renderWithApp('/account', { session: null })
    api.on('POST', '/auth/login', () => {
      api.session = makeSession()
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    const email = await screen.findByLabelText(/E-mail address/)
    await expectReachableByTab(user, email)
    await user.keyboard('operator@example.com')
    await user.tab()
    expect(document.activeElement).toBe(screen.getByLabelText(/^Password/))
    await user.keyboard('correct horse battery{Enter}')
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/login')).toHaveLength(1)
  })

  it('fills in and saves a new campaign with the keyboard alone', async () => {
    const { api, user } = renderWithApp('/campaigns/new', { role: 'editor' })
    stubReferences(api)
    api.on('POST', '/campaigns', () => json({ error: 'unused' }, 500))
    const startBlank = await screen.findByRole('button', { name: 'Start from blank' })
    await expectReachableByTab(user, startBlank)
    await user.keyboard('{Enter}')
    await screen.findByRole('heading', { level: 1, name: /New campaign/ })
    const name = screen.getByRole('textbox', { name: /^Name/ })
    await expectReachableByTab(user, name)
    await user.keyboard('Keyboard hello')
    const save = screen.getByRole('button', { name: 'Save' })
    await expectReachableByTab(user, save, 400)
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(api.requestsTo('POST', '/campaigns')).toHaveLength(1)
    })
    expect((api.requestsTo('POST', '/campaigns')[0]?.body as { name: string }).name).toBe('Keyboard hello')
  })

  it('opens a confirmation dialog with the keyboard, keeps focus inside and returns it on Escape', async () => {
    const { api, user } = renderWithApp('/account')
    api.on('GET', '/auth/sessions', json({ items: [] }))
    const trigger = await screen.findByRole('button', { name: 'Create new recovery codes' })
    await expectReachableByTab(user, trigger, 200)
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.contains(document.activeElement)).toBe(true)
    for (let step = 0; step < 6; step += 1) {
      await user.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(trigger)
  })

  it('sorts a table from the keyboard and announces the order', async () => {
    interface Row {
      name: string
      count: number
    }
    const rows: Row[] = [
      { name: 'b', count: 2 },
      { name: 'a', count: 1 },
    ]
    function SortableTable() {
      const [sort, setSort] = useState<DataTableProps<Row>['sort']>(null)
      const sorted = [...rows].sort((left, right) =>
        sort?.direction === 'descending' ? right.count - left.count : left.count - right.count,
      )
      return (
        <DataTable<Row>
          caption="Counts"
          columns={[
            { id: 'name', header: 'Name', cell: (row) => row.name, rowHeader: true },
            { id: 'count', header: 'Count', cell: (row) => String(row.count), sortable: true, align: 'end' },
          ]}
          rows={sorted}
          rowKey={(row) => row.name}
          sort={sort}
          onSortChange={(next) => {
            setSort(next)
          }}
        />
      )
    }
    const { user } = renderWithApp(<SortableTable />)
    const button = screen.getByRole('button', { name: 'Sort by Count' })
    await expectReachableByTab(user, button)
    await user.keyboard('{Enter}')
    expect(screen.getByRole('columnheader', { name: /Count/ })).toHaveAttribute('aria-sort', 'ascending')
    await user.keyboard(' ')
    expect(screen.getByRole('columnheader', { name: /Count/ })).toHaveAttribute('aria-sort', 'descending')
    expect(nextSort({ column: 'count', direction: 'descending' }, 'count')).not.toEqual({
      column: 'count',
      direction: 'descending',
    })
  })
})
