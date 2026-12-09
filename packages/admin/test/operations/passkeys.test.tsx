import { base64UrlEncode } from '@ayumi-cx/core'
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError, json, makeSession, noContent, renderWithApp } from '../support/index.js'
import { RECOVERY_CODES, expectCachesFree } from './fixtures.js'

const CHALLENGE = base64UrlEncode(new Uint8Array(32).fill(3))
const USER_HANDLE = base64UrlEncode(new Uint8Array(32).fill(4))
const CREDENTIAL_ID = base64UrlEncode(new Uint8Array(32).fill(5))
const PASSKEY_ID = 'pk_01j9k2m3n4p5q6r7s8t9v0w1x2'
const OTHER_PASSKEY_ID = 'pk_01j9k2m3n4p5q6r7s8t9v0w1x3'
const RECOVERY_CODE = RECOVERY_CODES[0] ?? ''

const CREATION_OPTIONS = {
  publicKey: {
    rp: { id: 'localhost', name: 'Ayumi test' },
    user: { id: USER_HANDLE, name: 'operator@example.com', displayName: 'Mika Operator' },
    challenge: CHALLENGE,
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -8 },
      { type: 'public-key', alg: -257 },
    ],
    timeout: 300_000,
    excludeCredentials: [{ type: 'public-key', id: CREDENTIAL_ID, transports: ['internal'] }],
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    attestation: 'none',
  },
}

const REQUEST_OPTIONS = {
  publicKey: {
    challenge: CHALLENGE,
    timeout: 300_000,
    rpId: 'localhost',
    userVerification: 'preferred',
    allowCredentials: [{ type: 'public-key', id: CREDENTIAL_ID, transports: ['hybrid', 'internal'] }],
  },
}

const LAPTOP = { id: PASSKEY_ID, name: 'Laptop', createdAt: '2026-12-01T00:00:00.000Z', backedUp: true }
const KEY = {
  id: OTHER_PASSKEY_ID,
  name: 'Security key',
  createdAt: '2026-12-02T00:00:00.000Z',
  lastUsedAt: '2026-12-03T00:00:00.000Z',
  backedUp: false,
}

function buffer(length: number, fill: number): ArrayBuffer {
  return new Uint8Array(length).fill(fill).buffer
}

function attestation() {
  return {
    type: 'public-key',
    id: base64UrlEncode(new Uint8Array(32).fill(6)),
    rawId: buffer(32, 6),
    authenticatorAttachment: 'platform',
    response: {
      clientDataJSON: buffer(64, 7),
      attestationObject: buffer(128, 8),
      getTransports: () => ['internal', 'hybrid'],
    },
  }
}

function assertion() {
  return {
    type: 'public-key',
    id: CREDENTIAL_ID,
    rawId: buffer(32, 5),
    authenticatorAttachment: 'cross-platform',
    response: {
      clientDataJSON: buffer(64, 7),
      authenticatorData: buffer(37, 9),
      signature: buffer(70, 10),
      userHandle: buffer(32, 4),
    },
  }
}

const EXPECTED_PROOF = {
  id: CREDENTIAL_ID,
  rawId: CREDENTIAL_ID,
  type: 'public-key',
  authenticatorAttachment: 'cross-platform',
  response: {
    clientDataJSON: base64UrlEncode(new Uint8Array(64).fill(7)),
    authenticatorData: base64UrlEncode(new Uint8Array(37).fill(9)),
    signature: base64UrlEncode(new Uint8Array(70).fill(10)),
    userHandle: USER_HANDLE,
  },
}

function domError(name: string): Error {
  const error = new Error('The prompt ended')
  error.name = name
  return error
}

interface Browser {
  create: ReturnType<typeof vi.fn>
  get: ReturnType<typeof vi.fn>
}

function installPasskeys(): Browser {
  const browser: Browser = {
    create: vi.fn(() => Promise.resolve(attestation())),
    get: vi.fn(() => Promise.resolve(assertion())),
  }
  Object.defineProperty(window, 'PublicKeyCredential', {
    configurable: true,
    value: function PublicKeyCredential() {},
  })
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: browser })
  return browser
}

