import { emailCampaignSchema, formatTimestamp, userKey } from '@ayumi-cx/core'
import { expect, it, vi } from 'vitest'
import { openEmailSender } from '../../src/drivers/email.js'
import type { EmailOutcome, OutgoingEmail } from '../../src/kernel/ports/email.js'
import { readCampaign } from '../../src/modules/email/campaigns.js'
import { EMAIL_CONTACTS, exportContact } from '../../src/modules/email-contacts.js'
import { deliverEmail } from '../../src/modules/email/delivery.js'
import { eraseProfile } from '../../src/modules/insights/erasure.js'
import { profileOf, segmentId, operatorId } from '../storage/fixtures.js'
import { createTestApplication } from '../support/test-application.js'

async function fixture(limit = 10) {
  const app = await createTestApplication({
    environment: {
      AYUMI_EMAIL_FROM: 'hello@example.org',
      AYUMI_EMAIL_MONTHLY_LIMIT: String(limit),
      AYUMI_EMAIL_SMTP_HOST: '127.0.0.1',
      AYUMI_PUBLISH_APPROVAL: 'required',
    },
  })
  const backend = app.apiKey(app.addApiKey({ scopes: ['email:write'] }))
  const author = app.operator(await app.signIn())
  const reviewer = app.operator(await app.signIn())
  const draft = { subject: 'December news', body: 'Welcome', segmentId: null }
  const post = (
    userId: string,
    address: string,
    status = 'subscribed',
    observedAt = formatTimestamp(app.clock.now()),
  ) => backend.post('/v1/server/email/contacts', { userId, address, status, observedAt })
  async function enroll(userId: string) {
    const key = await userKey(app.secrets.keys, userId)
    const profile = profileOf('u:' + key, app.clock.now())
    await app.deps.repositories.profiles.commit(profile, { ifAbsent: true })
    expect((await post(userId, userId + '@example.org')).status).toBe(204)
    return key
  }
  async function approve(target: string | null = null) {
    const response = await author.post('/v1/admin/email', { ...draft, segmentId: target })
    expect(response.status).toBe(201)
    const campaign = emailCampaignSchema.parse(await response.json())
    const path = '/v1/admin/email/' + campaign.id + '/approve'
    expect((await author.post(path)).status).toBe(403)
    expect((await reviewer.post(path)).status).toBe(204)
    return campaign.id
  }
  return { app, author, post, enroll, approve, draft }
}

it('requires a scoped backend, an existing subject, a single mailbox and explicit settings', async () => {
  const { app, author, post, enroll, draft } = await fixture()
  const addr = 'reader@example.org'
  expect((await post('reader', addr)).status).toBe(404)
  expect((await app.apiKey(app.addApiKey()).post('/v1/server/email/contacts', {})).status).toBe(403)
  await enroll('reader')
  expect((await post('reader', addr + ',other@example.org')).status).toBe(400)
  expect((await post('reader', addr, 'subscribed', formatTimestamp(app.clock.now() + 1))).status).toBe(400)
  expect(
    (await author.post('/v1/admin/email', { ...draft, subject: 'News\r\nCc: other@example.org' })).status,
  ).toBe(400)
  const disabled = await createTestApplication()
  expect((await disabled.operator(await disabled.signIn()).post('/v1/admin/email', draft)).status).toBe(404)
})

