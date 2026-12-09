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
import {
  fetchSession,
  finishSingleSignOn,
  isApiError,
  login,
  passkeyProof,
  passkeysAvailable,
  startSingleSignOn,
  useApiClient,
} from '../../api/index.js'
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
  PasskeyError,
  PasskeyRegistration,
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

function useAfterSignIn(onIssuerPending: (session: SessionResponse) => void) {
  const client = useApiClient()
  const { refresh } = useSession()
  return async (state: SessionResponse['state']) => {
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
}

interface SsoReturn {
  readonly code: string | null
  readonly state: string | null
  readonly cancelled: boolean
}

function readSsoReturn(): SsoReturn | null {
  const params = new URLSearchParams(window.location.search)
  const code = params.get('code')
  const state = params.get('state')
  const cancelled = params.has('error')
  if (code === null && state === null && !cancelled) return null
  return { code, state, cancelled: cancelled || code === null || state === null }
}

type OperationsText = ReturnType<typeof useMessages<(typeof operationsMessages)['en']>>
type UiText = ReturnType<typeof useMessages<(typeof uiMessages)['en']>>

function ssoProblem(caught: unknown, m: OperationsText, ui: UiText): string {
  if (isApiError(caught) && (caught.status === 401 || caught.code === 'validation_failed'))
    return m.ssoRefused
  if (isApiError(caught) && caught.status === 503) return m.ssoUnreachable
  return describeError(caught, ui)
}

function isNavigable(address: string): boolean {
  if (!URL.canParse(address)) return false
  const { protocol } = new URL(address)
  return protocol === 'https:' || protocol === 'http:'
}

function SsoReturnStep({
  ssoReturn,
  onProblem,
  onIssuerPending,
}: {
  ssoReturn: SsoReturn
  onProblem: (problem: string) => void
  onIssuerPending: (session: SessionResponse) => void
}) {
  const m = useMessages(operationsMessages)
  const ui = useMessages(uiMessages)
  const client = useApiClient()
  const afterSignIn = useAfterSignIn(onIssuerPending)
  const sent = useRef(false)

  useEffect(() => {
    if (sent.current) return
    sent.current = true
    // SEC-27: the code leaves the address bar and the history before it is sent.
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${window.location.hash}`,
    )
    const { code, state } = ssoReturn
    if (ssoReturn.cancelled || code === null || state === null) {
      onProblem(m.ssoCancelled)
      return
    }
    finishSingleSignOn(client, { code, state }).then(
      (result) => afterSignIn(result.state),
      (caught: unknown) => {
        onProblem(ssoProblem(caught, m, ui))
      },
    )
  })

  return (
    <StepCard title={m.signInTitle}>
      <p className="text-sm text-muted" role="status">
        {m.ssoWorking}
      </p>
      <Skeleton lines={2} />
    </StepCard>
  )
}

function SingleSignOnButton({ onProblem }: { onProblem: (problem: string | null) => void }) {
  const m = useMessages(operationsMessages)
  const ui = useMessages(uiMessages)
  const client = useApiClient()
  const [busy, setBusy] = useState(false)

  async function start() {
    setBusy(true)
    onProblem(null)
    try {
      const { authorizationUrl } = await startSingleSignOn(client)
      if (!isNavigable(authorizationUrl)) throw new Error('the authorization address is not a web address')
      window.location.assign(authorizationUrl)
    } catch (caught) {
      onProblem(ssoProblem(caught, m, ui))
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="primary"
        loading={busy}
        className="w-full"
        onClick={() => {
          void start()
        }}
      >
        {m.ssoSignIn}
      </Button>
      <p className="text-sm text-muted">{m.ssoIntro}</p>
    </div>
  )
}

function PasswordStep({
  initialEmail,
  notice,
  problem,
  onIssuerPending,
}: {
  initialEmail: string
  notice: string | null
  problem: string | null
  onIssuerPending: (session: SessionResponse) => void
}) {
  const m = useMessages(operationsMessages)
  const ui = useMessages(uiMessages)
  const client = useApiClient()
  const { meta } = useSession()
  const singleSignOn = meta?.singleSignOn === 'on'
  const passwordOff = meta?.passwordSignIn === 'off'
  const [showPassword, setShowPassword] = useState(!passwordOff)
  const [ssoError, setSsoError] = useState<string | null>(problem)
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
  const afterLogin = useAfterSignIn(onIssuerPending)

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
      {notice ? <Notice tone="success">{notice}</Notice> : null}
      {ssoError ? (
        <Notice tone="danger" urgent>
          {ssoError}
        </Notice>
      ) : null}
      {singleSignOn ? <SingleSignOnButton onProblem={setSsoError} /> : null}
      {passwordOff ? <p className="text-sm text-muted">{m.passwordSignInOff}</p> : null}
      {showPassword ? (
        <p className="text-sm text-muted">{singleSignOn && !passwordOff ? m.ssoOr : m.signInIntro}</p>
      ) : (
        <div>
          <Button
            variant="ghost"
            onClick={() => {
              setShowPassword(true)
            }}
          >
            {m.showRecoveryPassword}
          </Button>
        </div>
      )}
      {showPassword ? (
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
          <Button
            type="submit"
            variant={singleSignOn ? 'secondary' : 'primary'}
            loading={busy}
            className="w-full"
          >
            {m.signIn}
          </Button>
        </form>
      ) : null}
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

type VerifyMethod = 'passkey' | 'totp' | 'recovery'

function verifyMethods(session: SessionResponse): VerifyMethod[] {
  const { secondFactors } = session.operator
  const methods: VerifyMethod[] = []
  if (secondFactors.passkeys > 0 && passkeysAvailable()) methods.push('passkey')
  if (secondFactors.totp) methods.push('totp')
  methods.push('recovery')
  return methods
}

function VerifyStep({ session }: { session: SessionResponse }) {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const { refresh, endSession } = useSession()
  const [methods] = useState(() => verifyMethods(session))
  const [method, setMethod] = useState<VerifyMethod>(methods[0] ?? 'recovery')
  const [code, setCode] = useState('')
  const verify = useAction(
    useCallback(
      (value: string | null) =>
        submitCode(client, async () => {
          const body =
            value === null ? { passkey: await passkeyProof(client, { access: 'public' }) } : { code: value }
          return client.post('/auth/mfa/verify', body, mfaVerifyResponseSchema, {
            access: 'public',
            bodySchema: mfaVerifyRequestSchema,
          })
        }),
      [client],
    ),
  )
  const { operator } = session
  const labels: Record<VerifyMethod, string> = {
    passkey: m.usePasskey,
    totp: m.useAuthenticator,
    recovery: m.useRecoveryCode,
  }
  const intros: Record<VerifyMethod, string> = {
    passkey: m.verifyPasskeyIntro,
    totp: m.verifyIntro,
    recovery: m.verifyRecoveryIntro,
  }

  async function finish(value: string | null) {
    const result = await verify.run(value)
    if (!result) return
    acknowledgeIssuer(operator.id, operator.credentialsIssuedAt)
    await refresh()
  }

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (verify.busy) return
    const value = normalizeCode(code)
    setCode('')
    await finish(value)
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
      <p className="text-sm text-muted">{intros[method]}</p>
      {method === 'passkey' ? (
        <div className="flex flex-col gap-4">
          <PasskeyError error={verify.error} />
          <Button
            variant="primary"
            loading={verify.busy}
            className="w-full"
            onClick={() => {
              if (!verify.busy) void finish(null)
            }}
          >
            {m.verifyWithPasskey}
          </Button>
        </div>
      ) : (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            void submit(event)
          }}
        >
          <CodeField
            key={method}
            label={method === 'recovery' ? m.recoveryCode : m.authenticatorCode}
            value={code}
            onChange={setCode}
            recovery={method === 'recovery'}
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
      )}
      <div className="flex flex-col items-start">
        {methods
          .filter((other) => other !== method)
          .map((other) => (
            <Button
              key={other}
              variant="ghost"
              onClick={() => {
                setMethod(other)
                setCode('')
                verify.reset()
              }}
            >
              {labels[other]}
            </Button>
          ))}
      </div>
    </StepCard>
  )
}

function EnrollStep({ session }: { session: SessionResponse }) {
  const m = useMessages(operationsMessages)
  const { refresh } = useSession()
  const [codes, setCodes] = useState<string[] | null>(null)
  const [withPasskey, setWithPasskey] = useState(passkeysAvailable)
  const { operator } = session

  function finish() {
    setCodes(null)
    acknowledgeIssuer(operator.id, operator.credentialsIssuedAt)
    void refresh()
  }

  if (codes !== null) {
    return (
      <StepCard title={m.enrollTitle} corner={<SignOutButton />}>
        {withPasskey ? null : <EnrollSteps current={2} />}
        <RecoveryCodes codes={codes} onDone={finish} />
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
      {withPasskey ? (
        <>
          <p className="text-sm text-muted">{m.enrollRequiredChoice}</p>
          <PasskeyRegistration
            pending
            number={operator.secondFactors.passkeys + 1}
            onRegistered={(result) => {
              if (result.recoveryCodes) setCodes(result.recoveryCodes)
              else finish()
            }}
          />
          <div>
            <Button
              variant="ghost"
              onClick={() => {
                setWithPasskey(false)
              }}
            >
              {m.enrollWithApp}
            </Button>
          </div>
        </>
      ) : (
        <>
          <EnrollmentPanel pending onConfirmed={setCodes} />
          {passkeysAvailable() ? (
            <div>
              <Button
                variant="ghost"
                onClick={() => {
                  setWithPasskey(true)
                }}
              >
                {m.enrollWithPasskeyInstead}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </StepCard>
  )
}

interface PasswordView {
  email: string
  notice: string | null
  problem: string | null
}

function SignedOutFlow() {
  const m = useMessages(operationsMessages)
  const navigate = useNavigate()
  const { refresh } = useSession()
  const urlToken = useRedeemToken()
  const [token, setToken] = useState<string | null>(urlToken)
  const [view, setView] = useState<PasswordView>({ email: '', notice: null, problem: null })
  const [issuerSession, setIssuerSession] = useState<SessionResponse | null>(null)
  const [ssoReturn, setSsoReturn] = useState<SsoReturn | null>(readSsoReturn)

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
            setView(
              email === null
                ? { email: '', notice: null, problem: null }
                : { email, notice: m.redeemDone, problem: null },
            )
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
  if (ssoReturn !== null) {
    return (
      <SsoReturnStep
        ssoReturn={ssoReturn}
        onIssuerPending={setIssuerSession}
        onProblem={(problem) => {
          setSsoReturn(null)
          setView({ email: '', notice: null, problem })
        }}
      />
    )
  }
  return (
    <PasswordStep
      key={`${view.email}|${view.notice ?? ''}|${view.problem ?? ''}`}
      initialEmail={view.email}
      notice={view.notice}
      problem={view.problem}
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
