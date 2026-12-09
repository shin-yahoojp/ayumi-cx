import { listenOnLoopback, readBody, sendJson } from './fake-sts.js'

const FCM_ERROR_TYPE = 'type.googleapis.com/google.firebase.fcm.v1.FcmError'

export type FakeOutcome = 'sent' | 'unregistered'

export interface ReceivedMessage {
  readonly token: string
  readonly authorization: string | undefined
  readonly title: unknown
  readonly body: unknown
  readonly data: Readonly<Record<string, string>>
}

export interface FakeFcm {
  readonly origin: string
  readonly messages: readonly ReceivedMessage[]
  stop(): Promise<void>
}

export interface FakeFcmOptions {
  readonly projectId: string
  readonly accessToken: string
  readonly outcomes: Readonly<Record<string, FakeOutcome>>
}

interface MessageBody {
  message?: {
    token?: string
    notification?: { title?: unknown; body?: unknown }
    data?: Record<string, string>
  }
}

export async function startFakeFcm(options: FakeFcmOptions): Promise<FakeFcm> {
  const messages: ReceivedMessage[] = []
  const path = `/v1/projects/${options.projectId}/messages:send`
  const server = await listenOnLoopback((request, response) => {
    if (request.method !== 'POST' || request.url !== path) {
      sendJson(response, 404, { error: { code: 404, status: 'NOT_FOUND' } })
      return
    }
    readBody(request).then(
      (text) => {
        const message = (JSON.parse(text) as MessageBody).message ?? {}
        const token = message.token ?? ''
        messages.push({
          token,
          authorization: request.headers.authorization,
          title: message.notification?.title,
          body: message.notification?.body,
          data: message.data ?? {},
        })
        if (request.headers.authorization !== `Bearer ${options.accessToken}`) {
          sendJson(response, 401, { error: { code: 401, status: 'UNAUTHENTICATED' } })
          return
        }
        if (options.outcomes[token] === 'sent') {
          sendJson(response, 200, {
            name: `projects/${options.projectId}/messages/${String(messages.length)}`,
          })
          return
        }
        sendJson(response, 404, {
          error: {
            code: 404,
            status: 'NOT_FOUND',
            details: [{ '@type': FCM_ERROR_TYPE, errorCode: 'UNREGISTERED' }],
          },
        })
      },
      () => {
        sendJson(response, 400, { error: { code: 400, status: 'INVALID_ARGUMENT' } })
      },
    )
  })
  return { origin: server.origin, messages, stop: server.stop }
}
