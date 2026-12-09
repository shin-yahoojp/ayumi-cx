import {
  base64UrlDecode,
  base64UrlEncode,
  passkeyCreationOptionsResponseSchema,
  passkeyRegistrationRequestSchema,
  passkeyRegistrationResponseSchema,
  passkeyRequestOptionsResponseSchema,
  passkeysResponseSchema,
  type AuthenticationResponseJSON,
  type PasskeyCreationOptions,
  type PasskeyRegistrationResponse,
  type PasskeyRequestOptions,
  type PasskeysResponse,
  type RegistrationResponseJSON,
} from '@ayumi-cx/core'
import type { ApiClient, CallOptions } from './client.js'
import { apiPath } from './paths.js'

export type PasskeyPromptReason = 'cancelled' | 'already_registered' | 'unsupported' | 'failed'

export class PasskeyPromptError extends Error {
  readonly reason: PasskeyPromptReason

  constructor(reason: PasskeyPromptReason) {
    super(`The passkey prompt ended: ${reason}`)
    this.name = 'PasskeyPromptError'
    this.reason = reason
  }
}

export function passkeysAvailable(): boolean {
  return typeof window !== 'undefined' && 'PublicKeyCredential' in window && 'credentials' in navigator
}

function bufferOf(text: string): ArrayBuffer {
  const bytes = base64UrlDecode(text)
  if (bytes === null) throw new PasskeyPromptError('failed')
  return new Uint8Array(bytes).buffer
}

function textOf(buffer: ArrayBuffer): string {
  return base64UrlEncode(new Uint8Array(buffer))
}

interface Descriptor {
  readonly type: 'public-key'
  readonly id: string
  readonly transports?: readonly string[] | undefined
}

function descriptor(item: Descriptor): PublicKeyCredentialDescriptor {
  return {
    type: 'public-key',
    id: bufferOf(item.id),
    ...(item.transports ? { transports: [...item.transports] as AuthenticatorTransport[] } : {}),
  }
}

function creationOptions(options: PasskeyCreationOptions): PublicKeyCredentialCreationOptions {
  return {
    rp: { ...options.rp },
    user: { id: bufferOf(options.user.id), name: options.user.name, displayName: options.user.displayName },
    challenge: bufferOf(options.challenge),
    pubKeyCredParams: options.pubKeyCredParams.map((parameter) => ({ ...parameter })),
    timeout: options.timeout,
    excludeCredentials: options.excludeCredentials.map(descriptor),
    authenticatorSelection: { ...options.authenticatorSelection },
    attestation: options.attestation,
  }
}

function requestOptions(options: PasskeyRequestOptions): PublicKeyCredentialRequestOptions {
  return {
    challenge: bufferOf(options.challenge),
    timeout: options.timeout,
    rpId: options.rpId,
    userVerification: options.userVerification,
    allowCredentials: options.allowCredentials.map(descriptor),
  }
}

function promptReason(error: unknown): PasskeyPromptReason {
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : null
  if (name === 'NotAllowedError' || name === 'AbortError') return 'cancelled'
  if (name === 'InvalidStateError') return 'already_registered'
  if (name === 'NotSupportedError' || name === 'SecurityError') return 'unsupported'
  return 'failed'
}

function isPublicKeyCredential(credential: Credential | null): credential is PublicKeyCredential {
  return (
    credential !== null &&
    credential.type === 'public-key' &&
    'rawId' in credential &&
    'response' in credential
  )
}

async function prompt(run: () => Promise<Credential | null>): Promise<PublicKeyCredential> {
  if (!passkeysAvailable()) throw new PasskeyPromptError('unsupported')
  let credential: Credential | null
  try {
    credential = await run()
  } catch (error) {
    throw new PasskeyPromptError(promptReason(error))
  }
  if (!isPublicKeyCredential(credential)) throw new PasskeyPromptError('failed')
  return credential
}

function attachment(
  credential: PublicKeyCredential,
): Pick<RegistrationResponseJSON, 'authenticatorAttachment'> {
  const value = credential.authenticatorAttachment
  return value === 'platform' || value === 'cross-platform' ? { authenticatorAttachment: value } : {}
}

function isAttestation(response: AuthenticatorResponse): response is AuthenticatorAttestationResponse {
  return 'attestationObject' in response
}

function isAssertion(response: AuthenticatorResponse): response is AuthenticatorAssertionResponse {
  return 'signature' in response && 'authenticatorData' in response
}

function registrationJson(credential: PublicKeyCredential): RegistrationResponseJSON {
  const { response } = credential
  if (!isAttestation(response)) throw new PasskeyPromptError('failed')
  const id = textOf(credential.rawId)
  return {
    id,
    rawId: id,
    type: 'public-key',
    response: {
      clientDataJSON: textOf(response.clientDataJSON),
      attestationObject: textOf(response.attestationObject),
      transports: response.getTransports(),
    },
    ...attachment(credential),
  }
}

function authenticationJson(credential: PublicKeyCredential): AuthenticationResponseJSON {
  const { response } = credential
  if (!isAssertion(response)) throw new PasskeyPromptError('failed')
  const id = textOf(credential.rawId)
  const handle = response.userHandle
  return {
    id,
    rawId: id,
    type: 'public-key',
    response: {
      clientDataJSON: textOf(response.clientDataJSON),
      authenticatorData: textOf(response.authenticatorData),
      signature: textOf(response.signature),
      ...(handle !== null && handle.byteLength > 0 ? { userHandle: textOf(handle) } : {}),
    },
    ...attachment(credential),
  }
}

export async function registerPasskey(
  client: ApiClient,
  name: string,
  options: CallOptions = {},
): Promise<PasskeyRegistrationResponse> {
  const { publicKey } = await client.post(
    '/auth/passkeys/registration-options',
    undefined,
    passkeyCreationOptionsResponseSchema,
    options,
  )
  const credential = await prompt(() =>
    navigator.credentials.create({ publicKey: creationOptions(publicKey) }),
  )
  return client.post(
    '/auth/passkeys',
    { name, credential: registrationJson(credential) },
    passkeyRegistrationResponseSchema,
    { ...options, bodySchema: passkeyRegistrationRequestSchema },
  )
}

export async function passkeyProof(
  client: ApiClient,
  options: CallOptions = {},
): Promise<AuthenticationResponseJSON> {
  const { publicKey } = await client.post(
    '/auth/passkeys/authentication-options',
    undefined,
    passkeyRequestOptionsResponseSchema,
    options,
  )
  const credential = await prompt(() => navigator.credentials.get({ publicKey: requestOptions(publicKey) }))
  return authenticationJson(credential)
}

export function listPasskeys(client: ApiClient, signal?: AbortSignal): Promise<PasskeysResponse> {
  return client.get('/auth/passkeys', passkeysResponseSchema, signal ? { signal } : {})
}

export function deletePasskey(client: ApiClient, id: string): Promise<void> {
  return client.requestNoContent('DELETE', apiPath`/auth/passkeys/${id}`)
}
