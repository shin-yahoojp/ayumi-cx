import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { apiError, json, makeSession, noContent, renderWithApp } from '../support/index.js'
import { OTPAUTH_URI, RECOVERY_CODES, TOTP_SECRET, expectCachesFree } from './fixtures.js'

const CURRENT = {
  id: 'ses_01j9k2m3n4p5q6r7s8t9v0w1x2',
  createdAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-01T01:00:00.000Z',
  expiresAt: '2026-12-01T12:00:00.000Z',
  current: true,
}
const OTHER = { ...CURRENT, id: 'ses_01j9k2m3n4p5q6r7s8t9v0w1x3', current: false }

describe('Account', () => {
  it('shows the operator and the own sessions; only other sessions can be signed out', async () => {
    const { api, user } = renderWithApp('/account', { role: 'editor' })
    api.on('GET', '/auth/sessions', json({ items: [CURRENT, OTHER] }))
    api.on('DELETE', '/auth/sessions/:id', noContent())
    const main = screen.getByRole('main')
    expect(await within(main).findByText('operator@example.com')).toBeInTheDocument()
    expect(within(main).getByText('Editor')).toBeInTheDocument()
    expect(within(main).getByRole('region', { name: 'Your account' })).toBeInTheDocument()
    expect(within(main).getByRole('region', { name: 'Change password' })).toBeInTheDocument()
    const table = await screen.findByRole('table', { name: 'Your sessions' })
    expect(within(table).getByText('This session')).toBeInTheDocument()
    const revokeButtons = within(table).getAllByRole('button', { name: /Sign out session/ })
    expect(revokeButtons).toHaveLength(1)
    expect(revokeButtons[0]).not.toHaveClass('text-danger')
    await user.click(revokeButtons[0] as HTMLElement)
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/signed out at its next request/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Sign out session' }))
    expect(await screen.findByText('The session was signed out.')).toBeInTheDocument()
    expect(api.requestsTo('DELETE', '/auth/sessions/:id')[0]?.path).toBe(`/auth/sessions/${OTHER.id}`)
  })

  it('writes the times of a session by their distance from now, and a future end as the exact time', async () => {
    const lastSeenAt = new Date(Date.now() - 5 * 60_000).toISOString()
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
    const { api } = renderWithApp('/account', { role: 'editor' })
    api.on('GET', '/auth/sessions', json({ items: [{ ...CURRENT, lastSeenAt, expiresAt }] }))
    const table = await screen.findByRole('table', { name: 'Your sessions' })
    const [lastSeen, expires] = within(table).getAllByRole('cell')
    expect(lastSeen?.querySelector('time')).toHaveAttribute('datetime', lastSeenAt)
    expect(lastSeen).toHaveTextContent(/^5 minutes ago/)
    expect(expires?.querySelector('time')).toBeNull()
    expect(expires).not.toHaveTextContent(/ago|in /)
  })

  it('shows the error state of the session list and retries', async () => {
    const { api, user } = renderWithApp('/account')
    api.once('GET', '/auth/sessions', apiError(503, 'unavailable'))
    api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('This session')).toBeInTheDocument()
  })

  it('changes the password with feedback from the password rules', async () => {
    const { api, user } = renderWithApp('/account')
    api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    api.on('POST', '/auth/password', noContent())
    const submit = screen.getByRole('button', { name: 'Change password' })
    await user.type(screen.getByLabelText(/^New password/), 'operator password 1')
    expect(screen.getByText(/must not contain "ayumi" or "password"/)).toBeInTheDocument()
    await user.clear(screen.getByLabelText(/^New password/))
    await user.type(screen.getByLabelText(/^New password/), 'operator river 99')
    expect(screen.getByText(/must not contain the name part of your e-mail/)).toBeInTheDocument()
    await user.clear(screen.getByLabelText(/^New password/))
    await user.type(screen.getByLabelText(/^New password/), 'aaaaaaaaaaaaaaab')
    expect(screen.getByText('Use at least 5 different characters.')).toBeInTheDocument()
    expect(submit).toBeDisabled()
    await user.clear(screen.getByLabelText(/^New password/))
    await user.type(screen.getByLabelText(/^New password/), 'quiet lantern 2026')
    await user.type(screen.getByLabelText(/Repeat the new password/), 'quiet lantern 2026')
    await user.click(submit)
    expect(await screen.findByText(/Password changed/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/password')[0]?.body).toEqual({ newPassword: 'quiet lantern 2026' })
    expect(screen.getByLabelText(/^New password/)).toHaveValue('')
  })

  it('explains the e-mail rule of SEC-01 and checks only a local part of at least 3 characters', async () => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ operator: { email: 'al@example.com' } }),
    })
    api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    expect(
      screen.getByText(/the name part of your e-mail address when it has 3 or more characters/),
    ).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^New password/), 'al river stone 26')
    expect(screen.queryByText(/must not contain the name part of your e-mail/)).not.toBeInTheDocument()
  })

  it('asks for re-authentication when the server requires it and then retries', async () => {
    const { api, user } = renderWithApp('/account')
    api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    api.once('POST', '/auth/password', apiError(403, 'reauth_required'))
    api.on('POST', '/auth/password', noContent())
    api.on('POST', '/auth/reauth', json({ reauthUntil: new Date(Date.now() + 600_000).toISOString() }))
    await user.type(screen.getByLabelText(/^New password/), 'quiet lantern 2026')
    await user.type(screen.getByLabelText(/Repeat the new password/), 'quiet lantern 2026')
    await user.click(screen.getByRole('button', { name: 'Change password' }))
    const prompt = await screen.findByRole('dialog', { name: 'Confirm it is you' })
    await user.type(within(prompt).getByLabelText(/^Password/), 'current password value')
    await user.type(within(prompt).getByLabelText(/Code from your authenticator app/), '123456')
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText(/Password changed/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/password')).toHaveLength(2)
  })

  it('creates new recovery codes after a confirmation and does not keep them after leaving', async () => {
    const { api, user, runtime, router } = renderWithApp('/account')
    api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    api.on('POST', '/auth/mfa/recovery-codes', json({ recoveryCodes: RECOVERY_CODES }))
    await user.click(screen.getByRole('button', { name: 'Create new recovery codes' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Create new recovery codes' })
    expect(within(dialog).getByText(/stop working immediately/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Create new codes' }))
    const list = await screen.findByRole('list', { name: 'Recovery codes' })
    expect(within(list).getByText(RECOVERY_CODES[3] ?? '')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/mfa/recovery-codes')[0]?.body).toBeUndefined()
    await user.click(screen.getByRole('checkbox', { name: /I have stored the recovery codes/ }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.queryByRole('list', { name: 'Recovery codes' })).not.toBeInTheDocument()
    await router.navigate('/redeem')
    expectCachesFree(runtime.queryClient, RECOVERY_CODES)
    expect(document.body.textContent).not.toContain(RECOVERY_CODES[0])
  })

  it('replaces the authenticator app through enroll and confirm', async () => {
    const { api, user, runtime } = renderWithApp('/account')
    api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    api.on('POST', '/auth/mfa/enroll', json({ secret: TOTP_SECRET, otpauthUri: OTPAUTH_URI }))
    api.on('POST', '/auth/mfa/confirm', json({ state: 'full', recoveryCodes: RECOVERY_CODES }))
    await user.click(screen.getByRole('button', { name: 'Replace authenticator app' }))
    expect(screen.getByText(/keeps working until the new one is confirmed/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show the setup code' }))
    expect(
      await screen.findByRole('img', { name: 'Setup code for the authenticator app' }),
    ).toBeInTheDocument()
    await user.type(screen.getByLabelText(/Code shown by the app/), '654321')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByRole('list', { name: 'Recovery codes' })).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: /I have stored the recovery codes/ }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('button', { name: 'Replace authenticator app' })).toBeInTheDocument()
    expectCachesFree(runtime.queryClient, [TOTP_SECRET, ...RECOVERY_CODES])
  })

  it('asks for re-authentication at confirm and keeps the session after a wrong code', async () => {
    const { api, user } = renderWithApp('/account')
    api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    api.on('POST', '/auth/mfa/enroll', json({ secret: TOTP_SECRET, otpauthUri: OTPAUTH_URI }))
    api.once('POST', '/auth/mfa/confirm', apiError(403, 'reauth_required'))
    api.once('POST', '/auth/mfa/confirm', apiError(400, 'validation_failed'))
    api.on('POST', '/auth/reauth', json({ reauthUntil: new Date(Date.now() + 600_000).toISOString() }))
    await user.click(screen.getByRole('button', { name: 'Replace authenticator app' }))
    await user.click(screen.getByRole('button', { name: 'Show the setup code' }))
    await screen.findByRole('img', { name: 'Setup code for the authenticator app' })
    await user.type(screen.getByLabelText(/Code shown by the app/), '654321')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    const prompt = await screen.findByRole('dialog', { name: 'Confirm it is you' })
    await user.type(within(prompt).getByLabelText(/^Password/), 'current password value')
    await user.type(within(prompt).getByLabelText(/Code from your authenticator app/), '123456')
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText(/code is not correct/i)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/mfa/confirm')).toHaveLength(2)
    expect(screen.getByRole('heading', { level: 1, name: 'Account' })).toBeInTheDocument()
  })

  it('offers turning the second factor off only while it is optional', async () => {
    const required = renderWithApp('/account')
    required.api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    expect(screen.queryByRole('button', { name: 'Turn off second factor' })).not.toBeInTheDocument()
    required.unmount()

    const { api, user } = renderWithApp('/account', { meta: { mfa: 'optional' } })
    api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    api.on('POST', '/auth/mfa/disable', () => {
      api.session = makeSession({ operator: { mfaEnrolled: false } })
      return noContent()
    })
    expect(screen.getByRole('button', { name: 'Turn off second factor' })).not.toHaveClass('text-danger')
    await user.click(screen.getByRole('button', { name: 'Turn off second factor' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/only your password/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }))
    expect(await screen.findByRole('button', { name: 'Set up second factor' })).toBeInTheDocument()
  })

  it('keeps the confirmation open and shows the failure when turning off is refused', async () => {
    const { api, user } = renderWithApp('/account', { meta: { mfa: 'optional' } })
    api.on('GET', '/auth/sessions', json({ items: [CURRENT] }))
    api.on(
      'POST',
      '/auth/mfa/disable',
      apiError(409, 'invalid_state', { message: 'The second factor is required.' }),
    )
    await user.click(screen.getByRole('button', { name: 'Turn off second factor' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }))
    expect(await within(dialog).findByText(/The second factor is required\./)).toBeInTheDocument()
  })
})
