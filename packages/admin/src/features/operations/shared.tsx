import {
  MAX_PASSWORD_UNITS,
  credentialTokenSchema,
  validatePassword,
  type PasswordValidation,
} from '@ayumi-cx/core'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import { Icon, Notice, TextField, cx, describeError, uiMessages } from '../../ui/index.js'
import { operationsMessages } from './messages.js'

export const REDEEM_PATH = '/redeem'

export function tokenFromSearch(search: string): string | null {
  const token = new URLSearchParams(search).get('token')
  if (token === null) return null
  return credentialTokenSchema.safeParse(token).success ? token : ''
}

export function useRedeemToken(): string | null {
  const location = useLocation()
  if (location.pathname !== REDEEM_PATH) return null
  return tokenFromSearch(location.search)
}

export interface ActionState {
  busy: boolean
  error: unknown
}

export function useAction<A extends unknown[], R>(
  action: (...args: A) => Promise<R>,
): ActionState & { run: (...args: A) => Promise<R | undefined>; reset: () => void } {
  const [state, setState] = useState<ActionState>({ busy: false, error: null })
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const run = useCallback(
    async (...args: A) => {
      setState({ busy: true, error: null })
      try {
        const result = await action(...args)
        if (mounted.current) setState({ busy: false, error: null })
        return result
      } catch (error) {
        if (mounted.current) setState({ busy: false, error })
        return undefined
      }
    },
    [action],
  )
  const reset = useCallback(() => {
    setState({ busy: false, error: null })
  }, [])
  return { ...state, run, reset }
}

export function credentialLink(token: string, location: Pick<Location, 'origin' | 'pathname'>): string {
  return `${location.origin}${location.pathname}#/redeem?token=${encodeURIComponent(token)}`
}

export function ActionError({ error }: { error: unknown }) {
  const ui = useMessages(uiMessages)
  if (error === null || error === undefined) return null
  return (
    <Notice tone="danger" urgent>
      {describeError(error, ui)}
    </Notice>
  )
}

type PasswordProblem = Extract<PasswordValidation, { valid: false }>['reason'] | 'mismatch'

export function passwordProblem(
  password: string,
  confirmation: string,
  email: string,
): PasswordProblem | null {
  const checked = validatePassword(password, email)
  if (!checked.valid) return checked.reason
  return password === confirmation ? null : 'mismatch'
}

const PROBLEM_KEYS = {
  too_short: 'passwordTooShort',
  too_long: 'passwordTooLong',
  not_well_formed: 'passwordNotWellFormed',
  contains_reserved_word: 'passwordReservedWord',
  contains_email: 'passwordContainsEmail',
  too_few_distinct_characters: 'passwordFewDistinct',
  mismatch: 'passwordMismatch',
} as const

export function PasswordFields({
  email,
  password,
  confirmation,
  onPasswordChange,
  onConfirmationChange,
  label,
}: {
  email: string
  password: string
  confirmation: string
  onPasswordChange: (value: string) => void
  onConfirmationChange: (value: string) => void
  label?: string
}) {
  const m = useMessages(operationsMessages)
  const problem = passwordProblem(password, confirmation, email)
  const passwordError =
    password === '' || problem === null || problem === 'mismatch' ? null : m[PROBLEM_KEYS[problem]]
  const confirmationError = confirmation !== '' && problem === 'mismatch' ? m.passwordMismatch : null
  return (
    <>
      <TextField
        label={label ?? m.newPassword}
        hint={m.passwordRules}
        type="password"
        autoComplete="new-password"
        required
        maxLength={MAX_PASSWORD_UNITS}
        value={password}
        error={passwordError}
        onChange={(event) => {
          onPasswordChange(event.target.value)
        }}
      />
      <TextField
        label={m.confirmPassword}
        type="password"
        autoComplete="new-password"
        required
        maxLength={MAX_PASSWORD_UNITS}
        value={confirmation}
        error={confirmationError}
        onChange={(event) => {
          onConfirmationChange(event.target.value)
        }}
      />
    </>
  )
}

