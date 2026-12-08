import {
  AES_GCM_NONCE_BYTES,
  aesGcmOpen,
  aesGcmSeal,
  base64UrlDecode,
  base64UrlEncode,
  openHandle,
  sealHandle,
  utf8Encode,
} from '@ayumi-cx/core'
import { validationFailed } from '../../kernel/http/errors.js'
import type { ModuleDeps } from '../deps.js'

const HANDLE_NONCE_BYTES = 12
const BINDING_SEPARATOR = '~'
const BINDING_LABEL = 'ayumi:profile-handle-binding:v2'

function bindingContext(sessionId: string, sealed: string): Uint8Array {
  return utf8Encode(`${BINDING_LABEL}\n${sessionId}\n${sealed}`)
}

// The binding is an empty AES-GCM message under K_handle whose tag covers session and handle, so the
// handle key serves only profile handles (§16.7).
async function bind(deps: ModuleDeps, sessionId: string, sealed: string): Promise<string> {
  const nonce = deps.random.bytes(AES_GCM_NONCE_BYTES)
  const tag = await aesGcmSeal(
    deps.secrets.keys.handle,
    nonce,
    new Uint8Array(0),
    bindingContext(sessionId, sealed),
  )
  return base64UrlEncode(tag)
}

async function isBound(
  deps: ModuleDeps,
  sessionId: string,
  sealed: string,
  binding: string,
): Promise<boolean> {
  const bytes = base64UrlDecode(binding)
  if (bytes === null) return false
  return (await aesGcmOpen(deps.secrets.keys.handle, bytes, bindingContext(sessionId, sealed))) !== null
}

export async function issueHandle(deps: ModuleDeps, profileId: string, sessionId: string): Promise<string> {
  const sealed = await sealHandle(
    deps.secrets.keys.handle,
    profileId,
    deps.clock.now(),
    deps.random.bytes(HANDLE_NONCE_BYTES),
  )
  const binding = await bind(deps, sessionId, sealed)
  return `${sealed}${BINDING_SEPARATOR}${binding}`
}

// The handle is bound to the session that looked the profile up, so a copied handle is useless elsewhere.
export async function resolveHandle(deps: ModuleDeps, handle: string, sessionId: string): Promise<string> {
  const invalid = validationFailed('handle', 'is not a valid profile handle')
  const separator = handle.lastIndexOf(BINDING_SEPARATOR)
  if (separator <= 0) throw invalid
  const sealed = handle.slice(0, separator)
  const binding = handle.slice(separator + 1)
  if (!(await isBound(deps, sessionId, sealed, binding))) throw invalid
  const opened = await openHandle(deps.secrets.keys.handle, sealed, deps.clock.now())
  if (!opened.ok) throw invalid
  return opened.profileId
}
