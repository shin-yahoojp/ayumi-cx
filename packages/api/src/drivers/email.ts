import type { EmailConfig } from '../kernel/config/config.js'
import type { EmailSender } from '../kernel/ports/email.js'

export async function openEmailSender(
  config: EmailConfig,
  variables: Readonly<Record<string, string | undefined>>,
): Promise<EmailSender> {
  const { from, transport } = config
  if (transport.kind === 'aws') {
    const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2')
    const client = new SESv2Client({
      region: transport.region,
      maxAttempts: 1,
      ignoreConfiguredEndpointUrls: true,
    })
    return {
      async send({ to, subject, body }) {
        const response = await client.send(
          new SendEmailCommand({
            FromEmailAddress: from,
            Destination: { ToAddresses: [to] },
            Content: {
              Simple: {
                Subject: { Data: subject, Charset: 'UTF-8' },
                Body: { Text: { Data: body, Charset: 'UTF-8' } },
              },
            },
          }),
          { abortSignal: AbortSignal.timeout(10000) },
        )
        return response.MessageId ? 'accepted' : 'unknown'
      },
    }
  }
  if (transport.kind === 'azure') {
    const { EmailClient } = await import('@azure/communication-email')
    const { ManagedIdentityCredential } = await import('@azure/identity')
    const client = new EmailClient(
      transport.endpoint,
      new ManagedIdentityCredential({ clientId: variables.AZURE_CLIENT_ID }),
      { retryOptions: { maxRetries: 0 }, redirectOptions: { maxRetries: 0 } },
    )
    return {
      async send({ to, subject, body }) {
        const poller = await client.beginSend(
          {
            senderAddress: from,
            recipients: { to: [{ address: to }] },
            content: { subject, plainText: body },
            disableUserEngagementTracking: true,
          },
          { abortSignal: AbortSignal.timeout(10000) },
        )
        const result = poller.getOperationState()
        return result.error ? 'unknown' : 'accepted'
      },
    }
  }
  const { default: nodemailer } = await import('nodemailer')
  const user = variables.SMTP_USERNAME
  const pass = variables.SMTP_PASSWORD
  if (Boolean(user) !== Boolean(pass) || (transport.local && (user || pass)))
    throw new Error('invalid SMTP authentication settings')
  const mailer = nodemailer.createTransport({
    host: transport.host,
    port: transport.port,
    secure: !transport.local && transport.port === 465,
    requireTLS: !transport.local,
    ignoreTLS: transport.local,
    ...(user && pass ? { auth: { user, pass } } : {}),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 10000,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
  return {
    async send({ to, subject, body }) {
      try {
        const result = await mailer.sendMail({
          from: { name: '', address: from },
          to: { name: '', address: to },
          subject,
          text: body,
          envelope: { from, to: [to] },
        })
        return result.accepted.length === 1 ? 'accepted' : 'unknown'
      } catch (error) {
        if (
          error instanceof Error &&
          'command' in error &&
          error.command === 'RCPT TO' &&
          'responseCode' in error &&
          (error.responseCode === 550 || error.responseCode === 551 || error.responseCode === 553) &&
          'response' in error &&
          typeof error.response === 'string' &&
          /^55[013] 5\.1\.[136](?:\s|$)/.test(error.response)
        )
          return 'rejected'
        return 'unknown'
      }
    },
  }
}
