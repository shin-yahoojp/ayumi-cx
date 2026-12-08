import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  PERMISSIONS,
  ROLES,
  campaignSummaryPageSchema,
  loginResponseSchema,
  permissionsOf,
} from '@ayumi-cx/core'
import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useQuery } from '@tanstack/react-query'
import { login, useApiClient } from '../../src/api/index.js'
import { useSession } from '../../src/app/session-provider.js'
import { useFormatters } from '../../src/i18n/index.js'
import type { FeatureModule } from '../../src/app/types.js'
import { LANGUAGE_STORAGE_KEY } from '../../src/i18n/index.js'
import {
  apiError,
  createFakeApi,
  expectAllControlsLabelled,
  json,
  makeMeta,
  makeSession,
  renderWithApp,
  TEST_CSRF_TOKEN,
} from '../support/index.js'

const emptyPage = { items: [], nextCursor: null }

function stubViewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const minimum = Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0)
    return {
      media: query,
      matches: width >= minimum,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }
  })
}

beforeEach(() => {
  stubViewport(1440)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function ProbeList() {
  const client = useApiClient()
  const format = useFormatters()
  const query = useQuery({
    queryKey: ['probe', 'campaigns'],
    queryFn: ({ signal }) => client.get('/campaigns', campaignSummaryPageSchema, { signal }),
  })
  if (query.isPending) return <p>Probe loading</p>
  if (query.isError) return <p>Probe failed</p>
  if (query.data.items.length === 0) return <p>No campaigns yet</p>
  return (
    <ul>
      {query.data.items.map((item) => (
        <li key={item.id}>{format.date(item.updatedAt)}</li>
      ))}
    </ul>
  )
}

function ProbeSignIn() {
  const client = useApiClient()
  const { status, refresh } = useSession()
  return (
    <section>
      <h1>Probe sign-in</h1>
      <p>{`state ${status}`}</p>
      <button
        type="button"
        onClick={() => {
          void login(client, { email: 'operator@example.com', password: 'correct horse battery' }).then(
            refresh,
            () => undefined,
          )
        }}
      >
        Probe login
      </button>
    </section>
  )
}

const shellFeatures: FeatureModule[] = [
  {
    id: 'probe-campaigns',
    routes: [{ path: 'campaigns', permission: 'campaign:read', element: <ProbeList /> }],
    navigation: [
      {
        id: 'campaigns',
        to: '/campaigns',
        label: { en: 'Campaigns', ja: 'お知らせ' },
        permission: 'campaign:read',
        order: 1,
      },
    ],
  },
]

function renderShell(target: string, options: Parameters<typeof renderWithApp>[1] = {}) {
  return renderWithApp(target, { features: shellFeatures, signIn: () => <ProbeSignIn />, ...options })
}

function permissionFeatures(): FeatureModule[] {
  return [
    {
      id: 'probe',
      routes: PERMISSIONS.map((permission) => ({
        path: `probe/${permission.replace(':', '-')}`,
        permission,
        element: <p>{`area ${permission}`}</p>,
      })),
      navigation: PERMISSIONS.map((permission, index) => ({
        id: permission,
        to: `/probe/${permission.replace(':', '-')}`,
        label: { en: `Nav ${permission}`, ja: `ナビ ${permission}` },
        permission,
        order: index,
      })),
    },
  ]
}

describe('Shell: session states', () => {
  it('loads meta and the session and shows the sign-in form when signed out', async () => {
    renderShell('/', { session: null, prefill: false })
    expect(screen.getByText('Loading the console…')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Probe sign-in' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument()
  })

  it('shows the second-factor step for pending_mfa and pending_enrollment', async () => {
    renderShell('/', { session: 'pending_mfa' })
    expect(await screen.findByText('state pending_mfa')).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument()
  })

  it('shows forced enrollment for pending_enrollment', async () => {
    renderShell('/campaigns', { session: 'pending_enrollment' })
    expect(await screen.findByText('state pending_enrollment')).toBeInTheDocument()
  })

  it('renders the requested area for a full session', async () => {
    const { api } = renderShell('/campaigns', { role: 'viewer' })
    api.on('GET', '/campaigns', json(emptyPage))
    expect(await screen.findByText('No campaigns yet')).toBeInTheDocument()
  })

  it('shows an error with a retry when meta cannot be loaded', async () => {
    const api = createFakeApi()
    api.once('GET', '/meta', apiError(503, 'unavailable'))
    api.on('GET', '/campaigns', json(emptyPage))
    const { user } = renderShell('/', { api, prefill: false })
    expect(await screen.findByText('The console could not be loaded')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeInTheDocument()
  })

  it('says that the console cannot be used from this network when the address is not allowed', async () => {
    const api = createFakeApi()
    api.on('GET', '/meta', apiError(403, 'address_not_allowed'))
    api.on('GET', '/auth/session', apiError(403, 'address_not_allowed'))
    renderShell('/', { api, prefill: false })
    expect(await screen.findByText('The console could not be loaded')).toBeInTheDocument()
    expect(
      await screen.findByText(/The admin console cannot be used from this network\./),
    ).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Probe sign-in' })).not.toBeInTheDocument()
  })

  it('says the same in Japanese', async () => {
    const api = createFakeApi()
    api.on('GET', '/meta', apiError(403, 'address_not_allowed'))
    api.on('GET', '/auth/session', apiError(403, 'address_not_allowed'))
    renderShell('/', { api, prefill: false, language: 'ja' })
    expect(await screen.findByText(/このネットワークからは管理コンソールを使えません。/)).toBeInTheDocument()
  })

  it('shows the console after the sign-in flow refreshes the session', async () => {
    const { api, user } = renderShell('/campaigns', { session: null })
    api.on('POST', '/auth/login', () => {
      api.session = makeSession()
      return json(loginResponseSchema.parse({ state: 'full' }))
    })
    api.on('GET', '/campaigns', json(emptyPage))
    await user.click(await screen.findByRole('button', { name: 'Probe login' }))
    expect(await screen.findByText('No campaigns yet')).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument()
  })

  it('ends the session with a notice when a request answers 401', async () => {
    const { api } = renderShell('/campaigns')
    api.on('GET', '/campaigns', apiError(401, 'unauthenticated'))
    expect(await screen.findByText(/Your session has ended/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Probe sign-in' })).toBeInTheDocument()
  })

  it('refreshes the session when the server asks for the second factor', async () => {
    const { api } = renderShell('/campaigns')
    api.on('GET', '/campaigns', () => {
      api.session = makeSession({ state: 'pending_mfa' })
      return apiError(403, 'mfa_required')
    })
    expect(await screen.findByText('state pending_mfa')).toBeInTheDocument()
  })

  it('signs out from the account menu and says so', async () => {
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    await user.click(screen.getByRole('button', { name: 'Account menu for Mika Operator' }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('You have signed out.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/logout')).toHaveLength(1)
  })

  it('opens and closes the account menu from the keyboard', async () => {
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    const toggle = screen.getByRole('button', { name: 'Account menu for Mika Operator' })
    toggle.focus()
    await user.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const order: string[] = []
    for (let step = 0; step < 5; step += 1) {
      await user.tab()
      const active = document.activeElement
      order.push(
        active instanceof HTMLSelectElement
          ? (active.labels[0]?.textContent ?? '').toLowerCase()
          : (active?.textContent ?? ''),
      )
    }
    expect(order).toEqual(['language', 'theme', 'Collapse the navigation', 'Account', 'Sign out'])
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveFocus()
  })

  it('signs out an idle session with a notice, using a background request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const now = Date.now()
      const session = makeSession({ expiresAt: new Date(now + 2_000).toISOString(), now })
      const { api } = renderShell('/campaigns', { session })
      api.on('GET', '/campaigns', json(emptyPage))
      api.session = null
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000)
      })
      vi.useRealTimers()
      expect(await screen.findByText(/period of inactivity/)).toBeInTheDocument()
      const check = api.requestsTo('GET', '/auth/session').at(-1)
      expect(check?.headers.get('X-Ayumi-Background')).toBe('1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the session when the idle check finds it still active', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const now = Date.now()
      const { api } = renderShell('/campaigns', {
        session: makeSession({ expiresAt: new Date(now + 2_000).toISOString(), now }),
      })
      api.on('GET', '/campaigns', json(emptyPage))
      api.session = makeSession({ expiresAt: new Date(now + 60 * 60_000).toISOString(), now })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000)
      })
      vi.useRealTimers()
      expect(screen.queryByText(/period of inactivity/)).not.toBeInTheDocument()
      expect(api.requestsTo('GET', '/auth/session')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Shell: environment badge', () => {
  const cases = [
    ['production', 'production', 'bg-env-production'],
    ['staging', 'staging', 'bg-env-staging'],
    ['test', 'test', 'bg-env-test'],
    ['development', 'development', 'bg-env-development'],
  ] as const

  for (const [kind, label, colorClass] of cases) {
    it(`writes the name and the kind ${kind} as text and colors it by kind, also on sign-in`, async () => {
      renderShell('/', { session: null, meta: { environment: 'stg-east', kind } })
      await screen.findByRole('heading', { name: 'Probe sign-in' })
      const badge = document.querySelector(`[data-kind="${kind}"]`)
      expect(badge).not.toBeNull()
      expect(badge?.textContent).toContain('stg-east')
      expect(badge?.textContent).toContain(label)
      expect(badge?.className).toContain(colorClass)
    })
  }

  it('keeps the kind and the start of a long name visible and shows the whole badge on a press when the name is cut', async () => {
    const longName = 'prod-tokyo-east1'
    const sizes = (element: HTMLElement, cut: number, whole: number) =>
      element.textContent === longName ? cut : whole
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function scrollWidth(
      this: HTMLElement,
    ) {
      return sizes(this, 180, 0)
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function clientWidth(
      this: HTMLElement,
    ) {
      return sizes(this, 40, 0)
    })
    const { user } = renderShell('/', { session: null, meta: { environment: longName, kind: 'production' } })
    await screen.findByRole('heading', { name: 'Probe sign-in' })
    const header = screen.getByRole('banner')
    const badge = header.querySelector('[data-kind="production"]')
    if (!(badge instanceof HTMLElement)) throw new Error('no badge')
    expect(badge).toHaveAttribute('tabindex', '0')
    expect(within(badge).getByText('production')).toBeVisible()
    await user.click(badge)
    expect(badge).toHaveFocus()
    expect(within(header).getByRole('tooltip')).toHaveTextContent(`${longName} ・ production`)
    expect(within(header).getByRole('tooltip')).toBeVisible()
  })

  it('stays out of the tab order while the whole name fits', async () => {
    renderShell('/', { session: null, meta: { environment: 'stg-east', kind: 'staging' } })
    await screen.findByRole('heading', { name: 'Probe sign-in' })
    const badge = screen.getByRole('banner').querySelector('[data-kind="staging"]')
    expect(badge).not.toHaveAttribute('tabindex')
    expect(within(screen.getByRole('banner')).queryByRole('tooltip')).toBeNull()
  })

  it('is shown for a full session too', async () => {
    const { api } = renderShell('/campaigns', { meta: { environment: 'dev', kind: 'development' } })
    api.on('GET', '/campaigns', json(emptyPage))
    const header = await screen.findByRole('banner')
    expect(within(header).getByText('dev')).toBeInTheDocument()
    expect(within(header).getByText('development')).toBeInTheDocument()
  })

  it('is translated', async () => {
    renderShell('/', { session: null, language: 'ja', meta: { kind: 'production' } })
    expect(await screen.findByText('本番')).toBeInTheDocument()
  })
})

describe('Shell: navigation per role', () => {
  for (const role of ROLES) {
    it(`shows exactly the areas the ${role} may open`, async () => {
      renderShell('/probe/campaign-read', { role, features: permissionFeatures() })
      const nav = await screen.findByRole('navigation', { name: 'Main' })
      const labels = within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent)
      expect(labels).toEqual(permissionsOf(role).map((permission) => `Nav ${permission}`))
    })
  }

  it('guards routes the operator may not open', async () => {
    renderShell('/probe/operator-manage', { role: 'editor', features: permissionFeatures() })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
    expect(screen.queryByText('area operator:manage')).not.toBeInTheDocument()
  })

  it('redirects the start page to the first permitted area', async () => {
    renderShell('/', { role: 'admin', features: permissionFeatures() })
    expect(await screen.findByText('area campaign:read')).toBeInTheDocument()
  })

  it('explains when a role opens no area', async () => {
    renderShell('/', { permissions: [], features: permissionFeatures() })
    expect(await screen.findByText(/does not give access to any area/)).toBeInTheDocument()
  })

  it('shows a not-found screen for unknown addresses', async () => {
    renderShell('/no/such/page')
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
  })

  it('marks the current area for assistive technology', async () => {
    renderShell('/probe/segment-read', { role: 'viewer', features: permissionFeatures() })
    const link = await screen.findByRole('link', { name: 'Nav segment:read' })
    expect(link).toHaveAttribute('aria-current', 'page')
  })
})

describe('Shell: standing notices', () => {
  it('shows nothing extra for the secure defaults', async () => {
    renderShell('/', { session: null })
    await screen.findByRole('heading', { name: 'Probe sign-in' })
    expect(document.querySelectorAll('[data-notice]')).toHaveLength(0)
    expect(document.querySelector('[data-placement]')).toBeNull()
  })

  it('warns while two-person approval is solo', async () => {
    const { api } = renderShell('/campaigns', { sessionOptions: { approvalMode: 'solo' } })
    api.on('GET', '/campaigns', json(emptyPage))
    const row = await screen.findByTitle(/single-approver mode/)
    expect(row).toHaveAttribute('data-notice', 'approval_solo')
    expect(row).toHaveTextContent('Single-approver mode')
  })

  it('warns while two-person approval is off', async () => {
    const { api } = renderShell('/campaigns', { sessionOptions: { approvalMode: 'off' } })
    api.on('GET', '/campaigns', json(emptyPage))
    const row = await screen.findByTitle(/Two-person approval is switched off/)
    expect(row).toHaveAttribute('data-notice', 'approval_off')
    expect(row).toHaveTextContent('Two-person approval is off')
  })

  it('warns while identity verification is unverified', async () => {
    const { api } = renderShell('/campaigns', { sessionOptions: { identityVerification: 'unverified' } })
    api.on('GET', '/campaigns', json(emptyPage))
    const row = await screen.findByTitle(/Identity verification is switched off/)
    expect(row).toHaveAttribute('data-notice', 'identity_unverified')
    expect(row).toHaveTextContent('Identity verification is off')
    expect(row).toHaveTextContent('Identity verification is switched off')
  })

  it('warns while the second factor is optional, even on sign-in', async () => {
    renderWithApp('/', { features: shellFeatures, session: null, meta: { mfa: 'optional' } })
    const note = await screen.findByText(/second factor is optional/)
    expect(note.closest('[data-placement="strip"]')).not.toBeNull()
  })

  it('links each row to the settings when the role can open them', async () => {
    const { api } = renderShell('/campaigns', { sessionOptions: { approvalMode: 'off' } })
    api.on('GET', '/campaigns', json(emptyPage))
    const row = await screen.findByTitle(/Two-person approval is switched off/)
    expect(within(row).getByRole('link')).toHaveAttribute('href', expect.stringMatching(/\/settings$/))
  })

  it('does not link a row when the role has no access to the settings', async () => {
    const { api } = renderShell('/campaigns', {
      role: 'viewer',
      sessionOptions: { approvalMode: 'off' },
    })
    api.on('GET', '/campaigns', json(emptyPage))
    const row = await screen.findByTitle(/Two-person approval is switched off/)
    expect(within(row).queryByRole('link')).toBeNull()
    expect(row).toHaveTextContent('Two-person approval is off')
  })

  const everything = {
    sessionOptions: { approvalMode: 'off', identityVerification: 'unverified' },
    meta: { mfa: 'optional' },
  } as const

  it('shows a card under the navigation on a wide screen, and nothing in the bar', async () => {
    const { api } = renderShell('/campaigns', everything)
    api.on('GET', '/campaigns', json(emptyPage))
    const card = await screen.findByRole('region', { name: 'Safety notices' })
    expect(card).toHaveTextContent('Safety notices: 3')
    expect(within(card).getAllByRole('listitem')).toHaveLength(3)
    expect(document.querySelector('[data-placement="bar"]')).toBeNull()
    expect(document.querySelector('[data-placement="strip"]')).toBeNull()
  })

  it('shows a chip in the bar when the navigation is folded, with the first two and the rest on demand', async () => {
    stubViewport(1000)
    const { api } = renderShell('/campaigns', everything)
    api.on('GET', '/campaigns', json(emptyPage))
    const header = await screen.findByRole('banner')
    const chip = header.querySelector('[data-placement="bar"]')
    expect(chip).not.toBeNull()
    expect(chip).toHaveTextContent('Two-person approval is off')
    expect(chip).toHaveTextContent('Identity verification is off')
    expect(chip).not.toHaveTextContent('Second factor is optional')
    expect(within(chip as HTMLElement).getByRole('button', { name: '1 more' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Safety notices' })).toBeNull()
  })

  it.each([1000, 390])(
    'reveals the notices that do not fit in full by a press, at %i wide',
    async (width) => {
      stubViewport(width)
      const { api, user } = renderShell('/campaigns', everything)
      api.on('GET', '/campaigns', json(emptyPage))
      const more = await screen.findByRole('button', { name: '1 more' })
      expect(more).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText(/second factor is optional/i)).toBeNull()
      await user.click(more)
      expect(more).toHaveAttribute('aria-expanded', 'true')
      expect(document.getElementById(more.getAttribute('aria-controls') ?? '')).toHaveTextContent(
        /second factor is optional/i,
      )
      await user.keyboard('{Escape}')
      expect(more).toHaveAttribute('aria-expanded', 'false')
      expect(more).toHaveFocus()
      await user.click(more)
      expect(more).toHaveAttribute('aria-expanded', 'true')
      await user.click(screen.getByRole('main'))
      expect(more).toHaveAttribute('aria-expanded', 'false')
    },
  )

  it('shows a one-line strip under the bar on a narrow screen', async () => {
    stubViewport(390)
    const { api } = renderShell('/campaigns', everything)
    api.on('GET', '/campaigns', json(emptyPage))
    const strip = await waitFor(() => {
      const found = document.querySelector('[data-placement="strip"]')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(strip).toHaveTextContent('Approval is off')
    expect(within(strip).getByRole('link', { name: 'Review' })).toBeInTheDocument()
    expect(document.querySelector('[data-placement="bar"]')).toBeNull()
  })
})

describe('Shell: layout', () => {
  it('groups the navigation in three groups and leaves out empty ones', async () => {
    const features: FeatureModule[] = [
      {
        id: 'grouped',
        routes: [],
        navigation: [
          {
            id: 'dashboard',
            to: '/dashboard',
            label: { en: 'Dashboard', ja: 'ダッシュボード' },
            permission: null,
            order: 1,
          },
          {
            id: 'events',
            to: '/events',
            label: { en: 'Events', ja: 'イベント' },
            permission: null,
            order: 2,
            group: 'visitors',
          },
          {
            id: 'settings',
            to: '/settings',
            label: { en: 'Settings', ja: '設定' },
            permission: 'settings:read',
            order: 3,
            group: 'manage',
          },
        ],
      },
    ]
    renderShell('/', { features, role: 'viewer' })
    const nav = await screen.findByRole('navigation', { name: 'Main' })
    expect(within(nav).getByText('Visitors')).toBeInTheDocument()
    expect(within(nav).queryByText('Manage')).toBeNull()
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Dashboard', 'Events'])
  })

  it('shows names with the icons on a wide screen and icons with names for assistive technology when folded', async () => {
    stubViewport(1000)
    renderShell('/probe/campaign-read', { features: permissionFeatures() })
    const link = await screen.findByRole('link', { name: 'Nav campaign:read' })
    expect(link).toHaveAttribute('aria-label', 'Nav campaign:read')
    expect(screen.queryByText('Visitors')).toBeNull()
  })

  it('folds the navigation by itself on the editing screens', async () => {
    const features: FeatureModule[] = [
      {
        id: 'editing',
        routes: [{ path: 'campaigns/:id', permission: null, element: <p>editor</p> }],
        navigation: shellFeatures[0]?.navigation ?? [],
      },
    ]
    const { user } = renderShell('/campaigns/cmp_1', { features })
    await screen.findByText('editor')
    expect(document.querySelector('aside')).toHaveAttribute('data-navigation', 'rail')
    await user.click(screen.getByRole('button', { name: 'Account menu for Mika Operator' }))
    expect(screen.queryByRole('button', { name: 'Collapse the navigation' })).toBeNull()
  })

  it('folds and unfolds by hand, and remembers it on the device', async () => {
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    await user.click(await screen.findByRole('button', { name: 'Account menu for Mika Operator' }))
    await user.click(screen.getByRole('button', { name: 'Collapse the navigation' }))
    expect(window.localStorage.getItem('ayumi.admin.nav')).toBe('collapsed')
    expect(document.querySelector('aside')).toHaveAttribute('data-navigation', 'rail')
  })

  it('has the language in the account menu', async () => {
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    expect(screen.queryByLabelText('Language')).toBeNull()
    await user.click(await screen.findByRole('button', { name: 'Account menu for Mika Operator' }))
    await user.selectOptions(screen.getByLabelText('Language'), 'ja')
    expect(document.documentElement.lang).toBe('ja')
  })

  it('chooses the theme in the account menu and remembers only a chosen value', async () => {
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    await user.click(await screen.findByRole('button', { name: 'Account menu for Mika Operator' }))
    const choice = screen.getByLabelText('Theme')
    expect(choice).toHaveValue('system')
    await user.selectOptions(choice, 'dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem('ayumi.admin.theme')).toBe('dark')
    await user.selectOptions(choice, 'light')
    expect(document.documentElement.dataset.theme).toBe('light')
    await user.selectOptions(choice, 'system')
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
    expect(window.localStorage.getItem('ayumi.admin.theme')).toBeNull()
  })

  it('names the theme choices with the words of the specification', async () => {
    for (const [language, expected] of [
      ['en', ['Follow the system', 'Light', 'Dark']],
      ['ja', ['システムに合わせる', '明るい', '暗い']],
    ] as const) {
      const { api, user, unmount } = renderShell('/campaigns', { language })
      api.on('GET', '/campaigns', json(emptyPage))
      const account = language === 'en' ? 'Account menu for Mika Operator' : /Mika Operator/
      await user.click(await screen.findByRole('button', { name: account }))
      const options = within(screen.getByLabelText(language === 'en' ? 'Theme' : 'テーマ')).getAllByRole(
        'option',
      )
      expect(options.map((option) => option.textContent)).toEqual(expected)
      unmount()
    }
  })

  it('applies the remembered theme with a script of its own, under the same key', async () => {
    const { THEME_STORAGE_KEY } = await import('../../src/app/theme.js')
    const early = readFileSync(resolve(process.cwd(), 'src/app/theme-early.js'), 'utf8')
    expect(early).toContain(`'${THEME_STORAGE_KEY}'`)
    expect(early).toContain("stored === 'light' || stored === 'dark'")
  })

  it('treats a stored theme it cannot read as following the system', async () => {
    const { applyTheme, readStoredTheme } = await import('../../src/app/theme.js')
    window.localStorage.setItem('ayumi.admin.theme', 'sepia')
    expect(readStoredTheme()).toBe('system')
    window.localStorage.setItem('ayumi.admin.theme', 'dark')
    expect(readStoredTheme()).toBe('dark')
    applyTheme('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    applyTheme('system')
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('moves focus to the main area with the skip link', async () => {
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    await screen.findByRole('banner')
    await user.click(screen.getByRole('button', { name: 'Skip to main content' }))
    expect(screen.getByRole('main')).toHaveFocus()
  })

  it('opens the navigation as a drawer on a narrow screen, traps the focus and closes with Escape', async () => {
    stubViewport(390)
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull()
    const opener = await screen.findByRole('button', { name: 'Open menu' })
    await user.click(opener)
    const drawer = screen.getByRole('dialog', { name: 'Main' })
    expect(drawer).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByRole('button', { name: 'Close menu' })).toHaveFocus()
    for (let step = 0; step < 12; step += 1) {
      await user.tab()
      expect(drawer.contains(document.activeElement)).toBe(true)
    }
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Main' })).toBeNull()
    expect(opener).toHaveFocus()
  })

  it('closes only the account menu with Escape inside the drawer and keeps the focus on its button', async () => {
    stubViewport(390)
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    await user.click(await screen.findByRole('button', { name: 'Open menu' }))
    const toggle = screen.getByRole('button', { name: 'Account menu for Mika Operator' })
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{Escape}')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveFocus()
    expect(screen.getByRole('dialog', { name: 'Main' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Main' })).toBeNull()
  })

  it('closes the drawer after choosing a destination', async () => {
    stubViewport(390)
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    await user.click(await screen.findByRole('button', { name: 'Open menu' }))
    await user.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Campaigns' }),
    )
    expect(screen.queryByRole('dialog', { name: 'Main' })).toBeNull()
  })
})

describe('Shell: language', () => {
  it('follows the browser language when nothing is stored', async () => {
    const languages = vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['ja-JP', 'en'])
    const { initialLanguage } = await import('../../src/i18n/index.js')
    expect(initialLanguage()).toBe('ja')
    languages.mockReturnValue(['de-DE'])
    expect(initialLanguage()).toBe('en')
  })

  it('switches the language, remembers it on the device and updates the document language', async () => {
    const { user } = renderShell('/', { session: null })
    await screen.findByRole('heading', { name: 'Probe sign-in' })
    await user.selectOptions(screen.getByLabelText('Language'), 'ja')
    expect(await screen.findByLabelText('表示言語')).toBeInTheDocument()
    expect(screen.getByText('管理コンソール')).toBeInTheDocument()
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ja')
    expect(document.documentElement.lang).toBe('ja')
  })

  it('prefers the remembered language over the browser language', async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'ja')
    const { initialLanguage } = await import('../../src/i18n/index.js')
    expect(initialLanguage()).toBe('ja')
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'xx')
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-GB'])
    expect(initialLanguage()).toBe('en')
  })
})

describe('Shell: re-authentication', () => {
  function Action() {
    const client = useApiClient()
    return (
      <button
        type="button"
        onClick={() => {
          void client
            .post(
              '/api-keys',
              { name: 'k', scopes: ['events:write'], expiresInDays: 30 },
              campaignSummaryPageSchema,
            )
            .then(() => {
              document.body.dataset['outcome'] = 'done'
            })
            .catch(() => {
              document.body.dataset['outcome'] = 'failed'
            })
        }}
      >
        Create key
      </button>
    )
  }

  it('prompts for the password, then retries the request once', async () => {
    const { api, user } = renderWithApp(<Action />, { sessionOptions: { operator: { mfaEnrolled: false } } })
    api.once('POST', '/api-keys', apiError(403, 'reauth_required'))
    api.once('POST', '/api-keys', json(emptyPage))
    api.on('POST', '/auth/reauth', json({ reauthUntil: new Date(Date.now() + 600_000).toISOString() }))
    await user.click(screen.getByRole('button', { name: 'Create key' }))
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' })
    expectAllControlsLabelled(dialog)
    expect(within(dialog).queryByLabelText(/authenticator/)).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText(/Password/), 'my password')
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => {
      expect(document.body.dataset['outcome']).toBe('done')
    })
    expect(api.requestsTo('POST', '/api-keys')).toHaveLength(2)
    expect(api.requestsTo('POST', '/auth/reauth')[0]?.body).toEqual({ password: 'my password' })
    delete document.body.dataset['outcome']
  })

  it('asks for the second-factor code when one is enrolled', async () => {
    const { api, user } = renderWithApp(<Action />)
    api.once('POST', '/api-keys', apiError(403, 'reauth_required'))
    api.once('POST', '/api-keys', json(emptyPage))
    api.on('POST', '/auth/reauth', json({ reauthUntil: new Date(Date.now() + 600_000).toISOString() }))
    await user.click(screen.getByRole('button', { name: 'Create key' }))
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' })
    await user.type(within(dialog).getByLabelText(/Password/), 'my password')
    await user.type(within(dialog).getByLabelText(/authenticator/), '123456')
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => {
      expect(document.body.dataset['outcome']).toBe('done')
    })
    expect(api.requestsTo('POST', '/auth/reauth')[0]?.body).toEqual({
      password: 'my password',
      code: '123456',
    })
    delete document.body.dataset['outcome']
  })

  it('keeps the dialog open after a wrong password and fails the request when cancelled', async () => {
    const { api, user } = renderWithApp(<Action />, { sessionOptions: { operator: { mfaEnrolled: false } } })
    api.once('POST', '/api-keys', apiError(403, 'reauth_required'))
    api.on('POST', '/auth/reauth', apiError(401, 'unauthenticated'))
    await user.click(screen.getByRole('button', { name: 'Create key' }))
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' })
    await user.type(within(dialog).getByLabelText(/Password/), 'wrong')
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }))
    expect(await within(dialog).findByText('The password or code is not correct.')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(document.body.dataset['outcome']).toBe('failed')
    })
    expect(api.requestsTo('POST', '/api-keys')).toHaveLength(1)
    delete document.body.dataset['outcome']
  })

  it('ends the session when the server revoked it after failed attempts', async () => {
    const { api, user } = renderWithApp(<Action />, { sessionOptions: { operator: { mfaEnrolled: false } } })
    api.once('POST', '/api-keys', apiError(403, 'reauth_required'))
    api.on('POST', '/auth/reauth', () => {
      api.session = null
      return apiError(401, 'unauthenticated')
    })
    await user.click(screen.getByRole('button', { name: 'Create key' }))
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' })
    await user.type(within(dialog).getByLabelText(/Password/), 'wrong')
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => {
      expect(document.body.dataset['outcome']).toBe('failed')
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    delete document.body.dataset['outcome']
  })
})

describe('Shell: requests', () => {
  it('sends the CSRF token from the session on writes', async () => {
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    await screen.findByText('No campaigns yet')
    await user.click(screen.getByRole('button', { name: 'Account menu for Mika Operator' }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByText('You have signed out.')
    expect(api.requestsTo('POST', '/auth/logout')[0]?.headers.get('X-Ayumi-Csrf')).toBe(TEST_CSRF_TOKEN)
  })

  it.each([
    ['the server is unavailable', apiError(503, 'unavailable')],
    ['the CSRF check fails', apiError(403, 'csrf_failed')],
  ])('keeps the session and says so when sign-out fails because %s (SEC-04)', async (_case, failure) => {
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    api.once('POST', '/auth/logout', failure)
    await screen.findByText('No campaigns yet')
    await user.click(screen.getByRole('button', { name: 'Account menu for Mika Operator' }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(
      await screen.findByText(
        'Signing out failed, so you are still signed in on this device. Check the connection and sign out again.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText('You have signed out.')).not.toBeInTheDocument()
    expect(screen.getByText('No campaigns yet')).toBeInTheDocument()
    const retry = screen.getByRole('button', { name: 'Sign out' })
    expect(retry).toBeEnabled()
    await user.click(retry)
    expect(await screen.findByText('You have signed out.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/logout')).toHaveLength(2)
    expect(api.requestsTo('POST', '/auth/logout')[1]?.headers.get('X-Ayumi-Csrf')).toBe(TEST_CSRF_TOKEN)
  })

  it('treats a sign-out answered with 401 as already signed out', async () => {
    const { api, user } = renderShell('/campaigns')
    api.on('GET', '/campaigns', json(emptyPage))
    api.on('POST', '/auth/logout', apiError(401, 'unauthenticated'))
    await screen.findByText('No campaigns yet')
    await user.click(screen.getByRole('button', { name: 'Account menu for Mika Operator' }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('You have signed out.')).toBeInTheDocument()
  })

  it('uses the reporting time zone from meta for dates', async () => {
    const { api } = renderShell('/campaigns', { meta: makeMeta({ timezone: 'Asia/Tokyo' }) })
    api.on(
      'GET',
      '/campaigns',
      json({
        items: [
          {
            id: 'cmp_01j9k2m3n4p5q6r7s8t9v0w1x2',
            name: 'Spring welcome',
            status: 'draft',
            priority: 500,
            platforms: ['web'],
            triggerType: 'immediate',
            variantCount: 1,
            holdout: 1000,
            position: 'center',
            hasUnpublishedChanges: true,
            updatedAt: '2026-03-31T23:30:00.000Z',
            updatedBy: 'opr_01j9k2m3n4p5q6r7s8t9v0w1x2',
            version: 1,
          },
        ],
        nextCursor: null,
      }),
    )
    expect(await screen.findByText(/Apr 1, 2026/)).toBeInTheDocument()
  })
})
