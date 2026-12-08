import {
  tokenInspectRequestSchema,
  tokenInspectResponseSchema,
  tokenRedeemRequestSchema,
  tokenRedeemResponseSchema,
  type TokenInspectResponse,
} from '@ayumi-cx/core'
import { useCallback, useEffect, useState, type SyntheticEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { isApiError, useApiClient } from '../../api/index.js'
import { useSession } from '../../app/session-provider.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import { Button, Card, Notice, Skeleton, TextField } from '../../ui/index.js'
import { operationsMessages } from './messages.js'
import { ActionError, PasswordFields, StepCard, passwordProblem, useAction } from './shared.js'

function isLinkRejected(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.status === 400 || error.status === 404 || error.status === 410 || error.code === 'invalid_state')
  )
}

function InvalidLink({ onDone }: { onDone: () => void }) {
  const m = useMessages(operationsMessages)
  return (
    <StepCard title={m.redeemTitle}>
      <Notice tone="danger" urgent>
        {m.redeemInvalid}
      </Notice>
      <Button onClick={onDone}>{m.backToSignIn}</Button>
    </StepCard>
  )
}

function InspectFailed({ error, onDone }: { error: unknown; onDone: () => void }) {
  const m = useMessages(operationsMessages)
  return (
    <StepCard title={m.redeemTitle}>
      <ActionError error={error} />
      <Button onClick={onDone}>{m.backToSignIn}</Button>
    </StepCard>
  )
}

function RedeemForm({
  token,
  inspected,
  onRedeemed,
}: {
  token: string
  inspected: TokenInspectResponse
  onRedeemed: (email: string) => void
}) {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  const client = useApiClient()
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const invitation = inspected.kind === 'invitation'
  const redeem = useAction(
    useCallback(
      (body: { token: string; password: string; displayName?: string }) =>
        client.post('/auth/token/redeem', body, tokenRedeemResponseSchema, {
          access: 'public',
          bodySchema: tokenRedeemRequestSchema,
        }),
      [client],
    ),
  )
  const problem = passwordProblem(password, confirmation, inspected.email)

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (redeem.busy || problem !== null) return
    const name = displayName.trim()
    const result = await redeem.run({
      token,
      password,
      ...(invitation && name !== '' ? { displayName: name } : {}),
    })
    if (result) {
      setPassword('')
      setConfirmation('')
      onRedeemed(result.email)
    }
  }

  return (
    <StepCard title={invitation ? m.redeemInvitationTitle : m.redeemResetTitle}>
      <p className="text-sm text-muted">
        {interpolate(invitation ? m.redeemInvitationIntro : m.redeemResetIntro, {
          email: inspected.email,
          time: format.dateTime(inspected.expiresAt),
        })}
      </p>
      {invitation ? null : <Notice tone="warning">{m.redeemResetConsequence}</Notice>}
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        {invitation ? (
          <TextField
            label={m.displayName}
            hint={m.displayNameHint}
            autoComplete="name"
            maxLength={80}
            value={displayName}
            onChange={(event) => {
              setDisplayName(event.target.value)
            }}
          />
        ) : null}
        <PasswordFields
          email={inspected.email}
          password={password}
          confirmation={confirmation}
          onPasswordChange={setPassword}
          onConfirmationChange={setConfirmation}
        />
        {isLinkRejected(redeem.error) ? (
          <Notice tone="danger" urgent>
            {m.redeemInvalid}
          </Notice>
        ) : (
          <ActionError error={redeem.error} />
        )}
        <Button
          type="submit"
          variant="primary"
          loading={redeem.busy}
          disabled={problem !== null}
          className="w-full"
        >
          {m.redeemSubmit}
        </Button>
      </form>
    </StepCard>
  )
}

export function RedeemFlow({
  token,
  onFinished,
}: {
  token: string
  onFinished: (email: string | null) => void
}) {
  const client = useApiClient()
  const inspect = useAction(
    useCallback(
      (value: string, signal: AbortSignal) =>
        client.post('/auth/token/inspect', { token: value }, tokenInspectResponseSchema, {
          access: 'public',
          bodySchema: tokenInspectRequestSchema,
          signal,
        }),
      [client],
    ),
  )
  const [inspected, setInspected] = useState<{ response: TokenInspectResponse; expired: boolean } | null>(
    null,
  )
  const run = inspect.run

  useEffect(() => {
    if (token === '') return
    const controller = new AbortController()
    void run(token, controller.signal).then((result) => {
      if (result && !controller.signal.aborted) {
        setInspected({ response: result, expired: Date.parse(result.expiresAt) <= Date.now() })
      }
    })
    return () => {
      controller.abort()
    }
  }, [run, token])

  const finish = () => {
    onFinished(null)
  }
  if (token === '' || (inspect.error !== null && isLinkRejected(inspect.error))) {
    return <InvalidLink onDone={finish} />
  }
  if (inspect.error !== null) return <InspectFailed error={inspect.error} onDone={finish} />
  if (inspected === null) return <Skeleton lines={3} />
  if (inspected.expired) return <InvalidLink onDone={finish} />
  return <RedeemForm token={token} inspected={inspected.response} onRedeemed={onFinished} />
}

export function RedeemWhileSignedIn() {
  const m = useMessages(operationsMessages)
  const { session, signOut } = useSession()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  return (
    <Card>
      <h1 className="text-lg font-semibold text-ink">{m.redeemTitle}</h1>
      <p className="mt-2 text-sm text-muted">
        {interpolate(m.redeemSignedIn, { email: session?.operator.email ?? '' })}
      </p>
      <div className="mt-4 flex gap-2">
        <Button
          variant="primary"
          loading={busy}
          onClick={() => {
            setBusy(true)
            void signOut().then((signedOut) => {
              if (!signedOut) setBusy(false)
            })
          }}
        >
          {m.redeemSignOutFirst}
        </Button>
        <Button
          onClick={() => {
            void navigate('/', { replace: true })
          }}
        >
          {m.redeemKeepSession}
        </Button>
      </div>
    </Card>
  )
}