export function IssuerNotice({
  issuedBy,
  issuedByName,
  issuedAt,
}: {
  issuedBy?: string
  issuedByName?: string
  issuedAt?: string
}) {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  if (issuedBy === undefined) return null
  return (
    <div data-issuer-notice="">
      <Notice tone="warning" title={m.issuerTitle}>
        <p>
          {interpolate(m.issuerText, {
            issuer:
              issuedByName === undefined
                ? issuedBy
                : interpolate(m.issuerNamed, { name: issuedByName, id: issuedBy }),
            time: issuedAt === undefined ? m.unknownTime : format.dateTime(issuedAt),
          })}
        </p>
        <p className="mt-1">{m.issuerAdvice}</p>
      </Notice>
    </div>
  )
}

const ACKNOWLEDGED_ISSUES_KEY = 'ayumi-admin:issuer-acknowledged'
const MAX_ACKNOWLEDGED = 20

function readAcknowledged(): string[] {
  try {
    const raw = window.localStorage.getItem(ACKNOWLEDGED_ISSUES_KEY)
    const parsed: unknown = raw === null ? [] : JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

function issueKey(operatorId: string, issuedAt: string | undefined): string {
  return `${operatorId}@${issuedAt ?? ''}`
}

export function issuerAcknowledged(operatorId: string, issuedAt: string | undefined): boolean {
  return readAcknowledged().includes(issueKey(operatorId, issuedAt))
}

export function acknowledgeIssuer(operatorId: string, issuedAt: string | undefined): void {
  const key = issueKey(operatorId, issuedAt)
  const next = [key, ...readAcknowledged().filter((entry) => entry !== key)].slice(0, MAX_ACKNOWLEDGED)
  try {
    window.localStorage.setItem(ACKNOWLEDGED_ISSUES_KEY, JSON.stringify(next))
  } catch {
    return
  }
}

export function StepCard({
  title,
  corner,
  children,
}: {
  title: string
  corner?: ReactNode
  children: ReactNode
}) {
  return (
    <div>
      {corner ? <div className="absolute top-4 right-4 md:top-6 md:right-6">{corner}</div> : null}
      <h1 className="text-2xl leading-8 font-semibold text-ink">{title}</h1>
      <div className="mt-5 flex flex-col gap-4">{children}</div>
    </div>
  )
}

export function Avatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-[26px] shrink-0 place-items-center rounded-full bg-ink text-xs font-semibold text-canvas"
    >
      {(Array.from(name.trim())[0] ?? '?').toUpperCase()}
    </span>
  )
}

export type MarkTone = 'ok' | 'off' | 'alert' | 'warn'

const MARK_WORD_CLASSES: Record<MarkTone, string> = {
  ok: 'text-ink',
  off: 'text-muted',
  alert: 'text-danger',
  warn: 'text-warning',
}

export function StateMark({ tone, children }: { tone: MarkTone; children: ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-[13px] leading-5', MARK_WORD_CLASSES[tone])}>
      {tone === 'alert' || tone === 'warn' ? (
        <Icon name="alert" size={14} />
      ) : (
        <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" className="shrink-0">
          {tone === 'ok' ? (
            <circle cx="5" cy="5" r="4" className="fill-success" />
          ) : (
            <circle cx="5" cy="5" r="3.5" fill="none" strokeWidth="1.4" className="stroke-line-strong" />
          )}
        </svg>
      )}
      {children}
    </span>
  )
}

export function Section({
  id,
  title,
  description,
  split = false,
  children,
}: {
  id: string
  title: string
  description?: string
  split?: boolean
  children: ReactNode
}) {
  const heading = (
    <div className="min-w-0">
      <h2 id={`${id}-title`} className="text-[17px] leading-6 font-semibold text-ink">
        {title}
      </h2>
      {description ? <p className="mt-1 text-[13px] leading-5 text-muted">{description}</p> : null}
    </div>
  )
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={cx(
        'scroll-mt-4 border-t-2 border-ink pt-4',
        split && 'grid gap-x-8 gap-y-4 md:grid-cols-[240px_minmax(0,1fr)]',
      )}
    >
      {heading}
      <div className={split ? 'min-w-0' : 'mt-4'}>{children}</div>
    </section>
  )
}

export function useCopy(value: string) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  async function copy() {
    try {
      await window.navigator.clipboard.writeText(value)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }
  return { status, copy }
}
