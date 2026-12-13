import { constantTimeEqual, evaluateRule } from '@ayumi-cx/core'
import type { QueryResult } from '../../kernel/ports/document-store.js'
import { z } from 'zod'
import type { ModuleDeps } from '../deps.js'
import type { EmailOutcome, EmailSender } from '../../kernel/ports/email.js'
import { ignoreConflict, readDocument, retryOnConflict } from '../../storage/documents.js'
import { EMAIL_READY, readCampaign, saveCampaign } from './campaigns.js'
import type { EmailRecord } from './campaigns.js'
import { EMAIL_CONTACTS, addressOf, getContact, sealEmail, stopContact } from '../email-contacts.js'

const budgetSchema = z.strictObject({ reserved: z.int().nonnegative() })
const MAX_PENDING_MS = 300000

async function reserve(deps: ModuleDeps, limit: number) {
  const key = { pk: 'EMAIL_BUDGET', sk: new Date(deps.clock.now()).toISOString().slice(0, 7) }
  return retryOnConflict(async () => {
    const old = await readDocument(deps.store, key, budgetSchema, 'email budget')
    const used = old?.value.reserved ?? 0
    if (used >= limit) return false
    await deps.store.put(
      { ...key, data: { reserved: used + 1 } },
      old ? { ifVersion: old.version } : { ifAbsent: true },
    )
    return true
  })
}

async function advance(
  deps: ModuleDeps,
  record: EmailRecord,
  version: number,
  next: string | null,
  outcome: EmailOutcome | 'skipped',
) {
  const campaign = { ...record.campaign, [outcome]: record.campaign[outcome] + 1 }
  if (next === null) campaign.state = 'completed'
  return ignoreConflict(() =>
    saveCampaign(deps, { ...record, campaign, cursor: next, pending: null }, version),
  )
}

async function step(deps: ModuleDeps, sender: EmailSender, id: string): Promise<boolean> {
  const config = deps.config.email
  if (!config) return false
  const loaded = await readCampaign(deps, id)
  if (!loaded || loaded.value.campaign.state === 'completed') {
    await deps.store.delete(EMAIL_READY, id)
    return false
  }
  const { value: record, version } = loaded
  if (record.campaign.state !== 'approved' || record.campaign.from !== config.from) return false
  if (record.pending) {
    if (deps.clock.now() - record.pending.at < MAX_PENDING_MS) return false
    return advance(deps, record, version, record.pending.next, 'unknown')
  }
  const page = await deps.store.query(EMAIL_CONTACTS, {
    limit: 1,
    ...(record.cursor ? { cursor: record.cursor } : {}),
  })
  const first = page.items[0]
  if (!first) {
    await ignoreConflict(() =>
      saveCampaign(deps, { ...record, campaign: { ...record.campaign, state: 'completed' } }, version),
    )
    return true
  }
  const digest = first.sk
  const contact = await getContact(deps, digest)
  if (
    !contact ||
    contact.value.status !== 'subscribed' ||
    record.approvedAt === null ||
    contact.value.eligibleSince > record.approvedAt
  )
    return advance(deps, record, version, page.cursor, 'skipped')
  const resolved = await deps.repositories.profiles.resolveUser(contact.value.subject)
  if (
    !resolved.profile ||
    (record.rule &&
      !evaluateRule(record.rule, resolved.profile, {
        now: deps.clock.now(),
        timezone: deps.config.timezone,
        outsideVisit: true,
      }))
  )
    return advance(deps, record, version, page.cursor, 'skipped')
  const to = await addressOf(deps, digest, contact.value)
  const token = await sealEmail(deps, 'unsubscribe', digest + '.' + contact.value.generation)
  const link = deps.config.publicUrl + '/admin/#/email-unsubscribe/' + token
  const pending = { ...record, pending: { digest, next: page.cursor, at: deps.clock.now() } }
  // Claim the cursor before sending. An interrupted claim advances as unknown and is never sent twice.
  let claimedVersion = 0
  if (
    !(await ignoreConflict(async () => {
      claimedVersion = (await saveCampaign(deps, pending, version)).version
    }))
  )
    return false
  if (!(await reserve(deps, config.monthlyLimit))) {
    await ignoreConflict(() => saveCampaign(deps, record, claimedVersion))
    return false
  }
  const current = await getContact(deps, digest)
  if (
    !current ||
    current.version !== contact.version ||
    current.value.status !== 'subscribed' ||
    !constantTimeEqual(current.value.generation, contact.value.generation)
  )
    return advance(deps, record, claimedVersion, page.cursor, 'skipped')
  if (deps.clock.now() - pending.pending.at >= MAX_PENDING_MS)
    return advance(deps, record, claimedVersion, page.cursor, 'unknown')
  let outcome: EmailOutcome
  try {
    outcome = await sender.send({
      to,
      subject: record.campaign.subject,
      body: record.campaign.body + '\n\n配信解除 / Unsubscribe\n' + link,
    })
  } catch {
    outcome = 'unknown'
  }
  if (outcome === 'rejected') await stopContact(deps, digest, contact.value.generation, 'rejected')
  return advance(deps, record, claimedVersion, page.cursor, outcome)
}

export async function deliverEmail(deps: ModuleDeps, sender: EmailSender, maxSteps = 100) {
  if (!deps.config.email || deps.config.email.monthlyLimit === 0) return
  let cursor: string | null = null
  let steps = 0
  do {
    const page: QueryResult<unknown> = await deps.store.query(EMAIL_READY, {
      limit: 50,
      ...(cursor ? { cursor } : {}),
    })
    for (const item of page.items) {
      while (steps < maxSteps && (await step(deps, sender, item.sk))) steps++
      if (steps >= maxSteps) return
    }
    cursor = page.cursor
  } while (cursor !== null)
}
