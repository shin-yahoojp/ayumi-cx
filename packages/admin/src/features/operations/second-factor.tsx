import {
  mfaConfirmRequestSchema,
  mfaConfirmResponseSchema,
  mfaEnrollResponseSchema,
  type MfaEnrollResponse,
  type PasskeyRegistrationResponse,
} from '@ayumi-cx/core'
import { useCallback, useId, useState, type SyntheticEvent } from 'react'
import {
  PasskeyPromptError,
  fetchSession,
  isApiError,
  registerPasskey,
  useApiClient,
  type ApiClient,
} from '../../api/index.js'
import { useSession } from '../../app/session-provider.js'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, Checkbox, CopyField, Field, Notice, Steps, TextField, TextInput } from '../../ui/index.js'
import { operationsMessages } from './messages.js'
import { QrCode } from './qr/qr-code.js'
import { ActionError, useAction } from './shared.js'

export class WrongCodeError extends Error {
  constructor() {
    super('The code is not correct')
    this.name = 'WrongCodeError'
  }
}

export class SessionGoneError extends Error {
  constructor() {
    super('The session ended')
    this.name = 'SessionGoneError'
  }
}

export async function submitCode<T>(client: ApiClient, call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (!isApiError(error)) throw error
    if (error.status === 0 && error.code === 'validation_failed') throw new WrongCodeError()
    const rejected = error.status === 401 || (error.status === 400 && error.code === 'validation_failed')
    if (!rejected) throw error
    const session = await fetchSession(client)
    if (session === null) throw new SessionGoneError()
    throw new WrongCodeError()
  }
}

export function normalizeCode(code: string): string {
  return code.trim()
}

export function CodeError({ error }: { error: unknown }) {
  const m = useMessages(operationsMessages)
  if (error instanceof WrongCodeError) {
    return (
      <Notice tone="danger" urgent>
        {m.codeWrong}
      </Notice>
    )
  }
  if (error instanceof SessionGoneError) {
    return (
      <Notice tone="danger" urgent>
        {m.sessionGone}
      </Notice>
    )
  }
  return <ActionError error={error} />
}

export function CodeField({
  label,
  hint,
  value,
  onChange,
  recovery = false,
}: {
  label: string
  hint?: string
  value: string
  onChange: (value: string) => void
  recovery?: boolean
}) {
  return (
    <Field label={label} {...(hint ? { hint } : {})} required>
      {(control) => (
        <TextInput
          {...control}
          autoComplete="one-time-code"
          inputMode={recovery ? 'text' : 'numeric'}
          spellCheck={false}
          maxLength={40}
          value={value}
          className={recovery ? 'font-mono' : 'font-mono tracking-[0.2em]'}
          onChange={(event) => {
            onChange(event.target.value)
          }}
        />
      )}
    </Field>
  )
}

export function EnrollSteps({ current }: { current: 0 | 1 | 2 }) {
  const m = useMessages(operationsMessages)
  return (
    <Steps
      size="md"
      current={current}
      steps={[
        { id: 'scan', label: m.enrollStepScan },
        { id: 'code', label: m.enrollStepCode },
        { id: 'recovery', label: m.enrollStepRecovery },
      ]}
    />
  )
}

export function RecoveryCodes({ codes, onDone }: { codes: readonly string[]; onDone: () => void }) {
  const m = useMessages(operationsMessages)
  const [stored, setStored] = useState(false)
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4" data-recovery-codes="">
      <h2 id={headingId} className="text-base font-semibold text-ink">
        {m.recoveryCodesTitle}
      </h2>
      <Notice tone="warning">{m.recoveryCodesOnce}</Notice>
      <ol className="grid grid-cols-2 gap-2 font-mono text-sm" aria-label={m.recoveryCodesTitle}>
        {codes.map((code) => (
          <li key={code} className="rounded border border-line bg-subtle px-2 py-1">
            {code}
          </li>
        ))}
      </ol>
      <CopyField label={m.recoveryCodesCopy} value={codes.join('\n')} multiline />
      <Checkbox label={m.recoveryCodesStored} checked={stored} onChange={setStored} />
      <Button variant="primary" disabled={!stored} onClick={onDone}>
        {m.continue}
      </Button>
    </section>
  )
}

function EnrollmentSecret({ enrollment }: { enrollment: MfaEnrollResponse }) {
  const m = useMessages(operationsMessages)
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink">{m.enrollScan}</p>
      <QrCode text={enrollment.otpauthUri} label={m.enrollQrLabel} />
      <CopyField label={m.enrollSecret} value={enrollment.secret} hint={m.enrollSecretHint} />
    </div>
  )
}

