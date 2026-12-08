import { mfaVerifyRequestSchema, mfaVerifyResponseSchema, type SessionResponse } from '@ayumi-cx/core'
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from 'react'
import { useNavigate } from 'react-router-dom'
import { fetchSession, isApiError, login, useApiClient } from '../../api/index.js'
import { EnvironmentBadge } from '../../app/environment-badge.js'
import { Logo } from '../../app/header.js'
import { shellMessages } from '../../app/messages.js'
import { NoticeStrip, standingNotices } from '../../app/notices.js'
import { useSession } from '../../app/session-provider.js'
import { useMessages } from '../../i18n/index.js'
import { Button, Notice, Skeleton, StepsArt, TextField, describeError, uiMessages } from '../../ui/index.js'
import { operationsMessages } from './messages.js'
import {
  CodeError,
  CodeField,
  EnrollSteps,
  EnrollmentPanel,
  RecoveryCodes,
  SessionGoneError,
  normalizeCode,
  submitCode,
} from './second-factor.js'
import {
  IssuerNotice,
  StepCard,
  acknowledgeIssuer,
  issuerAcknowledged,
  useAction,
  useRedeemToken,
} from './shared.js'

const RedeemFlow = lazy(async () => {
  const module = await import('./redeem.js')
  return { default: module.RedeemFlow }
})

type Reached = 0 | 1

function AuthLayout({ reached, children }: { reached: Reached; children: ReactNode }) {
  const shell = useMessages(shellMessages)
  const { meta, session } = useSession()
  return (
    <div className="grid min-h-full flex-1 lg:grid-cols-2">
      <div aria-hidden="true" className="hidden flex-col justify-between gap-10 bg-canvas p-12 lg:flex">
        <div className="flex flex-col items-start gap-4">
          <Logo large />
          <p className="text-[17px] leading-6 font-semibold text-ink">{shell.productName}</p>
          <EnvironmentBadge meta={meta} />
        </div>
        <StepsArt reached={reached} animate className="h-auto w-full max-w-md" />
      </div>
      <div className="relative flex items-center justify-center bg-surface px-4 py-10 md:px-8 [&_input:not([type=checkbox])]:h-10">
        <div className="flex w-full max-w-[360px] flex-col gap-6">
          <div className="flex flex-col items-start gap-3 lg:hidden">
            <Logo large />
          </div>
          {children}
          <NoticeStrip notices={standingNotices(meta, session)} attached />
        </div>
      </div>
    </div>
  )
}

function SignOutButton() {
  const shell = useMessages(shellMessages)
  const { signOut } = useSession()
  const [busy, setBusy] = useState(false)
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-ink underline"
      loading={busy}
      onClick={() => {
        setBusy(true)
        void signOut().then((signedOut) => {
          if (!signedOut) setBusy(false)
        })
      }}
    >
      {shell.signOut}
    </Button>
  )
}

function PasswordStep({
  initialEmail,
  notice,
  onIssuerPending,
}: {
  initialEmail: string
  notice: string | null
  onIssuerPending: (session: SessionResponse) => void
}) {
  const m = useMessages(operationsMessages)
  const ui = useMessages(uiMessages)
  const client = useApiClient()
  const { refresh } = useSession()
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState<{ email: boolean; password: boolean }>({
    email: false,
    password: false,
  })
  const emailRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  async function afterLogin(state: SessionResponse['state']) {
    if (state !== 'full') {
      await refresh()
      return
    }
    const session = await fetchSession(client)
    const operator = session?.operator
    if (
      session &&
      operator?.credentialsIssuedBy &&
      !issuerAcknowledged(operator.id, operator.credentialsIssuedAt)
    ) {
      onIssuerPending(session)
      return
    }
    await refresh()
  }

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (busy) return
    const absent = { email: email.trim() === '', password: password === '' }
    setMissing(absent)
    if (absent.email || absent.password) {
      setError(null)
      ;(absent.email ? emailRef : passwordRef).current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await login(client, { email: email.trim(), password })
      setPassword('')
      await afterLogin(result.state)
    } catch (caught) {
      setPassword('')
      const wrongCredentials =
        (isApiError(caught) && caught.status === 401) || isApiError(caught, 'validation_failed')
      setError(wrongCredentials ? m.signInFailed : describeError(caught, ui))
      setBusy(false)
    }
  }

  return (
    <StepCard title={m.signInTitle}>
      <p className="text-sm text-muted">{m.signInIntro}</p>
      {notice ? <Notice tone="success">{notice}</Notice> : null}
      <form
        noValidate
        onSubmit={(event) => {
          void submit(event)
        }}
        className="flex flex-col gap-4"
      >
        <TextField
          ref={emailRef}
          label={m.email}
          error={missing.email ? m.emailRequired : null}
          type="email"
          autoComplete="username"
          required
          maxLength={254}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value)
            setMissing((current) => ({ ...current, email: false }))
          }}
        />
        <TextField
          ref={passwordRef}
          label={m.password}
          error={missing.password ? m.passwordRequired : null}
          type="password"
          autoComplete="current-password"
          required
          maxLength={128}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value)
            setMissing((current) => ({ ...current, password: false }))
          }}
        />
        {error ? (
          <Notice tone="danger" urgent>
            {error}
          </Notice>
        ) : null}
        <Button type="submit" variant="primary" loading={busy} className="w-full">
          {m.signIn}
        </Button>
      </form>
    </StepCard>
  )
}