it('delivers once under contention, honors public opt-out and includes the address only in a profile export', async () => {
  const { app, enroll, approve, post } = await fixture()
  const subject = await enroll('reader')
  const stored = await app.store.query(EMAIL_CONTACTS, { limit: 10 })
  expect(JSON.stringify(stored)).not.toContain('reader@example.org')
  expect(await exportContact(app.deps, subject)).toMatchObject({
    address: 'reader@example.org',
    status: 'subscribed',
  })
  const first = await approve()
  const send = vi.fn<(m: OutgoingEmail) => Promise<EmailOutcome>>().mockResolvedValue('accepted')
  await Promise.all([deliverEmail(app.deps, { send }), deliverEmail(app.deps, { send })])
  expect(send).toHaveBeenCalledTimes(1)
  const message = send.mock.calls[0]?.[0]
  expect(message?.to).toBe('reader@example.org')
  expect((await readCampaign(app.deps, first))?.value.campaign).toMatchObject({
    state: 'completed',
    accepted: 1,
  })
  const token = message?.body.split('#/email-unsubscribe/')[1]
  app.clock.advance(1000)
  const second = await approve()
  expect((await app.anonymous().post('/v1/email/unsubscribe', { token: 'broken' })).status).toBe(404)
  expect((await app.anonymous().post('/v1/email/unsubscribe', { token })).status).toBe(204)
  expect((await app.anonymous().post('/v1/email/unsubscribe', { token })).status).toBe(204)
  expect(
    (await post('reader', 'reader@example.org', 'subscribed', formatTimestamp(app.clock.now() - 1000)))
      .status,
  ).toBe(204)
  await deliverEmail(app.deps, { send })
  expect(send).toHaveBeenCalledTimes(1)
  expect((await readCampaign(app.deps, second))?.value.campaign.skipped).toBe(1)
  await eraseProfile(app.deps, 'u:' + subject, null)
  expect(await exportContact(app.deps, subject)).toBeUndefined()
  expect((await app.store.query(EMAIL_CONTACTS, { limit: 1 })).items).toHaveLength(0)
})

it('shares the UTC budget between workers and resumes in the next month without retrying uncertain sends', async () => {
  const { app, enroll, approve } = await fixture(1)
  await enroll('first')
  await enroll('second')
  const id = await approve()
  const send = vi
    .fn<(m: OutgoingEmail) => Promise<EmailOutcome>>()
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValue('accepted')
  await Promise.all([deliverEmail(app.deps, { send }), deliverEmail(app.deps, { send })])
  expect(send).toHaveBeenCalledTimes(1)
  expect((await readCampaign(app.deps, id))?.value.campaign).toMatchObject({ state: 'approved', unknown: 1 })
  app.clock.set(Date.UTC(2027, 0, 1))
  await deliverEmail(app.deps, { send })
  expect(new Set(send.mock.calls.map(([m]) => m.to)).size).toBe(2)
  expect((await readCampaign(app.deps, id))?.value.campaign).toMatchObject({
    state: 'completed',
    accepted: 1,
    unknown: 1,
  })
})

it('suppresses a permanent rejection and recovers an interrupted receipt without another send', async () => {
  const { app, enroll, approve, post } = await fixture()
  const key = await enroll('reader')
  const first = await approve()
  const send = vi.fn(async (): Promise<EmailOutcome> => {
    app.store.failNext('put', { when: (call) => call.pk === 'EMAIL_CAMPAIGNS' })
    return 'rejected'
  })
  await expect(deliverEmail(app.deps, { send })).rejects.toThrow()
  app.clock.advance(301000)
  await deliverEmail(app.deps, { send })
  expect(send).toHaveBeenCalledTimes(1)
  expect((await readCampaign(app.deps, first))?.value.campaign.unknown).toBe(1)
  await post('reader', 'reader@example.org')
  expect(await exportContact(app.deps, key)).toMatchObject({ status: 'rejected' })
})

it('opens the SMTP driver and rejects cleartext credentials on loopback', async () => {
  const { app } = await fixture()
  const cfg = app.config.email
  if (!cfg) throw new Error('missing email configuration')
  expect(await openEmailSender(cfg, {})).toHaveProperty('send')
  await expect(openEmailSender(cfg, { SMTP_USERNAME: 'reader', SMTP_PASSWORD: 'secret' })).rejects.toThrow()
})

