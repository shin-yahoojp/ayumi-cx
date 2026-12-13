export interface OutgoingEmail {
  to: string
  subject: string
  body: string
}

export type EmailOutcome = 'accepted' | 'rejected' | 'unknown'
export interface EmailSender {
  send(message: OutgoingEmail): Promise<EmailOutcome>
}
