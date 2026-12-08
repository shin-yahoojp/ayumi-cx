import {
  operatorSessionsResponseSchema,
  passwordChangeRequestSchema,
  recoveryCodesResponseSchema,
  type OperatorSession,
} from '@ayumi-cx/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState, type SyntheticEvent } from 'react'
import { apiPath, useApiClient } from '../../api/index.js'
import { shellMessages } from '../../app/messages.js'
import { useSession } from '../../app/session-provider.js'
import { useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  ErrorState,
  Notice,
  PageHeader,
  RelativeTime,
  Skeleton,
  useToast,
} from '../../ui/index.js'
import { operationsMessages } from './messages.js'
import { EnrollmentPanel, RecoveryCodes } from './second-factor.js'
import {
  ActionError,
  IssuerNotice,
  PasswordFields,
  Section,
  StateMark,
  passwordProblem,
  useAction,
} from './shared.js'

export const SESSIONS_QUERY_KEY = ['auth', 'sessions'] as const

function ProfileCard() {
  const m = useMessages(operationsMessages)
  const shell = useMessages(shellMessages)
  const { session } = useSession()
  if (!session) return null
  const { operator } = session
  return (
    <Section id="account-profile" title={m.profileCaption} split>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="text-muted">{m.name}</dt>
        <dd className="text-ink">{operator.displayName}</dd>
        <dt className="text-muted">{m.email}</dt>
        <dd className="text-ink">{operator.email}</dd>
        <dt className="text-muted">{m.role}</dt>
        <dd className="text-ink">{shell[`role_${operator.role}`]}</dd>
        <dt className="text-muted">{m.secondFactor}</dt>
        <dd className="text-ink">
          {operator.mfaEnrolled ? (
            <StateMark tone="ok">{m.enrolled}</StateMark>
          ) : (
            <StateMark tone="alert">{m.notEnrolled}</StateMark>
          )}
        </dd>
      </dl>
      <div className="mt-4">
        <IssuerNotice
          issuedBy={operator.credentialsIssuedBy}
          issuedByName={operator.credentialsIssuedByName}
          issuedAt={operator.credentialsIssuedAt}
        />
      </div>
    </Section>
  )
}

function PasswordCard() {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const queryClient = useQueryClient()
  const toast = useToast()
  const { session } = useSession()
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const change = useAction(
    useCallback(
      async (newPassword: string) => {
        await client.requestNoContent('POST', '/auth/password', {
          body: { newPassword },
          bodySchema: passwordChangeRequestSchema,
        })
        return true
      },
      [client],
    ),
  )
  const email = session?.operator.email ?? ''
  const problem = passwordProblem(password, confirmation, email)

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (change.busy || problem !== null) return
    const before = password
    setPassword('')
    setConfirmation('')
    const done = await change.run(before)
    if (done !== true) return
    await queryClient.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY })
    toast.show({ message: m.passwordChanged, tone: 'success' })
  }

  return (
    <Section id="account-password" title={m.passwordTitle} description={m.passwordIntro} split>
      <form
        noValidate
        className="flex max-w-md flex-col gap-4"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <PasswordFields
          email={email}
          password={password}
          confirmation={confirmation}
          onPasswordChange={setPassword}
          onConfirmationChange={setConfirmation}
        />
        <ActionError error={change.error} />
        <div>
          <Button type="submit" variant="primary" loading={change.busy} disabled={problem !== null}>
            {m.passwordSubmit}
          </Button>
        </div>
      </form>
    </Section>
  )
}

type FactorView = 'idle' | 'enroll' | 'confirm_codes' | 'confirm_disable'