it('sends one SMTP envelope over loopback and distinguishes a permanent recipient rejection', async () => {
  const { createServer } = await import('node:net')
  const { createInterface } = await import('node:readline')
  const recipients: string[] = []
  const received: string[] = []
  const server = createServer((socket) => {
    socket.write('220 localhost ready\r\n')
    let inBody = false
    createInterface({ input: socket }).on('line', (line) => {
      if (inBody) {
        if (line !== '.') {
          received.push(line)
          return
        }
        inBody = false
      } else if (line.startsWith('RCPT TO:')) {
        recipients.push(line)
        if (line.includes('gone@example.org')) {
          socket.write('550 5.1.1 mailbox unavailable\r\n')
          return
        }
      } else if (line === 'DATA') {
        inBody = true
        socket.write('354 send content\r\n')
        return
      } else if (line === 'QUIT') {
        socket.end('221 closing\r\n')
        return
      }
      socket.write('250 OK\r\n')
    })
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing loopback port')
    const sender = await openEmailSender(
      {
        from: 'hello@example.org',
        monthlyLimit: 5,
        transport: { kind: 'smtp', host: '127.0.0.1', port: address.port, local: true },
      },
      {},
    )
    const message = { subject: 'Welcome', body: 'Monthly news', to: 'reader@example.org' }
    expect(await sender.send(message)).toBe('accepted')
    expect(await sender.send({ ...message, to: 'gone@example.org' })).toBe('rejected')
    expect(recipients).toEqual(['RCPT TO:<reader@example.org>', 'RCPT TO:<gone@example.org>'])
    expect(received).toContain('Monthly news')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('uses the reviewed segment even after its rule changes and excludes enrollments after approval', async () => {
  const { app, approve, enroll } = await fixture()
  await enroll('early')
  const segments = app.deps.repositories.segments
  const now = formatTimestamp(app.clock.now())
  const segment = await segments.create({
    id: segmentId(1),
    name: 'Returning readers',
    version: 0,
    createdAt: now,
    updatedAt: now,
    createdBy: operatorId(1),
    updatedBy: operatorId(1),
    rule: { kind: 'group', op: 'and', children: [{ kind: 'session_count', operator: 'gte', value: 2 }] },
  })
  const filtered = await approve(segment.id)
  const all = await approve()
  await segments.update({ ...segment, rule: { kind: 'group', op: 'and', children: [] } }, segment.version)
  app.clock.advance(1)
  await enroll('late')
  const send = vi.fn<(m: OutgoingEmail) => Promise<EmailOutcome>>().mockResolvedValue('accepted')
  await deliverEmail(app.deps, { send })
  expect(send.mock.calls.map(([message]) => message.to)).toEqual(['early@example.org'])
  expect((await readCampaign(app.deps, filtered))?.value.campaign.skipped).toBe(2)
  expect((await readCampaign(app.deps, all))?.value.campaign.skipped).toBe(1)
})

it('pauses at zero and expires both address records at the retention deadline', async () => {
  const { app, approve, enroll } = await fixture(0)
  await enroll('reader')
  await approve()
  const send = vi.fn<(m: OutgoingEmail) => Promise<EmailOutcome>>()
  await deliverEmail(app.deps, { send })
  expect(send).not.toHaveBeenCalled()
  app.clock.advance((app.config.profileRetentionDays + 1) * 86400000)
  expect((await app.store.query(EMAIL_CONTACTS, { limit: 1 })).items).toHaveLength(0)
  expect((await app.store.query('EMAIL_BY_USER', { limit: 1 })).items).toHaveLength(0)
})

it('rechecks consent when a backend opt-out arrives during recipient selection', async () => {
  const { app, enroll, approve, post } = await fixture()
  await enroll('reader')
  const id = await approve()
  const profiles = app.deps.repositories.profiles
  const lookup = profiles.resolveUser.bind(profiles)
  vi.spyOn(profiles, 'resolveUser').mockImplementationOnce(async (subject) => {
    expect((await post('reader', 'reader@example.org', 'unsubscribed')).status).toBe(204)
    return lookup(subject)
  })
  const send = vi.fn<(m: OutgoingEmail) => Promise<EmailOutcome>>()
  await deliverEmail(app.deps, { send })
  expect(send).not.toHaveBeenCalled()
  expect((await readCampaign(app.deps, id))?.value.campaign).toMatchObject({ skipped: 1, accepted: 0 })
})
