import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { keyState, parseExpiryDays } from '../../src/features/operations/api-keys.js'
import { apiError, json, noContent, renderWithApp } from '../support/index.js'
import { API_KEY_SECRET, apiKey, expectCachesFree, inFuture } from './fixtures.js'

describe('API keys', () => {
  it('lists keys with their state and revokes an active key after confirmation', async () => {
    const { api, user } = renderWithApp('/api-keys', { role: 'admin' })
    api.on(
      'GET',
      '/api-keys',
      json({
        items: [
          apiKey({ lastUsedDay: '20261201' }),
          apiKey({
            id: 'key_01j9k2m3n4p5q6r7s8t9v0w1x3',
            name: 'Old importer',
            revokedAt: new Date().toISOString(),
          }),
        ],
      }),
    )
    api.on('DELETE', '/api-keys/:id', noContent())
    const table = await screen.findByRole('table', { name: 'API keys' })
    expect(within(table).getByText('ayk_01j9k2m3n4p5q6r7s8t9v0w1x2…')).toBeInTheDocument()
    expect(within(table).queryByText('Old importer')).not.toBeInTheDocument()
    expect(within(table).queryByRole('button', { name: /Old importer/ })).not.toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: 'Actions: Order server' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Revoke' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/cannot be restored/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    expect(await screen.findByText('The key was revoked.')).toBeInTheDocument()
    expect(api.requestsTo('DELETE', '/api-keys/:id')[0]?.path).toBe(
      '/api-keys/key_01j9k2m3n4p5q6r7s8t9v0w1x2',
    )
  })

  it('folds revoked keys by default and shows them muted on request', async () => {
    const { api, user } = renderWithApp('/api-keys', { role: 'admin' })
    api.on(
      'GET',
      '/api-keys',
      json({
        items: [
          apiKey(),
          apiKey({
            id: 'key_01j9k2m3n4p5q6r7s8t9v0w1x3',
            name: 'Old importer',
            revokedAt: new Date().toISOString(),
          }),
        ],
      }),
    )
    const table = await screen.findByRole('table', { name: 'API keys' })
    await user.click(screen.getByRole('button', { name: 'Show 1 revoked' }))
    const row = within(table).getByRole('rowheader', { name: 'Old importer' }).closest('tr')
    if (!row) throw new Error('no row')
    expect(within(row).getByText('Revoked')).toBeInTheDocument()
    expect(within(row).getByText('Old importer')).toHaveClass('text-muted')
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Hide 1 revoked' }))
    expect(within(table).queryByText('Old importer')).not.toBeInTheDocument()
  })

  it('shows the empty and error states', async () => {
    const { api, user } = renderWithApp('/api-keys')
    api.once('GET', '/api-keys', apiError(503, 'unavailable'))
    api.on('GET', '/api-keys', json({ items: [] }))
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No API keys')).toBeInTheDocument()
  })

  it('requires a name, a scope and an expiry, then shows the secret once', async () => {
    const { api, user, runtime } = renderWithApp('/api-keys')
    api.on('GET', '/api-keys', json({ items: [] }))
    api.on('POST', '/api-keys', () =>
      json({
        apiKey: apiKey({
          name: 'Nightly export',
          scopes: ['analytics:read', 'events:write'],
          createdAt: new Date().toISOString(),
          expiresAt: inFuture(90 * 86_400_000),
        }),
        secret: API_KEY_SECRET,
      }),
    )
    await screen.findByText('No API keys')
    await user.click(screen.getByRole('button', { name: 'Create API key' }))
    const dialog = await screen.findByRole('dialog', { name: 'Create an API key' })
    const create = within(dialog).getByRole('button', { name: 'Create API key' })
    await user.type(within(dialog).getByLabelText(/^Name/), 'Nightly export')
    await user.click(within(dialog).getByRole('checkbox', { name: /Read reports/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: /Send events from servers/ }))
    expect(create).toBeDisabled()
    await user.type(within(dialog).getByLabelText(/Expires after/), '400')
    expect(within(dialog).getByText('Enter a number of days from 1 to 365.')).toBeInTheDocument()
    expect(create).toBeDisabled()
    await user.clear(within(dialog).getByLabelText(/Expires after/))
    await user.type(within(dialog).getByLabelText(/Expires after/), '90')
    await user.click(create)

    const created = await screen.findByRole('dialog', { name: 'API key created' })
    expect(within(created).getByLabelText('Secret')).toHaveValue(API_KEY_SECRET)
    expect(within(created).getByLabelText('Secret')).toHaveClass('font-mono')
    expect(api.requestsTo('POST', '/api-keys')[0]?.body).toEqual({
      name: 'Nightly export',
      scopes: ['events:write', 'analytics:read'],
      expiresInDays: 90,
    })
    await user.click(within(created).getByRole('button', { name: 'Copy' }))
    expect(await within(created).findByText('Copied to the clipboard.')).toBeInTheDocument()
    const done = within(created).getByRole('button', { name: 'Done' })
    expect(done).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'API key created' })).toBeInTheDocument()
    await user.click(within(created).getByRole('checkbox', { name: 'I have stored the secret' }))
    await user.click(done)
    expect(screen.queryByRole('dialog', { name: 'API key created' })).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain(API_KEY_SECRET)
    expect(screen.queryByDisplayValue(API_KEY_SECRET)).not.toBeInTheDocument()
    expectCachesFree(runtime.queryClient, [API_KEY_SECRET])
  })

  it('shows a refusal from the server in the creation dialog', async () => {
    const { api, user } = renderWithApp('/api-keys')
    api.on('GET', '/api-keys', json({ items: [] }))
    api.on('POST', '/api-keys', apiError(409, 'limit_exceeded', { message: 'At most 50 active keys.' }))
    await screen.findByText('No API keys')
    await user.click(screen.getByRole('button', { name: 'Create API key' }))
    const dialog = await screen.findByRole('dialog', { name: 'Create an API key' })
    await user.type(within(dialog).getByLabelText(/^Name/), 'Another key')
    await user.click(within(dialog).getByRole('checkbox', { name: /Send events from servers/ }))
    await user.type(within(dialog).getByLabelText(/Expires after/), '30')
    await user.click(within(dialog).getByRole('button', { name: 'Create API key' }))
    expect(await within(dialog).findByText('At most 50 active keys.')).toBeInTheDocument()
  })

  it('disables scopes whose permission the operator does not hold', async () => {
    const { api, user } = renderWithApp('/api-keys', { permissions: ['apikey:manage', 'analytics:read'] })
    api.on('GET', '/api-keys', json({ items: [] }))
    await screen.findByText('No API keys')
    await user.click(screen.getByRole('button', { name: 'Create API key' }))
    const dialog = await screen.findByRole('dialog', { name: 'Create an API key' })
    expect(within(dialog).getByRole('checkbox', { name: /Read campaigns/ })).toBeDisabled()
    expect(within(dialog).getByRole('checkbox', { name: /Read segments/ })).toBeDisabled()
    expect(within(dialog).getByRole('checkbox', { name: /Read reports/ })).toBeEnabled()
    expect(within(dialog).getByRole('checkbox', { name: /Send events from servers/ })).toBeEnabled()
  })

  it('offers the segment match scope only to an operator who may read profiles', async () => {
    const without = renderWithApp('/api-keys', { permissions: ['apikey:manage', 'segment:read'] })
    without.api.on('GET', '/api-keys', json({ items: [] }))
    await screen.findByText('No API keys')
    await without.user.click(screen.getByRole('button', { name: 'Create API key' }))
    const refused = await screen.findByRole('dialog', { name: 'Create an API key' })
    expect(
      within(refused).getByRole('checkbox', { name: /Ask which segments people belong to/ }),
    ).toBeDisabled()
    without.unmount()

    const holder = renderWithApp('/api-keys', { permissions: ['apikey:manage', 'profile:read'] })
    holder.api.on('GET', '/api-keys', json({ items: [] }))
    await screen.findByText('No API keys')
    await holder.user.click(screen.getByRole('button', { name: 'Create API key' }))
    const offered = await screen.findByRole('dialog', { name: 'Create an API key' })
    expect(
      within(offered).getByRole('checkbox', { name: /Ask which segments people belong to/ }),
    ).toBeEnabled()
  })

  it('is hidden from roles without apikey:manage', async () => {
    renderWithApp('/api-keys', { role: 'publisher' })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'API keys' })).not.toBeInTheDocument()
  })

  it('derives the key state and parses the expiry strictly', () => {
    const now = Date.now()
    expect(keyState(apiKey(), now)).toBe('active')
    expect(keyState(apiKey({ revokedAt: new Date(now).toISOString() }), now)).toBe('revoked')
    expect(keyState(apiKey(), now + 365 * 86_400_000)).toBe('expired')
    expect(parseExpiryDays('1')).toBe(1)
    expect(parseExpiryDays('365')).toBe(365)
    expect(parseExpiryDays('0')).toBeNull()
    expect(parseExpiryDays('366')).toBeNull()
    expect(parseExpiryDays('1e2')).toBeNull()
    expect(parseExpiryDays('')).toBeNull()
  })
})
