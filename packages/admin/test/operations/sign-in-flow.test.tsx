import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OTHER_OPERATOR_ID,
  apiError,
  expectAllControlsLabelled,
  json,
  makeSession,
  renderWithApp,
} from '../support/index.js'
import {
  OTPAUTH_URI,
  RECOVERY_CODES,
  TOTP_SECRET,
  VALID_TOKEN,
  expectCachesFree,
  inFuture,
} from './fixtures.js'

const emptySessions = json({ items: [] })

async function signInWithPassword(
  user: ReturnType<typeof renderWithApp>['user'],
  password = 'correct horse battery',
) {
  await user.type(screen.getByLabelText(/E-mail address/), 'operator@example.com')
  await user.type(screen.getByLabelText(/^Password/), password)
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('Sign-in: password step', () => {
  it('signs in with e-mail and password and shows the console', async () => {
    const { api, user } = renderWithApp('/account', { session: null })
    api.on('POST', '/auth/login', () => {
      api.session = makeSession()
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', emptySessions)
    await signInWithPassword(user)
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/login')[0]?.body).toEqual({
      email: 'operator@example.com',
      password: 'correct horse battery',
    })
  })

  it('reports a failed sign-in without saying which part was wrong and clears the password', async () => {
    const { api, user, container } = renderWithApp('/account', { session: null })
    api.on('POST', '/auth/login', apiError(401, 'unauthenticated'))
    expectAllControlsLabelled(container)
    await signInWithPassword(user, 'wrong password')
    expect(await screen.findByText('The e-mail address or password is not correct.')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Password/)).toHaveValue('')
  })

  it('keeps the sign-in button enabled and reports empty fields without sending anything', async () => {
    const { api, user } = renderWithApp('/account', { session: null })
    const button = await screen.findByRole('button', { name: 'Sign in' })
    expect(button).toBeEnabled()
    await user.click(button)
    expect(screen.getByText('Enter your e-mail address.')).toBeInTheDocument()
    expect(screen.getByText('Enter your password.')).toBeInTheDocument()
    expect(screen.getByLabelText(/E-mail address/)).toHaveFocus()
    expect(api.requestsTo('POST', '/auth/login')).toHaveLength(0)
    await user.type(screen.getByLabelText(/E-mail address/), 'operator@example.com')
    expect(screen.queryByText('Enter your e-mail address.')).not.toBeInTheDocument()
    await user.click(button)
    expect(screen.getByLabelText(/^Password/)).toHaveFocus()
    expect(api.requestsTo('POST', '/auth/login')).toHaveLength(0)
  })

  it('shows a throttled sign-in with the waiting time', async () => {
    const { api, user } = renderWithApp('/account', { session: null })
    api.on('POST', '/auth/login', apiError(429, 'rate_limited', { headers: { 'Retry-After': '60' } }))
    await signInWithPassword(user)
    expect(await screen.findByText('Too many requests. Try again in 60 seconds.')).toBeInTheDocument()
  })

  it('shows who issued the credentials before the first full sign-in, once per issuance on this device', async () => {
    const issued = makeSession({
      operator: { credentialsIssuedBy: OTHER_OPERATOR_ID, credentialsIssuedAt: '2026-11-20T10:00:00.000Z' },
    })
    const { api, user } = renderWithApp('/account', { session: null })
    api.on('POST', '/auth/login', () => {
      api.session = issued
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', emptySessions)
    await signInWithPassword(user)
    expect(
      await screen.findByRole('heading', { name: 'Check who issued your credentials' }),
    ).toBeInTheDocument()
    expect(screen.getByText(new RegExp(OTHER_OPERATOR_ID))).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Account menu for Mika Operator' }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await signInWithPassword(user)
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
  })
})

describe('Sign-in: name of the issuer (SEC-07)', () => {
  const issuedByName = {
    credentialsIssuedBy: OTHER_OPERATOR_ID,
    credentialsIssuedByName: 'Rin Owner',
    credentialsIssuedAt: '2026-11-20T10:00:00.000Z',
  }
  const issuerLine = `Rin Owner (${OTHER_OPERATOR_ID})`

  it('names the issuer in the issuer step before the first full sign-in', async () => {
    const { api, user } = renderWithApp('/account', { session: null })
    api.on('POST', '/auth/login', () => {
      api.session = makeSession({ operator: issuedByName })
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', emptySessions)
    await signInWithPassword(user)
    expect(
      await screen.findByRole('heading', { name: 'Check who issued your credentials' }),
    ).toBeInTheDocument()
    expect(screen.getByText(new RegExp(`issued by Rin Owner \\(${OTHER_OPERATOR_ID}\\)`))).toBeInTheDocument()
  })

  it('names the issuer during verification and forced enrollment', async () => {
    const verification = renderWithApp('/account', {
      session: makeSession({ state: 'pending_mfa', operator: issuedByName }),
    })
    expect(screen.getByText((text) => text.includes(issuerLine))).toBeInTheDocument()
    verification.unmount()

    renderWithApp('/account', {
      session: makeSession({
        state: 'pending_enrollment',
        operator: { ...issuedByName, mfaEnrolled: false },
      }),
    })
    expect(screen.getByText((text) => text.includes(issuerLine))).toBeInTheDocument()
  })

  it('falls back to the issuer id when the session carries no name', () => {
    renderWithApp('/account', {
      session: makeSession({
        state: 'pending_mfa',
        operator: { credentialsIssuedBy: OTHER_OPERATOR_ID, credentialsIssuedAt: '2026-11-20T10:00:00.000Z' },
      }),
    })
    expect(screen.getByText((text) => text.includes(`issued by ${OTHER_OPERATOR_ID} at`))).toBeInTheDocument()
  })
})

describe('Sign-in: second-factor step', () => {
  it('verifies the authenticator code and continues into the console', async () => {
    const { api, user } = renderWithApp('/account', { session: 'pending_mfa' })
    api.on('POST', '/auth/mfa/verify', () => {
      api.session = makeSession()
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', emptySessions)
    await user.type(screen.getByLabelText(/Code from the authenticator app/), ' 123456 ')
    await user.click(screen.getByRole('button', { name: 'Verify' }))
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/mfa/verify')[0]?.body).toEqual({ code: '123456' })
  })

  it('says a wrong code is wrong while the pending session is still alive', async () => {
    const { api, user } = renderWithApp('/account', { session: 'pending_mfa' })
    api.on('POST', '/auth/mfa/verify', apiError(401, 'unauthenticated'))
    await user.type(screen.getByLabelText(/Code from the authenticator app/), '000000')
    await user.click(screen.getByRole('button', { name: 'Verify' }))
    expect(await screen.findByText(/The code is not correct/)).toBeInTheDocument()
    expect(screen.getByLabelText(/Code from the authenticator app/)).toHaveValue('')
    expect(api.requestsTo('GET', '/auth/session').length).toBeGreaterThan(0)
  })

  it('accepts a recovery code instead', async () => {
    const { api, user } = renderWithApp('/account', { session: 'pending_mfa' })
    api.on('POST', '/auth/mfa/verify', () => {
      api.session = makeSession()
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', emptySessions)
    await user.click(screen.getByRole('button', { name: 'Use a recovery code instead' }))
    await user.type(screen.getByLabelText(/Recovery code/), 'ABCD-EFGH-JKLM-NPQR')
    await user.click(screen.getByRole('button', { name: 'Verify' }))
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/mfa/verify')[0]?.body).toEqual({ code: 'ABCD-EFGH-JKLM-NPQR' })
  })

  it('ends the attempt when the server revoked the pending session after too many wrong codes', async () => {
    const { api, user } = renderWithApp('/account', { session: 'pending_mfa' })
    api.on('POST', '/auth/mfa/verify', () => {
      api.session = null
      return apiError(401, 'unauthenticated')
    })
    await user.type(screen.getByLabelText(/Code from the authenticator app/), '000000')
    await user.click(screen.getByRole('button', { name: 'Verify' }))
    expect(await screen.findByText(/Your sign-in has ended/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sign in again' }))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
  })

  it('shows a throttled verification with the waiting time', async () => {
    const { api, user } = renderWithApp('/account', { session: 'pending_mfa' })
    api.on('POST', '/auth/mfa/verify', apiError(429, 'rate_limited', { headers: { 'Retry-After': '900' } }))
    await user.type(screen.getByLabelText(/Code from the authenticator app/), '123456')
    await user.click(screen.getByRole('button', { name: 'Verify' }))
    expect(await screen.findByText('Too many requests. Try again in 900 seconds.')).toBeInTheDocument()
  })

  it('shows the issuer of reset credentials during verification and offers sign-out', async () => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({
        state: 'pending_mfa',
        operator: { credentialsIssuedBy: OTHER_OPERATOR_ID, credentialsIssuedAt: '2026-11-20T10:00:00.000Z' },
      }),
    })
    expect(screen.getByText(/Your credentials were issued by another operator/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('You have signed out.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/logout')).toHaveLength(1)
  })
})

describe('Sign-in: forced enrollment', () => {
  it('enrolls with the QR code and the manual key, then shows the recovery codes once', async () => {
    const { api, user, runtime } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_enrollment', operator: { mfaEnrolled: false } }),
    })
    api.on('POST', '/auth/mfa/enroll', json({ secret: TOTP_SECRET, otpauthUri: OTPAUTH_URI }))
    api.once('POST', '/auth/mfa/confirm', apiError(401, 'unauthenticated'))
    api.on('POST', '/auth/mfa/confirm', () => {
      api.session = makeSession()
      return json({ state: 'full', recoveryCodes: RECOVERY_CODES })
    })
    api.on('GET', '/auth/sessions', emptySessions)

    expect(screen.getByText(/requires a second factor/)).toBeInTheDocument()
    expect(document.querySelector('[data-step="current"]')).toHaveTextContent('Scan with the app')
    await user.click(screen.getByRole('button', { name: 'Show the setup code' }))
    const qr = await screen.findByRole('img', { name: 'Setup code for the authenticator app' })
    expect(qr.tagName.toLowerCase()).toBe('svg')
    expect(qr.parentElement).toHaveClass('bg-white', 'p-3', 'rounded-lg')
    expect(screen.getByLabelText('Key for manual entry')).toHaveValue(TOTP_SECRET)
    expect(api.requestsTo('POST', '/auth/mfa/enroll')[0]?.body).toBeUndefined()

    await user.type(screen.getByLabelText(/Code shown by the app/), '111111')
    expect(document.querySelector('[data-step="current"]')).toHaveTextContent('Enter the code')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText(/The code is not correct/)).toBeInTheDocument()

    await user.type(screen.getByLabelText(/Code shown by the app/), '222222')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    const codes = await screen.findByRole('list', { name: 'Recovery codes' })
    expect(document.querySelector('[data-step="current"]')).toHaveTextContent('Store the recovery codes')
    expect(within(codes).getAllByRole('listitem')).toHaveLength(10)
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument()
    const proceed = screen.getByRole('button', { name: 'Continue' })
    expect(proceed).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: /I have stored the recovery codes/ }))
    await user.click(proceed)
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(RECOVERY_CODES[0])
    expectCachesFree(runtime.queryClient, [TOTP_SECRET, ...RECOVERY_CODES])
  })

  it('shows a failure to start the enrollment', async () => {
    const { api, user } = renderWithApp('/account', { session: 'pending_enrollment' })
    api.on('POST', '/auth/mfa/enroll', apiError(503, 'unavailable'))
    await user.click(screen.getByRole('button', { name: 'Show the setup code' }))
    expect(await screen.findByText('The service is temporarily unavailable.')).toBeInTheDocument()
  })
})

describe('Sign-in: credential links', () => {
  it('redeems an invitation, removes the token from the address and continues into enrollment', async () => {
    const { api, user, router } = renderWithApp(`/redeem?token=${VALID_TOKEN}`, { session: null })
    api.on(
      'POST',
      '/auth/token/inspect',
      json({ kind: 'invitation', email: 'new@example.com', expiresAt: inFuture(3_600_000) }),
    )
    api.on('POST', '/auth/token/redeem', json({ email: 'new@example.com' }))
    api.on('POST', '/auth/login', () => {
      api.session = makeSession({
        state: 'pending_enrollment',
        operator: { email: 'new@example.com', mfaEnrolled: false, credentialsIssuedBy: OTHER_OPERATOR_ID },
      })
      return json({ state: 'pending_enrollment' })
    })

    expect(await screen.findByRole('heading', { name: 'Accept your invitation' })).toBeInTheDocument()
    expect(router.state.location.search).toBe('')
    expect(api.requestsTo('POST', '/auth/token/inspect')[0]?.body).toEqual({ token: VALID_TOKEN })

    await user.type(screen.getByLabelText(/^New password/), 'short')
    expect(screen.getByText('Use at least 12 characters.')).toBeInTheDocument()
    await user.clear(screen.getByLabelText(/^New password/))
    await user.type(screen.getByLabelText(/^New password/), 'my ayumi secret')
    expect(screen.getByText(/must not contain "ayumi"/)).toBeInTheDocument()
    await user.clear(screen.getByLabelText(/^New password/))
    await user.type(screen.getByLabelText(/^New password/), 'blue river stone 42')
    await user.type(screen.getByLabelText(/Repeat the new password/), 'blue river stone 4')
    expect(screen.getByText('The two passwords are not the same.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Set password' })).toBeDisabled()
    await user.type(screen.getByLabelText(/Repeat the new password/), '2')
    await user.type(screen.getByLabelText(/Display name/), 'New Person')
    await user.click(screen.getByRole('button', { name: 'Set password' }))

    expect(await screen.findByText('Your password is set. Sign in to continue.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/token/redeem')[0]?.body).toEqual({
      token: VALID_TOKEN,
      password: 'blue river stone 42',
      displayName: 'New Person',
    })
    expect(screen.getByLabelText(/E-mail address/)).toHaveValue('new@example.com')
    await user.type(screen.getByLabelText(/^Password/), 'blue river stone 42')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('button', { name: 'Show the setup code' })).toBeInTheDocument()
    expect(screen.getByText(/Your credentials were issued by another operator/)).toBeInTheDocument()
  })

  it('names the consequences of a reset link', async () => {
    const { api } = renderWithApp(`/redeem?token=${VALID_TOKEN}`, { session: null })
    api.on(
      'POST',
      '/auth/token/inspect',
      json({ kind: 'reset', email: 'aiko@example.com', expiresAt: inFuture(3_600_000) }),
    )
    expect(await screen.findByRole('heading', { name: 'Set a new password' })).toBeInTheDocument()
    expect(screen.getByText(/also removes your second factor/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/Display name/)).not.toBeInTheDocument()
  })

  it('refuses an expired or used link reported by the server', async () => {
    const { api, user } = renderWithApp(`/redeem?token=${VALID_TOKEN}`, { session: null })
    api.on('POST', '/auth/token/inspect', apiError(404, 'not_found'))
    expect(await screen.findByText(/This link is not valid/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back to sign-in' }))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
  })

  it('refuses a link whose expiry has passed', async () => {
    const { api } = renderWithApp(`/redeem?token=${VALID_TOKEN}`, { session: null })
    api.on(
      'POST',
      '/auth/token/inspect',
      json({ kind: 'invitation', email: 'new@example.com', expiresAt: '2020-01-01T00:00:00.000Z' }),
    )
    expect(await screen.findByText(/This link is not valid/)).toBeInTheDocument()
  })

  it('refuses a malformed token without sending it anywhere', async () => {
    const { api } = renderWithApp('/redeem?token=abc', { session: null })
    expect(await screen.findByText(/This link is not valid/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/token/inspect')).toHaveLength(0)
  })

  it('reports a link that the server refuses at redemption', async () => {
    const { api, user } = renderWithApp(`/redeem?token=${VALID_TOKEN}`, { session: null })
    api.on(
      'POST',
      '/auth/token/inspect',
      json({ kind: 'reset', email: 'aiko@example.com', expiresAt: inFuture(3_600_000) }),
    )
    api.on('POST', '/auth/token/redeem', apiError(400, 'validation_failed'))
    await screen.findByRole('heading', { name: 'Set a new password' })
    await user.type(screen.getByLabelText(/^New password/), 'blue river stone 42')
    await user.type(screen.getByLabelText(/Repeat the new password/), 'blue river stone 42')
    await user.click(screen.getByRole('button', { name: 'Set password' }))
    expect(await screen.findByText(/This link is not valid/)).toBeInTheDocument()
  })

  it('asks a signed-in operator to sign out before using a link', async () => {
    const { api, user } = renderWithApp(`/redeem?token=${VALID_TOKEN}`)
    api.on(
      'POST',
      '/auth/token/inspect',
      json({ kind: 'invitation', email: 'new@example.com', expiresAt: inFuture(3_600_000) }),
    )
    expect(await screen.findByText(/You are signed in as operator@example.com/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/token/inspect')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Sign out and continue' }))
    expect(await screen.findByRole('heading', { name: 'Accept your invitation' })).toBeInTheDocument()
  })

  it('keeps the signed-in operator on the link screen when signing out fails (SEC-04)', async () => {
    const { api, user } = renderWithApp(`/redeem?token=${VALID_TOKEN}`)
    api.once('POST', '/auth/logout', apiError(503, 'unavailable'))
    expect(await screen.findByText(/You are signed in as operator@example.com/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sign out and continue' }))
    expect(await screen.findByText(/Signing out failed, so you are still signed in/)).toBeInTheDocument()
    expect(screen.getByText(/You are signed in as operator@example.com/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Accept your invitation' })).not.toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/token/inspect')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Sign out and continue' })).toBeEnabled()
  })
})

describe('Sign-in in Japanese', () => {
  it('labels the steps in Japanese', async () => {
    const { api, user } = renderWithApp('/account', { session: 'pending_mfa', language: 'ja' })
    api.on('POST', '/auth/mfa/verify', apiError(401, 'unauthenticated'))
    expect(screen.getByRole('heading', { name: '2 段階認証' })).toBeInTheDocument()
    await user.type(screen.getByLabelText(/認証アプリのコード/), '000000')
    await user.click(screen.getByRole('button', { name: '確認' }))
    await waitFor(() => {
      expect(screen.getByText(/コードが正しくありません/)).toBeInTheDocument()
    })
  })
})

describe('Sign-in: single sign-on (SEC-27, SEC-28)', () => {
  const STATE = 's'.repeat(43)

  afterEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('offers the company account only while single sign-on is on', async () => {
    renderWithApp('/account', { session: null })
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Sign in with your company account' }),
    ).not.toBeInTheDocument()
  })

  it('moves the browser to the authorization address that the API returns', async () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => undefined)
    const { api, user, container } = renderWithApp('/account', {
      session: null,
      meta: { singleSignOn: 'on' },
    })
    const authorizationUrl = 'https://id.example.com/authorize?state=abc'
    api.on('POST', '/auth/sso/start', json({ authorizationUrl }))
    expectAllControlsLabelled(container)
    expect(
      screen.getByText('Your browser goes to your company’s sign-in page and comes back here afterwards.'),
    ).toBeInTheDocument()
    expect(screen.getByLabelText(/E-mail address/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sign in with your company account' }))
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith(authorizationUrl)
    })
    expect(api.requestsTo('POST', '/auth/sso/start')).toHaveLength(1)
  })

  it('refuses an authorization address that is not a web address', async () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => undefined)
    const { api, user } = renderWithApp('/account', { session: null, meta: { singleSignOn: 'on' } })
    api.on('POST', '/auth/sso/start', json({ authorizationUrl: 'data:text/html,<p>sign in</p>' }))
    await user.click(await screen.findByRole('button', { name: 'Sign in with your company account' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(assign).not.toHaveBeenCalled()
  })

  it('explains that the company sign-in service could not be reached', async () => {
    const { api, user } = renderWithApp('/account', { session: null, meta: { singleSignOn: 'on' } })
    api.on('POST', '/auth/sso/start', apiError(503, 'unavailable'))
    await user.click(await screen.findByRole('button', { name: 'Sign in with your company account' }))
    expect(
      await screen.findByText('Your company’s sign-in service could not be reached. Try again in a moment.'),
    ).toBeInTheDocument()
  })

  it('removes the code from the address, sends it and continues with the returned state', async () => {
    window.history.replaceState(null, '', `/admin/?code=the-code&state=${STATE}`)
    const { api } = renderWithApp('/account', { session: null, meta: { singleSignOn: 'on' } })
    api.on('POST', '/auth/sso/callback', () => {
      expect(window.location.search).toBe('')
      api.session = makeSession()
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', emptySessions)
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/')
    expect(window.location.search).toBe('')
    expect(api.requestsTo('POST', '/auth/sso/callback')[0]?.body).toEqual({ code: 'the-code', state: STATE })
  })

  it('explains a refused callback without saying why', async () => {
    window.history.replaceState(null, '', `/admin/?code=the-code&state=${STATE}`)
    const { api } = renderWithApp('/account', { session: null, meta: { singleSignOn: 'on' } })
    api.on('POST', '/auth/sso/callback', apiError(401, 'unauthenticated'))
    expect(
      await screen.findByText(
        'The sign-in with your company account did not finish, or this e-mail address has no operator account that can be used in this environment. An administrator can check the account.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in with your company account' })).toBeInTheDocument()
  })

  it('explains a cancelled company sign-in without sending anything', async () => {
    window.history.replaceState(null, '', `/admin/?error=access_denied&state=${STATE}`)
    const { api } = renderWithApp('/account', { session: null, meta: { singleSignOn: 'on' } })
    expect(
      await screen.findByText(
        'The sign-in with your company account was cancelled or did not finish. Try again.',
      ),
    ).toBeInTheDocument()
    expect(window.location.search).toBe('')
    expect(api.requestsTo('POST', '/auth/sso/callback')).toHaveLength(0)
  })

  it('hides the password behind a button for the owner being recovered while password sign-in is off', async () => {
    const { api, user } = renderWithApp('/account', {
      session: null,
      meta: { singleSignOn: 'on', passwordSignIn: 'off' },
    })
    expect(
      await screen.findByText('Signing in with a password is turned off in this environment.'),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText(/E-mail address/)).not.toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Sign in with a password (only for the owner being recovered)' }),
    )
    api.on('POST', '/auth/login', () => {
      api.session = makeSession()
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', emptySessions)
    await signInWithPassword(user)
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
  })

  it('shows the single sign-on screen in Japanese with plain words', async () => {
    renderWithApp('/account', {
      session: null,
      language: 'ja',
      meta: { singleSignOn: 'on', passwordSignIn: 'off' },
    })
    expect(await screen.findByRole('button', { name: '会社のアカウントでログイン' })).toBeInTheDocument()
    expect(screen.getByText('この環境では、パスワードでのログインを止めています。')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'パスワードでログイン(復旧するオーナーだけ)' }),
    ).toBeInTheDocument()
  })
})
