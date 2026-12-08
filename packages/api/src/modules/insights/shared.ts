import {
  AES_GCM_NONCE_BYTES,
  aesGcmOpen,
  aesGcmSeal,
  base64UrlDecode,
  base64UrlEncode,
  formatTimestamp,
  utf8Decode,
  utf8Encode,
} from '@ayumi-cx/core'
import type { Scalar } from '@ayumi-cx/core'
import type { z } from 'zod'
import { getOperator, getRequestId } from '../../kernel/http/context.js'
import type { ApiContext } from '../../kernel/http/context.js'
import { validationFailed } from '../../kernel/http/errors.js'
import { keyedHashHex } from '../../storage/documents.js'
import type { ModuleDeps } from '../deps.js'

export const MAX_CURSOR_UNITS = 1024

export interface AuditSubject {
  readonly action: string
  readonly outcome?: 'success' | 'failure'
  readonly profileId?: string
  readonly details?: Record<string, Scalar>
}

export function nowStamp(deps: ModuleDeps): string {
  return formatTimestamp(deps.clock.now())
}

export async function profileTarget(
  deps: ModuleDeps,
  profileId: string,
): Promise<{ type: string; id: string }> {
  return { type: 'profile', id: await keyedHashHex(deps.secrets.keys.auditTarget, profileId) }
}

export async function audit(deps: ModuleDeps, c: ApiContext, subject: AuditSubject): Promise<void> {
  const principal = getOperator(c)
  await deps.auditLog.append({
    actor: { type: 'operator', id: principal.operatorId, label: principal.operatorId },
    action: subject.action,
    outcome: subject.outcome ?? 'success',
    requestId: getRequestId(c),
    ...(subject.profileId === undefined ? {} : { target: await profileTarget(deps, subject.profileId) }),
    ...(subject.details === undefined ? {} : { details: subject.details }),
  })
}

export function encodeCursor(prefix: string, value: unknown): string {
  return `${prefix}.${base64UrlEncode(utf8Encode(JSON.stringify(value)))}`
}

export interface ProfileCursorScope {
  readonly profileId: string
  readonly handle: string
}

function profileCursorContext(prefix: string, scope: ProfileCursorScope): Uint8Array {
  return utf8Encode(`ayumi:profile-cursor:v2\n${prefix}\n${scope.profileId}\n${scope.handle}`)
}

// Cursors of profile history, export and erasure are sealed with K_handle and bound to the profile and to
// the handle of the lookup, so a cursor of another profile, of an earlier lookup or a forged one cannot
// skip records (PRIV-09, §12.4: a new handle starts at the first step).
export async function sealProfileCursor(
  deps: ModuleDeps,
  prefix: string,
  scope: ProfileCursorScope,
  value: unknown,
): Promise<string> {
  const sealed = await aesGcmSeal(
    deps.secrets.keys.handle,
    deps.random.bytes(AES_GCM_NONCE_BYTES),
    utf8Encode(JSON.stringify(value)),
    profileCursorContext(prefix, scope),
  )
  return `${prefix}.${base64UrlEncode(sealed)}`
}

export async function openProfileCursor<S extends z.ZodType>(
  deps: ModuleDeps,
  prefix: string,
  scope: ProfileCursorScope,
  cursor: string,
  schema: S,
): Promise<z.output<S>> {
  const invalid = validationFailed('cursor', 'is not a cursor of this list')
  if (cursor.length > MAX_CURSOR_UNITS || !cursor.startsWith(`${prefix}.`)) throw invalid
  const sealed = base64UrlDecode(cursor.slice(prefix.length + 1))
  if (sealed === null) throw invalid
  const opened = await aesGcmOpen(deps.secrets.keys.handle, sealed, profileCursorContext(prefix, scope))
  const text = opened === null ? null : utf8Decode(opened)
  if (text === null) throw invalid
  return parseCursorJson(text, schema, invalid)
}

function parseCursorJson<S extends z.ZodType>(text: string, schema: S, invalid: Error): z.output<S> {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw invalid
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) throw invalid
  return parsed.data
}

export function decodeCursor<S extends z.ZodType>(prefix: string, cursor: string, schema: S): z.output<S> {
  const invalid = validationFailed('cursor', 'is not a cursor of this list')
  if (cursor.length > MAX_CURSOR_UNITS || !cursor.startsWith(`${prefix}.`)) throw invalid
  const bytes = base64UrlDecode(cursor.slice(prefix.length + 1))
  const text = bytes === null ? null : utf8Decode(bytes)
  if (text === null) throw invalid
  return parseCursorJson(text, schema, invalid)
}
