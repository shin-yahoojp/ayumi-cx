import type * as SesSdk from '@aws-sdk/client-sesv2'
import { expect, it, vi } from 'vitest'
import { openEmailSender } from '../../src/drivers/email.js'

const { ses, beginSend } = vi.hoisted(() => ({ ses: vi.fn(), beginSend: vi.fn() }))
vi.mock('@aws-sdk/client-sesv2', async (importOriginal) => {
  const sdk = await importOriginal<typeof SesSdk>()
  return {
    ...sdk,
    SESv2Client: class {
      send = ses
    },
  }
})
vi.mock('@azure/communication-email', () => ({
  EmailClient: class {
    beginSend = beginSend
  },
}))

const from = 'news@example.org'
const message = { to: 'reader@example.org', subject: 'Monthly news', body: 'Hello' }
it('addresses a single SES recipient and distinguishes a missing acceptance identifier', async () => {
  const sender = await openEmailSender(
    { from, monthlyLimit: 1, transport: { kind: 'aws', region: 'ap-northeast-1' } },
    {},
  )
  ses.mockResolvedValueOnce({ MessageId: 'accepted' }).mockResolvedValueOnce({})
  expect(await sender.send(message)).toBe('accepted')
  expect(ses.mock.calls[0]?.[0]).toMatchObject({
    input: {
      FromEmailAddress: from,
      Destination: { ToAddresses: [message.to] },
      Content: { Simple: { Subject: { Data: message.subject }, Body: { Text: { Data: message.body } } } },
    },
  })
  expect(await sender.send(message)).toBe('unknown')
})
it('addresses a single Azure recipient with engagement tracking disabled and checks the operation state', async () => {
  const sender = await openEmailSender(
    {
      from,
      monthlyLimit: 1,
      transport: { kind: 'azure', endpoint: 'https://example.communication.azure.com' },
    },
    {},
  )
  beginSend
    .mockResolvedValueOnce({ getOperationState: () => ({ status: 'running' }) })
    .mockResolvedValueOnce({ getOperationState: () => ({ status: 'failed', error: new Error('failed') }) })
  expect(await sender.send(message)).toBe('accepted')
  expect(beginSend.mock.calls[0]?.[0]).toEqual({
    senderAddress: from,
    recipients: { to: [{ address: message.to }] },
    content: { subject: message.subject, plainText: message.body },
    disableUserEngagementTracking: true,
  })
  expect(await sender.send(message)).toBe('unknown')
})