export function EnrollmentPanel({
  pending,
  onConfirmed,
  onCancel,
}: {
  pending: boolean
  onConfirmed: (recoveryCodes: string[]) => void
  onCancel?: () => void
}) {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const { endSession, status } = useSession()
  const fullSession = status === 'full'
  const [enrollment, setEnrollment] = useState<MfaEnrollResponse | null>(null)
  const [code, setCode] = useState('')

  const enroll = useAction(
    useCallback(() => client.post('/auth/mfa/enroll', undefined, mfaEnrollResponseSchema), [client]),
  )
  const confirm = useAction(
    useCallback(
      (value: string) =>
        submitCode(client, () =>
          client.post('/auth/mfa/confirm', { code: value }, mfaConfirmResponseSchema, {
            ...(fullSession ? { endSessionOn401: false } : { access: 'public' }),
            bodySchema: mfaConfirmRequestSchema,
          }),
        ),
      [client, fullSession],
    ),
  )

  async function start() {
    const result = await enroll.run()
    if (result) setEnrollment(result)
  }

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (confirm.busy) return
    const result = await confirm.run(normalizeCode(code))
    setCode('')
    if (result) {
      setEnrollment(null)
      onConfirmed(result.recoveryCodes)
      return
    }
  }

  if (confirm.error instanceof SessionGoneError) {
    return (
      <div className="flex flex-col gap-3">
        <CodeError error={confirm.error} />
        <Button
          onClick={() => {
            endSession('expired')
          }}
        >
          {m.signInAgain}
        </Button>
      </div>
    )
  }

  if (enrollment === null) {
    return (
      <div className="flex flex-col gap-3">
        {pending ? <EnrollSteps current={0} /> : null}
        <p className="text-sm text-muted">{pending ? m.enrollRequired : m.enrollIntro}</p>
        <ActionError error={enroll.error} />
        <div className="flex gap-2">
          <Button
            variant="primary"
            loading={enroll.busy}
            onClick={() => {
              void start()
            }}
          >
            {m.enrollStart}
          </Button>
          {onCancel ? <Button onClick={onCancel}>{m.cancel}</Button> : null}
        </div>
      </div>
    )
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        void submit(event)
      }}
    >
      {pending ? <EnrollSteps current={code.trim() === '' ? 0 : 1} /> : null}
      <EnrollmentSecret enrollment={enrollment} />
      <CodeField label={m.enrollCode} hint={m.enrollCodeHint} value={code} onChange={setCode} />
      <CodeError error={confirm.error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" loading={confirm.busy} disabled={code.trim().length < 6}>
          {m.enrollConfirm}
        </Button>
        {onCancel ? (
          <Button
            onClick={() => {
              setEnrollment(null)
              onCancel()
            }}
          >
            {m.cancel}
          </Button>
        ) : null}
      </div>
    </form>
  )
}

export function PasskeyError({ error }: { error: unknown }) {
  const m = useMessages(operationsMessages)
  let problem: string | null = null
  if (error instanceof PasskeyPromptError) {
    const byReason = {
      cancelled: m.passkeyCancelled,
      already_registered: m.passkeyAlreadyRegistered,
      unsupported: m.passkeyUnsupported,
      failed: m.passkeyFailed,
    } as const
    problem = byReason[error.reason]
  } else if (error instanceof WrongCodeError) {
    problem = m.passkeyRejected
  } else if (isApiError(error) && error.code === 'already_exists') {
    problem = m.passkeyAlreadyRegistered
  } else if (isApiError(error) && error.code === 'limit_exceeded') {
    problem = m.passkeyLimit
  }
  if (problem === null) return <CodeError error={error} />
  return (
    <Notice tone="danger" urgent>
      {problem}
    </Notice>
  )
}

export function PasskeyRegistration({
  pending,
  number,
  onRegistered,
  onCancel,
}: {
  pending: boolean
  number: number
  onRegistered: (result: PasskeyRegistrationResponse) => void
  onCancel?: () => void
}) {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const { endSession } = useSession()
  const [name, setName] = useState(() => interpolate(m.passkeyDefaultName, { number }))
  const [missing, setMissing] = useState(false)
  const register = useAction(
    useCallback(
      (value: string) =>
        submitCode(client, () =>
          registerPasskey(client, value, pending ? { access: 'public' } : { endSessionOn401: false }),
        ),
      [client, pending],
    ),
  )

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (register.busy) return
    const value = name.trim()
    if (value === '') {
      setMissing(true)
      return
    }
    const result = await register.run(value)
    if (result) onRegistered(result)
  }

  if (register.error instanceof SessionGoneError) {
    return (
      <div className="flex flex-col gap-3">
        <CodeError error={register.error} />
        <Button
          onClick={() => {
            endSession('expired')
          }}
        >
          {m.signInAgain}
        </Button>
      </div>
    )
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        void submit(event)
      }}
    >
      <p className="text-sm text-muted">{m.passkeyRegisterIntro}</p>
      <TextField
        label={m.passkeyName}
        hint={m.passkeyNameHint}
        error={missing ? m.passkeyNameRequired : null}
        required
        maxLength={64}
        value={name}
        onChange={(event) => {
          setName(event.target.value)
          setMissing(false)
        }}
      />
      <PasskeyError error={register.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" loading={register.busy}>
          {m.enrollWithPasskey}
        </Button>
        {onCancel ? <Button onClick={onCancel}>{m.cancel}</Button> : null}
      </div>
    </form>
  )
}
