import {
  AES_GCM_NONCE_BYTES,
  aesGcmOpen,
  aesGcmSeal,
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  emailConsentSchema,
  formatTimestamp,
  mailboxSchema,
  timestampSchema,
  userKey,
  utf8Decode,
  utf8Encode,
} from '@ayumi-cx/core'
import type { EmailContact } from '@ayumi-cx/core'
import { z } from 'zod'
import { ApiError } from '../kernel/http/errors.js'
import {
  ignoreConflict,
  keyedHashHex,
  readDocument,
  retryOnConflict,
  StoredDataError,
} from '../storage/documents.js'
import type { ModuleDeps } from './deps.js'

export const EMAIL_CONTACTS = 'EMAIL_CONTACTS'
const BY_USER = 'EMAIL_BY_USER'
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/)
const bindingSchema = z.strictObject({ digest: digestSchema })
const contactSchema = z.strictObject({
  subject: z.string().min(1).max(128),
  address: z.string().max(1024),
  status: emailConsentSchema,
  observedAt: timestampSchema,
  eligibleSince: z.int().nonnegative(),
  generation: z.string().regex(/^[a-zA-Z0-9_-]{22}$/),
})
export type StoredContact = z.infer<typeof contactSchema>

export async function sealEmail(deps: ModuleDeps, purpose: string, text: string): Promise<string> {
  return base64UrlEncode(
    await aesGcmSeal(
      deps.secrets.keys.field,
      deps.random.bytes(AES_GCM_NONCE_BYTES),
      utf8Encode(text),
      utf8Encode('email/v1/' + purpose),
    ),
  )
}

async function openEmail(deps: ModuleDeps, purpose: string, text: string): Promise<string | null> {
  const bytes = base64UrlDecode(text)
  if (bytes === null) return null
  const opened = await aesGcmOpen(deps.secrets.keys.field, bytes, utf8Encode('email/v1/' + purpose))
  return opened === null ? null : utf8Decode(opened)
}

export async function addressOf(deps: ModuleDeps, digest: string, contact: StoredContact): Promise<string> {
  const parsed = mailboxSchema.safeParse(
    await openEmail(deps, digest + '/' + contact.subject, contact.address),
  )
  if (!parsed.success) throw new StoredDataError('email contact')
  return parsed.data
}

export function getContact(deps: ModuleDeps, digest: string) {
  return readDocument(deps.store, { pk: EMAIL_CONTACTS, sk: digest }, contactSchema, 'email contact')
}

function binding(deps: ModuleDeps, subject: string) {
  return readDocument(deps.store, { pk: BY_USER, sk: subject }, bindingSchema, 'email binding')
}

export async function saveContact(deps: ModuleDeps, input: EmailContact): Promise<void> {
  const observed = Date.parse(input.observedAt)
  if (observed > deps.clock.now()) throw new ApiError('validation_failed')
  const subject = await userKey(deps.secrets.keys, input.userId)
  const digest = await keyedHashHex(deps.secrets.keys.property, 'email/v1/' + input.address)
  await retryOnConflict(async () => {
    const profile = await deps.repositories.profiles.read('u:' + subject)
    if (!profile || profile.value.kind !== 'identified' || profile.expiresAt === undefined)
      throw new ApiError('not_found')
    const link = await binding(deps, subject)
    if (link && !constantTimeEqual(link.value.digest, digest)) throw new ApiError('version_conflict')
    const prev = await getContact(deps, digest)
    if (prev && !constantTimeEqual(prev.value.subject, subject)) {
      if (link) await deps.store.delete(BY_USER, subject, { ifVersion: link.version })
      throw new ApiError('version_conflict')
    }
    const expiresAt = link?.expiresAt ?? profile.expiresAt
    if (
      !prev &&
      input.status === 'subscribed' &&
      observed <
        Math.max(
          Date.parse(profile.value.firstSeenAt),
          deps.clock.now() - deps.config.profileRetentionDays * 86400000,
        )
    )
      throw new ApiError('validation_failed')
    if (!link)
      await deps.store.put({ pk: BY_USER, sk: subject, data: { digest }, expiresAt }, { ifAbsent: true })
    if (
      prev &&
      (Date.parse(prev.value.observedAt) > observed ||
        prev.value.status === 'rejected' ||
        (Date.parse(prev.value.observedAt) === observed &&
          (input.status === 'subscribed' ||
            (prev.value.status === 'unsubscribed' && input.status !== 'rejected'))))
    )
      return
    const contact: StoredContact = {
      subject,
      address: prev?.value.address ?? (await sealEmail(deps, digest + '/' + subject, input.address)),
      eligibleSince: prev?.value.status === 'subscribed' ? prev.value.eligibleSince : deps.clock.now(),
      status: input.status,
      observedAt: formatTimestamp(observed),
      generation: prev?.value.generation ?? base64UrlEncode(deps.random.bytes(16)),
    }
    const written = await deps.store.put(
      { pk: EMAIL_CONTACTS, sk: digest, data: contact, expiresAt },
      prev ? { ifVersion: prev.version } : { ifAbsent: true },
    )
    if ((await deps.repositories.profiles.resolveUser(subject)).profile === null) {
      await ignoreConflict(() => deps.store.delete(EMAIL_CONTACTS, digest, { ifVersion: written.version }))
      await eraseContact(deps, subject)
      throw new ApiError('not_found')
    }
  })
}

export async function stopContact(
  deps: ModuleDeps,
  digest: string,
  generation: string,
  status: 'unsubscribed' | 'rejected',
) {
  await retryOnConflict(async () => {
    const contact = await getContact(deps, digest)
    if (
      !contact ||
      !constantTimeEqual(contact.value.generation, generation) ||
      contact.value.status === 'rejected' ||
      contact.value.status === status
    )
      return
    await deps.store.put(
      {
        pk: EMAIL_CONTACTS,
        sk: digest,
        ...(contact.expiresAt === undefined ? {} : { expiresAt: contact.expiresAt }),
        data: { ...contact.value, status, observedAt: formatTimestamp(deps.clock.now()) },
      },
      { ifVersion: contact.version },
    )
  })
}

export async function unsubscribe(deps: ModuleDeps, token: string): Promise<void> {
  const value = await openEmail(deps, 'unsubscribe', token)
  if (!value || !/^[0-9a-f]{64}\.[a-zA-Z0-9_-]{22}$/.test(value)) throw new ApiError('not_found')
  await stopContact(deps, value.slice(0, 64), value.slice(65), 'unsubscribed')
}

export async function exportContact(deps: ModuleDeps, subject: string) {
  const link = await binding(deps, subject)
  if (!link) return undefined
  const contact = await getContact(deps, link.value.digest)
  if (!contact || !constantTimeEqual(contact.value.subject, subject)) return undefined
  return {
    address: await addressOf(deps, link.value.digest, contact.value),
    status: contact.value.status,
    observedAt: contact.value.observedAt,
  }
}

export async function eraseContact(deps: ModuleDeps, subject: string) {
  await retryOnConflict(async () => {
    const link = await binding(deps, subject)
    if (!link) return
    const contact = await getContact(deps, link.value.digest)
    if (contact && constantTimeEqual(contact.value.subject, subject))
      await deps.store.delete(EMAIL_CONTACTS, link.value.digest, { ifVersion: contact.version })
    await deps.store.delete(BY_USER, subject, { ifVersion: link.version })
  })
}