function removePasskeys() {
  Reflect.deleteProperty(window, 'PublicKeyCredential')
  Reflect.deleteProperty(navigator, 'credentials')
}

function bytesOf(value: unknown): number[] {
  return [...new Uint8Array(value as ArrayBuffer)]
}

let browser: Browser

beforeEach(() => {
  browser = installPasskeys()
})

afterEach(() => {
  removePasskeys()
})

const passkeyOnly = { mfaEnrolled: true, secondFactors: { totp: false, passkeys: 1 } }

describe('Second step with a passkey', () => {
  it('offers the passkey first and completes the sign-in with the browser credential', async () => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_mfa', operator: passkeyOnly }),
    })
    api.on('POST', '/auth/passkeys/authentication-options', json(REQUEST_OPTIONS))
    api.on('POST', '/auth/mfa/verify', () => {
      api.session = makeSession({ operator: passkeyOnly })
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    expect(screen.getByText(/Confirm with a passkey kept on this device/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/Code from the authenticator app/)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Use the authenticator app instead' }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Confirm with a passkey' }))
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
    const call = browser.get.mock.calls[0]?.[0] as { publicKey: PublicKeyCredentialRequestOptions }
    expect(bytesOf(call.publicKey.challenge)).toEqual(new Array(32).fill(3))
    expect(call.publicKey.rpId).toBe('localhost')
    expect(call.publicKey.allowCredentials?.map((item) => bytesOf(item.id))).toEqual([new Array(32).fill(5)])
    expect(call.publicKey.allowCredentials?.[0]?.transports).toEqual(['hybrid', 'internal'])
    expect(api.requestsTo('POST', '/auth/passkeys/authentication-options')[0]?.body).toBeUndefined()
    expect(api.requestsTo('POST', '/auth/mfa/verify')[0]?.body).toEqual({ passkey: EXPECTED_PROOF })
  })

  it('says a closed prompt was closed, sends nothing and lets the operator try again', async () => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_mfa', operator: passkeyOnly }),
    })
    api.on('POST', '/auth/passkeys/authentication-options', json(REQUEST_OPTIONS))
    api.on('POST', '/auth/mfa/verify', () => {
      api.session = makeSession({ operator: passkeyOnly })
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    browser.get.mockRejectedValueOnce(domError('NotAllowedError'))
    await user.click(screen.getByRole('button', { name: 'Confirm with a passkey' }))
    expect(await screen.findByText(/The passkey prompt was closed or timed out/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/mfa/verify')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Confirm with a passkey' }))
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
  })

  it.each([
    ['SecurityError', /cannot use a passkey here/],
    ['UnknownError', /could not complete the passkey prompt/],
  ])('explains a prompt that ended with %s', async (name, message) => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_mfa', operator: passkeyOnly }),
    })
    api.on('POST', '/auth/passkeys/authentication-options', json(REQUEST_OPTIONS))
    browser.get.mockRejectedValueOnce(domError(name))
    await user.click(screen.getByRole('button', { name: 'Confirm with a passkey' }))
    expect(await screen.findByText(message)).toBeInTheDocument()
  })

  it('says a refused passkey was not accepted while the pending session is alive', async () => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_mfa', operator: passkeyOnly }),
    })
    api.on('POST', '/auth/passkeys/authentication-options', json(REQUEST_OPTIONS))
    api.on('POST', '/auth/mfa/verify', apiError(401, 'unauthenticated'))
    await user.click(screen.getByRole('button', { name: 'Confirm with a passkey' }))
    expect(await screen.findByText(/The passkey was not accepted/)).toBeInTheDocument()
  })

  it('asks to sign in again when the pending session ended', async () => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_mfa', operator: passkeyOnly }),
    })
    api.on('POST', '/auth/passkeys/authentication-options', () => {
      api.session = null
      return apiError(401, 'unauthenticated')
    })
    await user.click(screen.getByRole('button', { name: 'Confirm with a passkey' }))
    expect(await screen.findByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
    expect(browser.get).not.toHaveBeenCalled()
  })

  it('lets an operator with both factors switch to the authenticator app and to a recovery code', async () => {
    const both = { mfaEnrolled: true, secondFactors: { totp: true, passkeys: 2 } }
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_mfa', operator: both }),
    })
    api.on('POST', '/auth/mfa/verify', () => {
      api.session = makeSession({ operator: both })
      return json({ state: 'full' })
    })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    await user.click(screen.getByRole('button', { name: 'Use the authenticator app instead' }))
    expect(screen.getByRole('button', { name: 'Use a passkey instead' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Use a recovery code instead' })).toBeInTheDocument()
    await user.type(screen.getByLabelText(/Code from the authenticator app/), '123456')
    await user.click(screen.getByRole('button', { name: 'Verify' }))
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/mfa/verify')[0]?.body).toEqual({ code: '123456' })
    expect(browser.get).not.toHaveBeenCalled()
  })

  it('falls back to a recovery code when the browser has no passkey support', async () => {
    removePasskeys()
    renderWithApp('/account', { session: makeSession({ state: 'pending_mfa', operator: passkeyOnly }) })
    expect(screen.getByLabelText(/Recovery code/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm with a passkey' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Use/ })).not.toBeInTheDocument()
  })
})

const notEnrolled = { mfaEnrolled: false, secondFactors: { totp: false, passkeys: 0 } }

describe('Enrollment with a passkey', () => {
  it('registers a passkey with the default name, then shows the recovery codes once', async () => {
    const { api, user, runtime } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_enrollment', operator: notEnrolled }),
    })
    api.on('POST', '/auth/passkeys/registration-options', json(CREATION_OPTIONS))
    api.on('POST', '/auth/passkeys', () => {
      api.session = makeSession({ operator: passkeyOnly })
      return json({ state: 'full', passkey: LAPTOP, recoveryCodes: RECOVERY_CODES })
    })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    expect(screen.getByText(/Register a passkey or set up an authenticator app/)).toBeInTheDocument()
    expect(screen.getByLabelText(/Name of the passkey/)).toHaveValue('Passkey 1')
    await user.click(screen.getByRole('button', { name: 'Register a passkey' }))
    const codes = await screen.findByRole('list', { name: 'Recovery codes' })
    expect(within(codes).getAllByRole('listitem')).toHaveLength(10)
    const call = browser.create.mock.calls[0]?.[0] as { publicKey: PublicKeyCredentialCreationOptions }
    expect(bytesOf(call.publicKey.user.id)).toEqual(new Array(32).fill(4))
    expect(bytesOf(call.publicKey.challenge)).toEqual(new Array(32).fill(3))
    expect(call.publicKey.rp).toEqual({ id: 'localhost', name: 'Ayumi test' })
    expect(call.publicKey.pubKeyCredParams.map((item) => item.alg)).toEqual([-7, -8, -257])
    expect(call.publicKey.excludeCredentials?.map((item) => bytesOf(item.id))).toEqual([
      new Array(32).fill(5),
    ])
    expect(call.publicKey.attestation).toBe('none')
    expect(api.requestsTo('POST', '/auth/passkeys')[0]?.body).toEqual({
      name: 'Passkey 1',
      credential: {
        id: base64UrlEncode(new Uint8Array(32).fill(6)),
        rawId: base64UrlEncode(new Uint8Array(32).fill(6)),
        type: 'public-key',
        authenticatorAttachment: 'platform',
        response: {
          clientDataJSON: base64UrlEncode(new Uint8Array(64).fill(7)),
          attestationObject: base64UrlEncode(new Uint8Array(128).fill(8)),
          transports: ['internal', 'hybrid'],
        },
      },
    })
    await user.click(screen.getByRole('checkbox', { name: /I have stored the recovery codes/ }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeInTheDocument()
    expectCachesFree(runtime.queryClient, RECOVERY_CODES)
  })

  it('needs a name, trims it and sends nothing without one', async () => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_enrollment', operator: notEnrolled }),
    })
    api.on('POST', '/auth/passkeys/registration-options', json(CREATION_OPTIONS))
    api.on('POST', '/auth/passkeys', json({ state: 'full', passkey: LAPTOP, recoveryCodes: RECOVERY_CODES }))
    const name = screen.getByLabelText(/Name of the passkey/)
    await user.clear(name)
    await user.type(name, '   ')
    await user.click(screen.getByRole('button', { name: 'Register a passkey' }))
    expect(screen.getByText('Enter a name for the passkey.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/passkeys/registration-options')).toHaveLength(0)
    await user.clear(name)
    await user.type(name, '  Work laptop  ')
    await user.click(screen.getByRole('button', { name: 'Register a passkey' }))
    await screen.findByRole('list', { name: 'Recovery codes' })
    expect(api.requestsTo('POST', '/auth/passkeys')[0]?.body).toMatchObject({ name: 'Work laptop' })
  })

  it('says an authenticator that already holds a passkey cannot be used again', async () => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_enrollment', operator: notEnrolled }),
    })
    api.on('POST', '/auth/passkeys/registration-options', json(CREATION_OPTIONS))
    browser.create.mockRejectedValueOnce(domError('InvalidStateError'))
    await user.click(screen.getByRole('button', { name: 'Register a passkey' }))
    expect(await screen.findByText(/already keeps a passkey for your account/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/passkeys')).toHaveLength(0)
  })

  it('says a registration the server refused was not accepted', async () => {
    const { api, user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_enrollment', operator: notEnrolled }),
    })
    api.on('POST', '/auth/passkeys/registration-options', json(CREATION_OPTIONS))
    api.on('POST', '/auth/passkeys', apiError(400, 'validation_failed'))
    await user.click(screen.getByRole('button', { name: 'Register a passkey' }))
    expect(await screen.findByText(/The passkey was not accepted/)).toBeInTheDocument()
  })

  it('switches to the authenticator app and back', async () => {
    const { user } = renderWithApp('/account', {
      session: makeSession({ state: 'pending_enrollment', operator: notEnrolled }),
    })
    await user.click(screen.getByRole('button', { name: 'Set up an authenticator app instead' }))
    expect(screen.getByRole('button', { name: 'Show the setup code' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Register a passkey instead' }))
    expect(screen.getByLabelText(/Name of the passkey/)).toBeInTheDocument()
  })

  it('offers only the authenticator app when the browser has no passkey support', () => {
    removePasskeys()
    renderWithApp('/account', {
      session: makeSession({ state: 'pending_enrollment', operator: notEnrolled }),
    })
    expect(screen.getByRole('button', { name: 'Show the setup code' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /passkey/i })).not.toBeInTheDocument()
  })
})

describe('Account: passkeys', () => {
  const both = { mfaEnrolled: true, secondFactors: { totp: true, passkeys: 2 } }

  it('lists the passkeys with their sync state and last use', async () => {
    const { api } = renderWithApp('/account', { session: makeSession({ operator: both }) })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    api.on('GET', '/auth/passkeys', json({ items: [LAPTOP, KEY] }))
    const table = await screen.findByRole('table', { name: 'Passkeys' })
    expect(within(table).getByText('Laptop')).toBeInTheDocument()
    expect(within(table).getByText('Synced to other devices')).toBeInTheDocument()
    expect(within(table).getByText('Not used yet')).toBeInTheDocument()
    expect(within(table).getAllByRole('button', { name: /Delete passkey/ })).toHaveLength(2)
  })

  it('adds a passkey after the consequence, then refreshes the session and the list', async () => {
    const { api, user } = renderWithApp('/account', { session: makeSession({ operator: both }) })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    api.on('GET', '/auth/passkeys', json({ items: [LAPTOP, KEY] }))
    api.on('POST', '/auth/passkeys/registration-options', json(CREATION_OPTIONS))
    api.on('POST', '/auth/passkeys', () => {
      api.session = makeSession({ operator: { ...both, secondFactors: { totp: true, passkeys: 3 } } })
      return json({
        state: 'full',
        passkey: { ...LAPTOP, id: 'pk_01j9k2m3n4p5q6r7s8t9v0w1x4', name: 'Passkey 3' },
      })
    })
    await user.click(await screen.findByRole('button', { name: 'Add a passkey' }))
    expect(screen.getByText('Adding a passkey signs out your other sessions.')).toBeInTheDocument()
    expect(screen.getByLabelText(/Name of the passkey/)).toHaveValue('Passkey 3')
    await user.click(screen.getByRole('button', { name: 'Register a passkey' }))
    expect(await screen.findByText(/The passkey was added/)).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Recovery codes' })).not.toBeInTheDocument()
    expect(api.requestsTo('GET', '/auth/passkeys').length).toBeGreaterThan(1)
  })

  it('shows the limit when the server refuses an eleventh passkey', async () => {
    const { api, user } = renderWithApp('/account', { session: makeSession({ operator: both }) })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    api.on('POST', '/auth/passkeys/registration-options', apiError(409, 'limit_exceeded'))
    await user.click(await screen.findByRole('button', { name: 'Add a passkey' }))
    await user.click(screen.getByRole('button', { name: 'Register a passkey' }))
    expect(await screen.findByText(/the most allowed/)).toBeInTheDocument()
    expect(browser.create).not.toHaveBeenCalled()
  })

  it('hides adding at ten passkeys', async () => {
    const { api } = renderWithApp('/account', {
      session: makeSession({ operator: { ...both, secondFactors: { totp: true, passkeys: 10 } } }),
    })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    await screen.findByRole('table', { name: 'Passkeys' })
    expect(screen.queryByRole('button', { name: 'Add a passkey' })).not.toBeInTheDocument()
  })

  it('deletes a passkey after a confirmation', async () => {
    const { api, user } = renderWithApp('/account', { session: makeSession({ operator: both }) })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    api.on('GET', '/auth/passkeys', json({ items: [LAPTOP, KEY] }))
    api.on('DELETE', '/auth/passkeys/:id', noContent())
    const table = await screen.findByRole('table', { name: 'Passkeys' })
    await user.click(within(table).getByRole('button', { name: 'Delete passkey — Security key' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete passkey' })
    expect(within(dialog).getByText(/can no longer confirm your sign-in/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Delete passkey' }))
    expect(await screen.findByText(/The passkey was deleted/)).toBeInTheDocument()
    expect(api.requestsTo('DELETE', '/auth/passkeys/:id')[0]?.path).toContain(OTHER_PASSKEY_ID)
  })

  it('keeps the last required passkey and says why', async () => {
    const { api } = renderWithApp('/account', { session: makeSession({ operator: passkeyOnly }) })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    api.on('GET', '/auth/passkeys', json({ items: [LAPTOP] }))
    const table = await screen.findByRole('table', { name: 'Passkeys' })
    expect(within(table).queryByRole('button', { name: /Delete passkey/ })).not.toBeInTheDocument()
    expect(screen.getByText(/only second factor, and this environment requires one/)).toBeInTheDocument()
    expect(screen.getByText(/No authenticator app is set up/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Set up authenticator app' })).toBeInTheDocument()
  })

  it('removes the authenticator app while passkeys remain', async () => {
    const { api, user } = renderWithApp('/account', { session: makeSession({ operator: both }) })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    api.on('DELETE', '/auth/mfa/totp', () => {
      api.session = makeSession({ operator: { ...both, secondFactors: { totp: false, passkeys: 2 } } })
      return noContent()
    })
    await user.click(screen.getByRole('button', { name: 'Remove authenticator app' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove authenticator app' })
    expect(within(dialog).getByText(/passkeys and recovery codes keep working/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText(/The authenticator app was removed/)).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Remove authenticator app' })).not.toBeInTheDocument()
    })
  })

  it('does not offer removing the authenticator app when it is the only factor', () => {
    renderWithApp('/account').api.on('GET', '/auth/sessions', json({ items: [] }))
    expect(screen.queryByRole('button', { name: 'Remove authenticator app' })).not.toBeInTheDocument()
  })
})

describe('Re-authentication with a passkey', () => {
  it('confirms with the password and a passkey, then retries the action', async () => {
    const { api, user } = renderWithApp('/account', { session: makeSession({ operator: passkeyOnly }) })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    api.once('POST', '/auth/password', apiError(403, 'reauth_required'))
    api.on('POST', '/auth/password', noContent())
    api.on('POST', '/auth/passkeys/authentication-options', json(REQUEST_OPTIONS))
    api.on('POST', '/auth/reauth', json({ reauthUntil: new Date(Date.now() + 600_000).toISOString() }))
    await user.type(screen.getByLabelText(/^New password/), 'quiet lantern 2026')
    await user.type(screen.getByLabelText(/Repeat the new password/), 'quiet lantern 2026')
    await user.click(screen.getByRole('button', { name: 'Change password' }))
    const prompt = await screen.findByRole('dialog', { name: 'Confirm it is you' })
    expect(within(prompt).queryByLabelText(/Code from your authenticator app/)).not.toBeInTheDocument()
    await user.type(within(prompt).getByLabelText(/^Password/), 'current password value')
    await user.click(within(prompt).getByRole('button', { name: 'Confirm with a passkey' }))
    expect(await screen.findByText(/Password changed/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/reauth')[0]?.body).toEqual({
      password: 'current password value',
      passkey: EXPECTED_PROOF,
    })
  })

  it('says a refused passkey or a closed prompt plainly and offers a code instead', async () => {
    const { api, user } = renderWithApp('/account', { session: makeSession({ operator: passkeyOnly }) })
    api.on('GET', '/auth/sessions', json({ items: [] }))
    api.once('POST', '/auth/password', apiError(403, 'reauth_required'))
    api.on('POST', '/auth/password', noContent())
    api.on('POST', '/auth/passkeys/authentication-options', json(REQUEST_OPTIONS))
    api.once('POST', '/auth/reauth', apiError(401, 'unauthenticated'))
    api.on('POST', '/auth/reauth', json({ reauthUntil: new Date(Date.now() + 600_000).toISOString() }))
    await user.type(screen.getByLabelText(/^New password/), 'quiet lantern 2026')
    await user.type(screen.getByLabelText(/Repeat the new password/), 'quiet lantern 2026')
    await user.click(screen.getByRole('button', { name: 'Change password' }))
    const prompt = await screen.findByRole('dialog', { name: 'Confirm it is you' })
    await user.type(within(prompt).getByLabelText(/^Password/), 'wrong password value')
    await user.click(within(prompt).getByRole('button', { name: 'Confirm with a passkey' }))
    expect(await within(prompt).findByText('The password or passkey was not accepted.')).toBeInTheDocument()
    browser.get.mockRejectedValueOnce(domError('NotAllowedError'))
    await user.type(within(prompt).getByLabelText(/^Password/), 'current password value')
    await user.click(within(prompt).getByRole('button', { name: 'Confirm with a passkey' }))
    expect(await within(prompt).findByText(/prompt was closed or timed out/)).toBeInTheDocument()
    await user.click(within(prompt).getByRole('button', { name: 'Use a code instead' }))
    await user.type(within(prompt).getByLabelText(/^Password/), 'current password value')
    await user.type(within(prompt).getByLabelText(/Code from your authenticator app/), RECOVERY_CODE)
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText(/Password changed/)).toBeInTheDocument()
    expect(api.requestsTo('POST', '/auth/reauth').at(-1)?.body).toEqual({
      password: 'current password value',
      code: RECOVERY_CODE,
    })
  })
})
