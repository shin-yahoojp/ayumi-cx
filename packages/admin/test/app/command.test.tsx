import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { THEME_STORAGE_KEY } from '../../src/app/theme.js'
import { makeSummary } from '../campaigns/fixtures.js'
import { operator } from '../operations/fixtures.js'
import { NAVIGATION_COUNTS } from '../support/fake-api.js'
import {
  expectAllControlsLabelled,
  json,
  renderWithApp,
  type FakeApi,
  type FakeRequest,
} from '../support/index.js'

const RECENT = [makeSummary(7, { name: 'Spring Sale' }), makeSummary(6), makeSummary(5)]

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

function serveCampaigns(api: FakeApi) {
  api.on('GET', '/campaigns', (request) =>
    request.query.get('counts') === 'true'
      ? json({ items: [], nextCursor: null, counts: NAVIGATION_COUNTS })
      : json({ items: RECENT, nextCursor: null }),
  )
}

function recentRequests(api: FakeApi): FakeRequest[] {
  return api.requestsTo('GET', '/campaigns').filter((request) => request.query.get('counts') !== 'true')
}

function renderConsole(options: Parameters<typeof renderWithApp>[1] = {}) {
  const rendered = renderWithApp('/somewhere-else', { role: 'owner', ...options })
  serveCampaigns(rendered.api)
  return rendered
}

async function openWithKeys(user: ReturnType<typeof renderWithApp>['user']) {
  await screen.findByRole('heading', { level: 1, name: 'Page not found' })
  await user.keyboard('{Control>}k{/Control}')
  return screen.findByRole('dialog', { name: 'Search and run' })
}

function optionNames(dialog: HTMLElement): string[] {
  return within(dialog)
    .queryAllByRole('option')
    .map((option) => option.textContent)
}

