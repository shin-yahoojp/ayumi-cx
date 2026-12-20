import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUDIT_ACTION_NAMES, filterProblems, parseSeq } from '../../src/features/operations/audit-log.js'
import { operationsMessages } from '../../src/features/operations/messages.js'
import { apiError, json, renderWithApp } from '../support/index.js'
import { auditEntry } from './fixtures.js'

// Written by packages/api and packages/core (campaign.<type> when refused); the console may not read their sources.
const ACTIONS_WRITTEN_BY_THE_API = [
  'auth.sign_in',
  'auth.sign_out',
  'auth.block',
  'auth.reauth',
  'auth.password.change',
  'auth.mfa.enroll',
  'auth.mfa.disable',
  'auth.mfa.totp.remove',
  'auth.passkey.register',
  'auth.passkey.delete',
  'auth.recovery_codes.regenerate',
  'auth.session.revoke',
  'system.bootstrap',
  'system.recovery',
  'operator.invite',
  'operator.invitation.withdraw',
  'operator.invitation.redeem',
  'operator.update',
  'operator.credentials.reset',
  'operator.credentials.redeem',
  'apikey.create',
  'apikey.revoke',
  'campaign.create',
  'campaign.update',
  'campaign.save',
  'campaign.submit',
  'campaign.withdraw',
  'campaign.approve',
  'campaign.reject',
  'campaign.publish',
  'campaign.pause',
  'campaign.archive',
  'campaign.duplicate',
  'campaign.explain',
  'campaign.preview',
  'campaign.export',
  'campaign.import',
  'segment.create',
  'segment.update',
  'segment.delete',
  'event_name.delete',
  'profile.lookup',
  'profile.export',
  'profile.erase',
  'access.denied',
]