function SecondFactorCard() {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const queryClient = useQueryClient()
  const toast = useToast()
  const { session, meta, refresh } = useSession()
  const [view, setView] = useState<FactorView>('idle')
  const [codes, setCodes] = useState<string[] | null>(null)
  const enrolled = session?.operator.mfaEnrolled ?? false
  const optional = meta?.mfa === 'optional'

  const regenerate = async () => {
    const result = await client.post('/auth/mfa/recovery-codes', undefined, recoveryCodesResponseSchema)
    setView('idle')
    setCodes(result.recoveryCodes)
  }
  const disable = async () => {
    await client.requestNoContent('POST', '/auth/mfa/disable')
    setView('idle')
    await refresh()
    await queryClient.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY })
    toast.show({ message: m.factorDisabled, tone: 'warning' })
  }

  if (codes !== null) {
    return (
      <Section id="account-second-factor" title={m.secondFactor} split>
        <RecoveryCodes
          codes={codes}
          onDone={() => {
            setCodes(null)
          }}
        />
      </Section>
    )
  }

  if (view === 'enroll') {
    return (
      <Section id="account-second-factor" title={enrolled ? m.factorReplaceTitle : m.factorSetUpTitle} split>
        {enrolled ? <Notice tone="warning">{m.factorReplaceConsequence}</Notice> : null}
        <div className="mt-4">
          <EnrollmentPanel
            pending={false}
            onConfirmed={(recoveryCodes) => {
              setView('idle')
              setCodes(recoveryCodes)
              void refresh()
              void queryClient.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY })
            }}
            onCancel={() => {
              setView('idle')
            }}
          />
        </div>
      </Section>
    )
  }

  return (
    <Section id="account-second-factor" title={m.secondFactor} split>
      <p className="text-sm text-muted">{enrolled ? m.factorEnrolledText : m.factorMissingText}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          variant={enrolled ? 'secondary' : 'primary'}
          onClick={() => {
            setView('enroll')
          }}
        >
          {enrolled ? m.factorReplace : m.factorSetUp}
        </Button>
        {enrolled ? (
          <Button
            onClick={() => {
              setView('confirm_codes')
            }}
          >
            {m.factorNewCodes}
          </Button>
        ) : null}
        {enrolled && optional ? (
          <Button
            onClick={() => {
              setView('confirm_disable')
            }}
          >
            {m.factorDisable}
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={view === 'confirm_codes'}
        title={m.factorNewCodes}
        consequence={m.factorNewCodesConsequence}
        confirmLabel={m.factorNewCodesConfirm}
        tone="primary"
        onConfirm={regenerate}
        onCancel={() => {
          setView('idle')
        }}
      />
      <ConfirmDialog
        open={view === 'confirm_disable'}
        title={m.factorDisable}
        consequence={m.factorDisableConsequence}
        confirmLabel={m.factorDisableConfirm}
        tone="danger"
        onConfirm={disable}
        onCancel={() => {
          setView('idle')
        }}
      />
    </Section>
  )
}

function SessionsCard() {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  const client = useApiClient()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [revoking, setRevoking] = useState<OperatorSession | null>(null)
  const query = useQuery({
    queryKey: SESSIONS_QUERY_KEY,
    queryFn: ({ signal }) => client.get('/auth/sessions', operatorSessionsResponseSchema, { signal }),
  })

  const revoke = async () => {
    if (!revoking) return
    await client.requestNoContent('DELETE', apiPath`/auth/sessions/${revoking.id}`)
    setRevoking(null)
    await queryClient.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY })
    toast.show({ message: m.sessionRevoked, tone: 'success' })
  }

  let body
  if (query.isPending) body = <Skeleton lines={3} label={m.sessionsCaption} />
  else if (query.isError) {
    body = (
      <ErrorState
        error={query.error}
        onRetry={() => {
          void query.refetch()
        }}
      />
    )
  } else {
    body = (
      <DataTable<OperatorSession>
        caption={m.sessionsCaption}
        captionHidden
        cardsBelowMd
        rows={query.data.items}
        rowKey={(row) => row.id}
        columns={[
          {
            id: 'started',
            header: m.sessionStarted,
            rowHeader: true,
            cell: (row) => (
              <span className="flex items-center gap-2">
                <RelativeTime value={row.createdAt} />
                {row.current ? <Badge tone="accent">{m.sessionCurrent}</Badge> : null}
              </span>
            ),
          },
          {
            id: 'lastSeen',
            header: m.sessionLastSeen,
            cell: (row) => <RelativeTime value={row.lastSeenAt} />,
          },
          { id: 'expires', header: m.sessionExpires, cell: (row) => <RelativeTime value={row.expiresAt} /> },
          {
            id: 'actions',
            header: m.actions,
            align: 'end',
            cardCorner: true,
            cell: (row) =>
              row.current ? null : (
                <Button
                  size="sm"
                  aria-label={`${m.sessionRevoke} — ${format.dateTime(row.createdAt)}`}
                  onClick={() => {
                    setRevoking(row)
                  }}
                >
                  {m.sessionRevoke}
                </Button>
              ),
          },
        ]}
      />
    )
  }

  return (
    <Section id="account-sessions" title={m.sessionsCaption} split>
      {body}
      <ConfirmDialog
        open={revoking !== null}
        title={m.sessionRevoke}
        consequence={m.sessionRevokeConsequence}
        confirmLabel={m.sessionRevoke}
        tone="danger"
        onConfirm={revoke}
        onCancel={() => {
          setRevoking(null)
        }}
      />
    </Section>
  )
}

export function AccountScreen() {
  const m = useMessages(operationsMessages)
  return (
    <>
      <PageHeader title={m.accountTitle} description={m.accountIntro} />
      <div className="flex flex-col gap-10">
        <ProfileCard />
        <PasswordCard />
        <SecondFactorCard />
        <SessionsCard />
      </div>
    </>
  )
}