function IssuerStep({ session, onContinue }: { session: SessionResponse; onContinue: () => void }) {
  const m = useMessages(operationsMessages)
  const { operator } = session
  return (
    <StepCard title={m.issuerStepTitle}>
      <IssuerNotice
        issuedBy={operator.credentialsIssuedBy}
        issuedByName={operator.credentialsIssuedByName}
        issuedAt={operator.credentialsIssuedAt}
      />
      <Button
        variant="primary"
        onClick={() => {
          acknowledgeIssuer(operator.id, operator.credentialsIssuedAt)
          onContinue()
        }}
      >
        {m.continue}
      </Button>
    </StepCard>
  )
}

function VerifyStep({ session }: { session: SessionResponse }) {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const { refresh, endSession } = useSession()
  const [recovery, setRecovery] = useState(false)
  const [code, setCode] = useState('')
  const verify = useAction(
    useCallback(
      (value: string) =>
        submitCode(client, () =>
          client.post('/auth/mfa/verify', { code: value }, mfaVerifyResponseSchema, {
            access: 'public',
            bodySchema: mfaVerifyRequestSchema,
          }),
        ),
      [client],
    ),
  )
  const { operator } = session

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (verify.busy) return
    const result = await verify.run(normalizeCode(code))
    setCode('')
    if (!result) return
    acknowledgeIssuer(operator.id, operator.credentialsIssuedAt)
    await refresh()
  }

  if (verify.error instanceof SessionGoneError) {
    return (
      <StepCard title={m.verifyTitle}>
        <CodeError error={verify.error} />
        <Button
          variant="primary"
          onClick={() => {
            endSession('expired')
          }}
        >
          {m.signInAgain}
        </Button>
      </StepCard>
    )
  }

  return (
    <StepCard title={m.verifyTitle} corner={<SignOutButton />}>
      <IssuerNotice
        issuedBy={operator.credentialsIssuedBy}
        issuedByName={operator.credentialsIssuedByName}
        issuedAt={operator.credentialsIssuedAt}
      />
      <p className="text-sm text-muted">{recovery ? m.verifyRecoveryIntro : m.verifyIntro}</p>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <CodeField
          key={recovery ? 'recovery' : 'totp'}
          label={recovery ? m.recoveryCode : m.authenticatorCode}
          value={code}
          onChange={setCode}
          recovery={recovery}
        />
        <CodeError error={verify.error} />
        <Button
          type="submit"
          variant="primary"
          loading={verify.busy}
          disabled={code.trim().length < 6}
          className="w-full"
        >
          {m.verify}
        </Button>
      </form>
      <div>
        <Button
          variant="ghost"
          onClick={() => {
            setRecovery((current) => !current)
            setCode('')
            verify.reset()
          }}
        >
          {recovery ? m.useAuthenticator : m.useRecoveryCode}
        </Button>
      </div>
    </StepCard>
  )
}

function EnrollStep({ session }: { session: SessionResponse }) {
  const m = useMessages(operationsMessages)
  const { refresh } = useSession()
  const [codes, setCodes] = useState<string[] | null>(null)
  const { operator } = session

  if (codes !== null) {
    return (
      <StepCard title={m.enrollTitle} corner={<SignOutButton />}>
        <EnrollSteps current={2} />
        <RecoveryCodes
          codes={codes}
          onDone={() => {
            setCodes(null)
            acknowledgeIssuer(operator.id, operator.credentialsIssuedAt)
            void refresh()
          }}
        />
      </StepCard>
    )
  }
  return (
    <StepCard title={m.enrollTitle} corner={<SignOutButton />}>
      <IssuerNotice
        issuedBy={operator.credentialsIssuedBy}
        issuedByName={operator.credentialsIssuedByName}
        issuedAt={operator.credentialsIssuedAt}
      />
      <EnrollmentPanel pending onConfirmed={setCodes} />
    </StepCard>
  )
}

interface PasswordView {
  email: string
  notice: string | null
}

function SignedOutFlow() {
  const m = useMessages(operationsMessages)
  const navigate = useNavigate()
  const { refresh } = useSession()
  const urlToken = useRedeemToken()
  const [token, setToken] = useState<string | null>(urlToken)
  const [view, setView] = useState<PasswordView>({ email: '', notice: null })
  const [issuerSession, setIssuerSession] = useState<SessionResponse | null>(null)

  if (urlToken !== null && urlToken !== token) setToken(urlToken)

  useEffect(() => {
    if (urlToken !== null) void navigate('/', { replace: true })
  }, [navigate, urlToken])

  if (token !== null) {
    return (
      <Suspense fallback={<Skeleton lines={3} />}>
        <RedeemFlow
          token={token}
          onFinished={(email) => {
            setToken(null)
            setView(email === null ? { email: '', notice: null } : { email, notice: m.redeemDone })
          }}
        />
      </Suspense>
    )
  }
  if (urlToken !== null) return null
  if (issuerSession !== null) {
    return (
      <IssuerStep
        session={issuerSession}
        onContinue={() => {
          setIssuerSession(null)
          void refresh()
        }}
      />
    )
  }
  return (
    <PasswordStep
      key={`${view.email}|${view.notice ?? ''}`}
      initialEmail={view.email}
      notice={view.notice}
      onIssuerPending={setIssuerSession}
    />
  )
}

export function SignInFlow() {
  const { status, session } = useSession()
  if (status === 'pending_enrollment' && session) {
    return (
      <AuthLayout reached={1}>
        <EnrollStep session={session} />
      </AuthLayout>
    )
  }
  if (status === 'pending_mfa' && session) {
    return (
      <AuthLayout reached={1}>
        <VerifyStep session={session} />
      </AuthLayout>
    )
  }
  return (
    <AuthLayout reached={0}>
      <SignedOutFlow />
    </AuthLayout>
  )
}