const PANEL = 'Entry details'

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

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Audit log', () => {
  it('closes only the dialog on top with Escape and keeps the side panel open', async () => {
    stubViewport(1440)
    const { api, user } = renderWithApp('/audit-log', { role: 'admin' })
    api.on('GET', '/audit-logs', json({ items: [auditEntry(3)], nextCursor: null }))
    const table = await screen.findByRole('table', { name: 'Entries' })
    await user.click(within(table).getByRole('button', { name: 'campaign.publish' }))
    const panel = await screen.findByRole('complementary', { name: PANEL })
    await user.click(screen.getByRole('button', { name: 'Verify chain' }))
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(panel).toBeInTheDocument()
    expect(within(table).getByRole('button', { name: 'campaign.publish' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('complementary', { name: PANEL })).not.toBeInTheDocument()
    expect(within(table).getByRole('button', { name: 'campaign.publish' })).toHaveFocus()
  })

  it('lists entries newest first and pages with the cursor', async () => {
    const { api, user } = renderWithApp('/audit-log', { role: 'admin' })
    api.on('GET', '/audit-logs', (request) =>
      request.query.get('cursor') === 'page-2'
        ? json({
            items: [auditEntry(1, { outcome: 'denied', action: 'operator.disable' })],
            nextCursor: null,
          })
        : json({ items: [auditEntry(3), auditEntry(2, { outcome: 'failure' })], nextCursor: 'page-2' }),
    )
    const table = await screen.findByRole('table', { name: 'Entries' })
    expect(within(table).getAllByText('campaign.publish')).toHaveLength(2)
    expect(within(table).getByText('Failure')).toBeInTheDocument()
    expect(within(table).queryByText('Success')).not.toBeInTheDocument()
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    await user.click(screen.getByRole('button', { name: 'Next page' }))
    expect(await screen.findByText('operator.disable')).toBeInTheDocument()
    expect(screen.getByText('Denied')).toBeInTheDocument()
    const last = api.requestsTo('GET', '/audit-logs').at(-1)
    expect(last?.query.get('cursor')).toBe('page-2')
    expect(last?.query.get('limit')).toBe('50')
  })

  it('hides the tooltip of a time with the first Escape and closes the side panel with the next', async () => {
    stubViewport(1440)
    const at = new Date(Date.now() - 10 * 60_000).toISOString()
    const { api, user } = renderWithApp('/audit-log', { role: 'admin' })
    api.on('GET', '/audit-logs', json({ items: [auditEntry(3, { at })], nextCursor: null }))
    const table = await screen.findByRole('table', { name: 'Entries' })
    await user.click(within(table).getByRole('button', { name: 'campaign.publish' }))
    const panel = await screen.findByRole('complementary', { name: PANEL })
    const time = panel.querySelector('time')
    expect(time).not.toBeNull()
    time?.focus()
    expect(await within(panel).findByRole('tooltip')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(within(panel).queryByRole('tooltip')).not.toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: PANEL })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('complementary', { name: PANEL })).not.toBeInTheDocument()
  })

  it('draws the time of a row above the layer that makes the whole row pressable', async () => {
    const at = new Date(Date.now() - 10 * 60_000).toISOString()
    const { api, user } = renderWithApp('/audit-log', { role: 'admin' })
    api.on('GET', '/audit-logs', json({ items: [auditEntry(3, { at })], nextCursor: null }))
    const table = await screen.findByRole('table', { name: 'Entries' })
    const header = within(table).getByRole('rowheader')
    const time = header.querySelector('time')
    expect(time?.closest('.z-10')).not.toBeNull()
    expect(header).not.toHaveClass('truncate')
    if (time) await user.hover(time)
    expect(within(header).getByRole('tooltip')).toHaveClass('left-0')
  })

  it('writes the time of an entry by its distance from now, keeping the exact time in a time element', async () => {
    const at = new Date(Date.now() - 10 * 60_000).toISOString()
    const { api } = renderWithApp('/audit-log', { role: 'admin' })
    api.on('GET', '/audit-logs', json({ items: [auditEntry(3, { at })], nextCursor: null }))
    const table = await screen.findByRole('table', { name: 'Entries' })
    const time = within(table).getByRole('rowheader').querySelector('time')
    expect(time).toHaveAttribute('datetime', at)
    expect(time).toHaveTextContent(/^10 minutes ago/)
  })

  it('opens every field of an entry with copyable ids', async () => {
    const { api, user } = renderWithApp('/audit-log', { role: 'admin' })
    api.on('GET', '/audit-logs', json({ items: [auditEntry(3)], nextCursor: null }))
    const table = await screen.findByRole('table', { name: 'Entries' })
    await user.click(within(table).getByRole('button', { name: 'campaign.publish' }))
    const details = await screen.findByRole('dialog', { name: 'campaign.publish' })
    expect(within(details).getByText('revision=2')).toBeInTheDocument()
    expect(within(details).getByText('req_3')).toBeInTheDocument()
    expect(within(details).getByText('Mika Operator')).toBeInTheDocument()
    await user.click(within(details).getByRole('button', { name: 'Copy: req_3' }))
    expect(within(details).getByRole('button', { name: 'Copy: req_3' }).querySelector('svg')).not.toBeNull()
  })

  it('writes the method of a sign-in as it arrived, whichever name an entry carries', async () => {
    const { api, user } = renderWithApp('/audit-log', { role: 'admin' })
    api.on(
      'GET',
      '/audit-logs',
      json({
        items: [
          auditEntry(5, { action: 'auth.sign_in', details: { method: 'recovery_code' } }),
          auditEntry(4, { action: 'auth.sign_in', details: { method: 'recovery' } }),
        ],
        nextCursor: null,
      }),
    )
    const table = await screen.findByRole('table', { name: 'Entries' })
    const [newer = null, older = null] = within(table).getAllByRole('button', { name: 'auth.sign_in' })
    if (newer === null || older === null) throw new Error('both entries are listed')
    await user.click(newer)
    const panel = await screen.findByRole('dialog', { name: 'auth.sign_in' })
    expect(within(panel).getByText('method=recovery_code')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(older)
    expect(await screen.findByText('method=recovery')).toBeInTheDocument()
  })

  it('keeps only failures when asked and offers the loaded actions and actors as choices', async () => {
    const { api, user } = renderWithApp('/audit-log', { role: 'admin' })
    api.on(
      'GET',
      '/audit-logs',
      json({
        items: [
          auditEntry(3),
          auditEntry(2, { outcome: 'failure', action: 'operator.disable' }),
          auditEntry(1, { outcome: 'denied', action: 'access.denied' }),
        ],
        nextCursor: null,
      }),
    )
    const table = await screen.findByRole('table', { name: 'Entries' })
    expect(within(table).getByText('Denied')).toBeInTheDocument()
    const list = document.getElementById(screen.getByLabelText(/^Action/).getAttribute('list') ?? '')
    expect([...(list?.querySelectorAll('option') ?? [])].map((option) => option.value)).toEqual([
      'access.denied',
      'campaign.publish',
      'operator.disable',
    ])
    const failuresOnly = screen.getByRole('checkbox', { name: 'Failures only' })
    expect(failuresOnly).toHaveAccessibleDescription('Includes refused attempts')
    await user.click(failuresOnly)
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    expect(within(table).getByText('operator.disable')).toBeInTheDocument()
    expect(within(table).getByText('access.denied')).toBeInTheDocument()
    expect(within(table).queryByText('campaign.publish')).not.toBeInTheDocument()
  })

  it('says when a page holds neither failures nor refused attempts', async () => {
    const { api, user } = renderWithApp('/audit-log', { role: 'admin' })
    api.on('GET', '/audit-logs', json({ items: [auditEntry(3), auditEntry(2)], nextCursor: null }))
    await screen.findByRole('table', { name: 'Entries' })
    await user.click(screen.getByRole('checkbox', { name: 'Failures only' }))
    expect(screen.getByText('No failures or refused attempts on this page')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'Entries' })).not.toBeInTheDocument()
  })

  it('applies valid filters and refuses invalid ones without a request', async () => {
    const { api, user } = renderWithApp('/audit-log', { role: 'admin' })
    api.on('GET', '/audit-logs', json({ items: [], nextCursor: null }))
    await screen.findByText('No entries')
    const before = api.requestsTo('GET', '/audit-logs').length
    await user.type(screen.getByLabelText(/^Action/), 'campaign publish')
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(screen.getByText(/Use up to 64 letters/)).toBeInTheDocument()
    expect(api.requestsTo('GET', '/audit-logs')).toHaveLength(before)
    await user.clear(screen.getByLabelText(/^Action/))
    await user.type(screen.getByLabelText(/^Action/), 'campaign.publish')
    await user.type(screen.getByLabelText(/^Actor/), 'opr_01j9k2m3n4p5q6r7s8t9v0w1x2')
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    await screen.findByText('No entries')
    const filtered = api.requestsTo('GET', '/audit-logs').at(-1)
    expect(filtered?.query.get('action')).toBe('campaign.publish')
    expect(filtered?.query.get('actor')).toBe('opr_01j9k2m3n4p5q6r7s8t9v0w1x2')
  })

  it('shows the error state and retries', async () => {
    const { api, user } = renderWithApp('/audit-log')
    api.once('GET', '/audit-logs', apiError(503, 'unavailable'))
    api.on('GET', '/audit-logs', json({ items: [auditEntry(1)], nextCursor: null }))
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('table', { name: 'Entries' })).toBeInTheDocument()
  })

  it('reports an intact chain and continues from the next sequence number', async () => {
    const { api, user } = renderWithApp('/audit-log')
    api.on('GET', '/audit-logs', json({ items: [], nextCursor: null }))
    api.once('GET', '/audit-logs/verify', json({ valid: true, checked: 1000, headSeq: 1500, nextSeq: 1000 }))
    api.on('GET', '/audit-logs/verify', json({ valid: true, checked: 500, headSeq: 1500, nextSeq: null }))
    await user.click(screen.getByRole('button', { name: 'Verify chain' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Verify' }))
    expect(await screen.findByText('Chain intact')).toBeInTheDocument()
    expect(screen.getByText(/1,000 entries checked without a problem/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continue from entry 1,000' }))
    expect(await screen.findByText(/500 entries checked up to entry 1,500/)).toBeInTheDocument()
    const requests = api.requestsTo('GET', '/audit-logs/verify')
    expect(requests[0]?.query.has('fromSeq')).toBe(false)
    expect(requests[1]?.query.get('fromSeq')).toBe('1000')
  })

  it('raises an alarm for a broken chain', async () => {
    const { api, user } = renderWithApp('/audit-log')
    api.on('GET', '/audit-logs', json({ items: [], nextCursor: null }))
    api.on(
      'GET',
      '/audit-logs/verify',
      json({ valid: false, checked: 42, headSeq: 99, nextSeq: null, firstInvalidSeq: 42 }),
    )
    await user.click(screen.getByRole('button', { name: 'Verify chain' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText(/Start at entry/), '0')
    await user.type(within(dialog).getByLabelText(/Entries to check/), '100')
    await user.click(within(dialog).getByRole('button', { name: 'Verify' }))
    const alarm = await screen.findByText('The audit chain is broken')
    expect(alarm.closest('[role="alert"]')).not.toBeNull()
    expect(screen.getByText(/Entry 42 does not match the chain/)).toBeInTheDocument()
    const request = api.requestsTo('GET', '/audit-logs/verify')[0]
    expect(request?.query.get('fromSeq')).toBe('0')
    expect(request?.query.get('limit')).toBe('100')
  })

  it('refuses a verification range outside the limits', async () => {
    const { api, user } = renderWithApp('/audit-log')
    api.on('GET', '/audit-logs', json({ items: [], nextCursor: null }))
    await user.click(screen.getByRole('button', { name: 'Verify chain' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText(/Entries to check/), '5000')
    expect(within(dialog).getByText('Enter a number from 1 to 1,000.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Verify' })).toBeDisabled()
    expect(api.requestsTo('GET', '/audit-logs/verify')).toHaveLength(0)
  })

  it('is hidden from roles without audit:read', async () => {
    renderWithApp('/audit-log', { role: 'editor' })
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument()
  })

  it('validates filters with Core schema and parses sequence numbers strictly', () => {
    expect(filterProblems({ action: 'campaign.publish', actor: '' })).toEqual({ action: false, actor: false })
    expect(filterProblems({ action: 'a b', actor: 'x y' })).toEqual({ action: true, actor: true })
    expect(parseSeq('')).toBeNull()
    expect(parseSeq(' 12 ')).toBe(12)
    expect(parseSeq('-1')).toBe('invalid')
    expect(parseSeq('1.5')).toBe('invalid')
  })
  it('has a Japanese name for every action the API writes, and the internal name in English', () => {
    expect([...AUDIT_ACTION_NAMES].sort()).toEqual([...ACTIONS_WRITTEN_BY_THE_API].sort())
    for (const action of AUDIT_ACTION_NAMES) {
      expect(operationsMessages.en[`audit_${action}`]).toBe(action)
      expect(operationsMessages.ja[`audit_${action}`], action).not.toBe(action)
    }
  })

  it('names actions in Japanese with the internal name beside them, and keeps unknown names as they are', async () => {
    const { api, user } = renderWithApp('/audit-log', { role: 'admin', language: 'ja' })
    api.on(
      'GET',
      '/audit-logs',
      json({
        items: [auditEntry(3), auditEntry(2, { action: 'operator.disable' })],
        nextCursor: null,
      }),
    )
    const table = await screen.findByRole('table', { name: '記録' })
    const known = within(table).getByRole('button', { name: 'お知らせの公開 campaign.publish' })
    expect(within(known).getByText('campaign.publish')).toHaveClass('font-mono')
    expect(within(table).getByRole('button', { name: 'operator.disable' })).toBeInTheDocument()
    expect(document.querySelector('option[value="campaign.publish"]')).toHaveAttribute(
      'label',
      'お知らせの公開',
    )
    expect(document.querySelector('option[value="operator.disable"]')).not.toHaveAttribute('label')
    await user.click(known)
    const details = await screen.findByRole('dialog', { name: 'お知らせの公開 campaign.publish' })
    expect(within(details).getAllByText('お知らせの公開')).not.toHaveLength(0)
  })

  it('keeps the internal action names in English', async () => {
    const { api } = renderWithApp('/audit-log', { role: 'admin' })
    api.on('GET', '/audit-logs', json({ items: [auditEntry(3)], nextCursor: null }))
    const table = await screen.findByRole('table', { name: 'Entries' })
    expect(within(table).getByRole('button', { name: 'campaign.publish' })).toBeInTheDocument()
    expect(document.querySelector('option[value="campaign.publish"]')).not.toHaveAttribute('label')
  })
})