beforeEach(() => {
  stubViewport(1440)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

describe('Search and run', () => {
  it('opens with Ctrl+K, closes with Escape and returns the focus to where it was', async () => {
    const { user } = renderConsole()
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    const start = screen.getByRole('link', { name: 'Go to the start page' })
    start.focus()
    await user.keyboard('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: 'Search and run' })
    const field = within(dialog).getByRole('combobox', { name: 'Search pages and actions' })
    expect(field).toHaveFocus()
    expect(field).toHaveAttribute('aria-controls', within(dialog).getByRole('listbox').id)
    expect(within(dialog).getByRole('listbox')).toHaveAccessibleName('Results')
    expectAllControlsLabelled(dialog)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Search and run' })).not.toBeInTheDocument()
    expect(start).toHaveFocus()
  })

  it('opens from the field of the top bar, which announces the key', async () => {
    const { user } = renderConsole()
    const banner = await screen.findByRole('banner')
    const field = within(banner).getByRole('button', { name: /Search and run/ })
    expect(field).toHaveAttribute('aria-keyshortcuts', 'Control+K')
    expect(field).toHaveTextContent('Ctrl K')
    await user.click(field)
    expect(await screen.findByRole('dialog', { name: 'Search and run' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(field).toHaveFocus()
  })

  it('opens with Command+K on Apple platforms and leaves Control+K to the text fields there', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15',
    )
    const { user } = renderConsole()
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    const field = within(screen.getByRole('banner')).getByRole('button', { name: /Search and run/ })
    expect(field).toHaveAttribute('aria-keyshortcuts', 'Meta+K')
    expect(field).toHaveTextContent('⌘K')
    const control = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })
    act(() => {
      document.dispatchEvent(control)
    })
    expect(control.defaultPrevented).toBe(false)
    expect(screen.queryByRole('dialog', { name: 'Search and run' })).not.toBeInTheDocument()
    await user.keyboard('{Meta>}k{/Meta}')
    expect(await screen.findByRole('dialog', { name: 'Search and run' })).toBeInTheDocument()
  })

  it('ignores the key while an input method is composing and with other modifiers', async () => {
    renderConsole()
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    for (const init of [
      { ctrlKey: true, isComposing: true },
      { ctrlKey: true, shiftKey: true },
      { ctrlKey: true, altKey: true },
      {},
    ]) {
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true, ...init }))
      })
    }
    expect(screen.queryByRole('dialog', { name: 'Search and run' })).not.toBeInTheDocument()
  })

  it('keeps the screen behind it out of reach while it is open', async () => {
    const { user } = renderConsole()
    await openWithKeys(user)
    expect(screen.getByRole('main', { hidden: true }).closest('[inert]')).not.toBeNull()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('main').closest('[inert]')).toBeNull()
  })

  it('names the active entry with aria-activedescendant and moves with the arrow keys', async () => {
    const { user } = renderConsole()
    const dialog = await openWithKeys(user)
    await within(dialog).findByRole('option', { name: 'Spring Sale' })
    const field = within(dialog).getByRole('combobox')
    const options = within(dialog).getAllByRole('option')
    const first = options[0]!
    const second = options[1]!
    const last = options[options.length - 1]!
    expect(field).toHaveAttribute('aria-activedescendant', first.id)
    expect(first).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowDown}')
    expect(field).toHaveAttribute('aria-activedescendant', second.id)
    expect(first).toHaveAttribute('aria-selected', 'false')
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(field).toHaveAttribute('aria-activedescendant', last.id)
  })

  it('lists for an owner the actions and the pages of the navigation', async () => {
    const { user } = renderConsole()
    const dialog = await openWithKeys(user)
    await within(dialog).findByRole('option', { name: 'Spring Sale' })
    const navigation = within(screen.getByRole('navigation', { name: 'Main', hidden: true }))
      .getAllByRole('link', { hidden: true })
      .map((link) => link.getAttribute('aria-label'))
    expect(optionNames(dialog)).toEqual([
      'Spring Sale',
      'Campaign 6',
      'Campaign 5',
      'Create a campaign',
      'Invite an operator',
      'Create an API key',
      'Language: 日本語',
      'Theme: Light',
      'Theme: Dark',
      ...navigation,
      'Account',
    ])
    expect(
      within(dialog)
        .getAllByRole('group')
        .map((group) => group.getAttribute('aria-labelledby'))
        .map((id) => document.getElementById(id ?? '')?.textContent),
    ).toEqual(['Recent campaigns', 'Actions', 'Go to'])
  })

  it('leaves out every action and page a viewer may not use', async () => {
    const { user } = renderConsole({ role: 'viewer' })
    const dialog = await openWithKeys(user)
    await within(dialog).findByRole('option', { name: 'Spring Sale' })
    const names = optionNames(dialog)
    expect(names).not.toContain('Create a campaign')
    expect(names).not.toContain('Invite an operator')
    expect(names).not.toContain('Create an API key')
    expect(names).not.toContain('Team')
    expect(names).not.toContain('API keys')
    expect(names).not.toContain('Audit log')
    expect(names).toContain('Campaigns')
  })

  it('lists no campaigns and asks for none without campaign:read', async () => {
    const { api, user } = renderConsole({ permissions: ['segment:read'] })
    const dialog = await openWithKeys(user)
    expect(optionNames(dialog)).toEqual([
      'Language: 日本語',
      'Theme: Light',
      'Theme: Dark',
      'Segments',
      'Account',
    ])
    expect(api.requestsTo('GET', '/campaigns')).toHaveLength(0)
  })

  it('asks for the three newest campaigns once, when it first opens, and for nothing else', async () => {
    const { api, user } = renderConsole()
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    const before = api.requests.length
    expect(recentRequests(api)).toHaveLength(0)
    let dialog = await openWithKeys(user)
    await within(dialog).findByRole('option', { name: 'Spring Sale' })
    await user.keyboard('{Escape}')
    dialog = await openWithKeys(user)
    expect(within(dialog).getByRole('option', { name: 'Spring Sale' })).toBeInTheDocument()
    await user.type(within(dialog).getByRole('combobox'), 'spring')
    expect(recentRequests(api).map((request) => request.query.toString())).toEqual(['limit=3'])
    expect(api.requests.slice(before)).toEqual(recentRequests(api))
  })

  it('discards the newest campaigns on sign-out, so the next operator does not see them', async () => {
    const { api, runtime, user } = renderConsole()
    const dialog = await openWithKeys(user)
    await within(dialog).findByRole('option', { name: 'Spring Sale' })
    await user.keyboard('{Escape}')
    expect(runtime.queryClient.getQueryData(['command', 'recent-campaigns'])).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Account menu for Mika Operator' }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByText('You have signed out.')
    expect(runtime.queryClient.getQueryData(['command', 'recent-campaigns'])).toBeUndefined()
    expect(recentRequests(api)).toHaveLength(1)
  })

  it('keeps the entries whose name contains the text, ignoring case, and says when none does', async () => {
    const { user } = renderConsole()
    const dialog = await openWithKeys(user)
    await within(dialog).findByRole('option', { name: 'Spring Sale' })
    const field = within(dialog).getByRole('combobox')
    expect(within(dialog).getByRole('status')).toBeEmptyDOMElement()
    await user.type(field, 'API')
    expect(optionNames(dialog)).toEqual(['Create an API key', 'API keys'])
    expect(within(dialog).getByRole('status')).toHaveTextContent('2 matching entries')
    expect(field).toHaveAttribute('aria-activedescendant', within(dialog).getAllByRole('option')[0]!.id)
    await user.clear(field)
    await user.type(field, 'nothing like this')
    expect(optionNames(dialog)).toEqual([])
    expect(field).not.toHaveAttribute('aria-activedescendant')
    expect(field).toHaveAttribute('aria-expanded', 'false')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Nothing matches “nothing like this”.')
    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog', { name: 'Search and run' })).toBeInTheDocument()
  })

  it('does not run on the Enter that confirms a conversion of an input method', async () => {
    const { user } = renderConsole()
    const dialog = await openWithKeys(user)
    const field = within(dialog).getByRole('combobox')
    await user.type(field, 'dark')
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    expect(document.documentElement).not.toHaveAttribute('data-theme')
    fireEvent.compositionStart(field)
    fireEvent.compositionEnd(field)
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(document.documentElement).not.toHaveAttribute('data-theme')
    expect(screen.getByRole('dialog', { name: 'Search and run' })).toBeInTheDocument()
    fireEvent.keyUp(field, { key: 'Enter' })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(screen.queryByRole('dialog', { name: 'Search and run' })).not.toBeInTheDocument()
  })

  it('lets Escape and the arrow keys work at once after a conversion confirmed without a key', async () => {
    const { user } = renderConsole()
    const dialog = await openWithKeys(user)
    const field = within(dialog).getByRole('combobox')
    await user.type(field, 'theme')
    const first = field.getAttribute('aria-activedescendant')
    fireEvent.compositionStart(field)
    fireEvent.compositionEnd(field)
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    expect(field.getAttribute('aria-activedescendant')).not.toBe(first)
    fireEvent.compositionStart(field)
    fireEvent.compositionEnd(field)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Search and run' })).not.toBeInTheDocument()
  })

  it('changes the language', async () => {
    const { user } = renderConsole()
    const dialog = await openWithKeys(user)
    await user.type(within(dialog).getByRole('combobox'), 'language')
    await user.keyboard('{Enter}')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'ページが見つかりません' }),
    ).toBeInTheDocument()
    expect(
      within(screen.getByRole('banner')).getByRole('button', { name: /探す・実行する/ }),
    ).toBeInTheDocument()
  })

  it('goes to a page when an entry is clicked', async () => {
    const { api, router, user } = renderConsole()
    api.on('GET', '/api-keys', json({ items: [] }))
    const dialog = await openWithKeys(user)
    await user.click(within(dialog).getByRole('option', { name: 'API keys' }))
    expect(router.state.location.pathname).toBe('/api-keys')
    expect(await screen.findByRole('heading', { level: 1, name: 'API keys' })).toBeInTheDocument()
  })

  it('opens the invitation on the team screen, once', async () => {
    const { api, router, user } = renderConsole()
    api.on('GET', '/operators', json({ items: [operator()] }))
    const dialog = await openWithKeys(user)
    await user.type(within(dialog).getByRole('combobox'), 'invite')
    await user.keyboard('{Enter}')
    const invite = await screen.findByRole('dialog', { name: 'Invite an operator' })
    expect(router.state.location.pathname).toBe('/team')
    await user.click(within(invite).getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Invite an operator' })).not.toBeInTheDocument()
    })
    expect(router.state.location.state).toBeNull()
  })

  it('opens the creation of an API key on its screen', async () => {
    const { api, user } = renderConsole()
    api.on('GET', '/api-keys', json({ items: [] }))
    const dialog = await openWithKeys(user)
    await user.type(within(dialog).getByRole('combobox'), 'create an api')
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('dialog', { name: 'Create an API key' })).toBeInTheDocument()
  })

  it('does not open over another dialog', async () => {
    stubViewport(390)
    const { user } = renderConsole()
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    await screen.findByRole('dialog', { name: 'Main' })
    await user.keyboard('{Control>}k{/Control}')
    expect(screen.queryByRole('dialog', { name: 'Search and run' })).not.toBeInTheDocument()
  })

  it('is a button with an icon on a narrow screen', async () => {
    stubViewport(390)
    const { user } = renderConsole()
    await screen.findByRole('heading', { level: 1, name: 'Page not found' })
    const field = within(screen.getByRole('banner')).getByRole('button', { name: 'Search and run' })
    await user.click(field)
    expect(await screen.findByRole('dialog', { name: 'Search and run' })).toBeInTheDocument()
  })

  it('is not offered before signing in', async () => {
    renderWithApp('/somewhere-else', { session: null })
    await screen.findByRole('button', { name: 'Sign in' })
    expect(screen.queryByRole('button', { name: /Search and run/ })).not.toBeInTheDocument()
  })
})
