import {
  ROLES,
  canManageOperator,
  invitationRequestSchema,
  invitationResponseSchema,
  operatorPatchRequestSchema,
  operatorResponseSchema,
  operatorsResponseSchema,
  resetCredentialsResponseSchema,
  type Operator,
  type Role,
} from '@ayumi-cx/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type SyntheticEvent } from 'react'
import { apiPath, useApiClient } from '../../api/index.js'
import { useScreenIntent } from '../../app/command.js'
import { shellMessages } from '../../app/messages.js'
import { useSession } from '../../app/session-provider.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Badge,
  Button,
  ConfirmDialog,
  CopyField,
  DataTable,
  Dialog,
  EmptyState,
  ErrorState,
  Menu,
  Notice,
  PageHeader,
  RelativeTime,
  SelectField,
  Skeleton,
  TextField,
  useToast,
  type MenuItem,
} from '../../ui/index.js'
import { operationsMessages } from './messages.js'
import { ActionError, Avatar, StateMark, credentialLink, useAction } from './shared.js'

export const OPERATORS_QUERY_KEY = ['operations', 'operators'] as const

type Actor = { id: string; role: Role }

interface IssuedLink {
  kind: 'invitation' | 'reset'
  email: string
  link: string
  expiresAt: string
}

type PendingAction =
  | { type: 'role'; operator: Operator }
  | { type: 'disable' | 'enable' | 'reset' | 'withdraw'; operator: Operator }

function activeOwnerCount(operators: readonly Operator[]): number {
  return operators.filter((operator) => operator.role === 'owner' && operator.status === 'active').length
}

export function assignableRoles(
  actor: Actor,
  target: Operator | null,
  operators: readonly Operator[],
): Role[] {
  const activeOwners = activeOwnerCount(operators)
  return ROLES.filter((role) => {
    if (target === null) return canManageOperator(actor, null, { action: 'invite', role }).allowed
    if (role === target.role) return false
    return canManageOperator(actor, target, { action: 'change_role', role, activeOwners }).allowed
  })
}

export function allowedActions(actor: Actor, target: Operator, operators: readonly Operator[]) {
  const activeOwners = activeOwnerCount(operators)
  const allowed = (change: Parameters<typeof canManageOperator>[2]) =>
    canManageOperator(actor, target, change).allowed
  return {
    changeRole: target.status !== 'invited' && assignableRoles(actor, target, operators).length > 0,
    disable: target.status === 'active' && allowed({ action: 'disable', activeOwners }),
    enable: target.status === 'disabled' && allowed({ action: 'enable' }),
    reset: target.status === 'active' && allowed({ action: 'reset_credentials' }),
    withdraw: target.status === 'invited' && allowed({ action: 'withdraw_invitation' }),
  }
}

function IssuedLinkDialog({ issued, onClose }: { issued: IssuedLink | null; onClose: () => void }) {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  return (
    <Dialog
      open={issued !== null}
      onClose={onClose}
      title={issued?.kind === 'reset' ? m.resetLinkTitle : m.inviteLinkTitle}
      description={m.linkOnce}
      footer={
        <Button variant="primary" onClick={onClose}>
          {m.done}
        </Button>
      }
    >
      {issued ? (
        <div className="flex flex-col gap-3" data-issued-link="">
          <p className="text-sm text-ink">
            {interpolate(m.linkFor, { email: issued.email, time: format.dateTime(issued.expiresAt) })}
          </p>
          <CopyField label={m.linkLabel} value={issued.link} hint={m.linkHint} />
        </div>
      ) : null}
    </Dialog>
  )
}

function InviteDialog({
  open,
  roles,
  onClose,
  onInvited,
}: {
  open: boolean
  roles: readonly Role[]
  onClose: () => void
  onInvited: (issued: IssuedLink) => void
}) {
  const m = useMessages(operationsMessages)
  const shell = useMessages(shellMessages)
  const client = useApiClient()
  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [role, setRole] = useState<Role>(roles[0] ?? 'viewer')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)

  function close() {
    setEmail('')
    setDisplayName('')
    setError(null)
    onClose()
  }

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (busy) return
    const name = displayName.trim()
    const body = {
      email: email.trim().toLowerCase(),
      role: roles.includes(role) ? role : (roles[0] ?? 'viewer'),
      ...(name === '' ? {} : { displayName: name }),
    }
    setBusy(true)
    setError(null)
    try {
      const result = await client.post('/operators/invitations', body, invitationResponseSchema, {
        bodySchema: invitationRequestSchema,
      })
      setBusy(false)
      setEmail('')
      setDisplayName('')
      onInvited({
        kind: 'invitation',
        email: result.operator.email,
        link: credentialLink(result.token, window.location),
        expiresAt: result.expiresAt,
      })
    } catch (caught) {
      setBusy(false)
      setError(caught)
    }
  }

  return (
    <Dialog open={open} onClose={close} title={m.inviteTitle} description={m.inviteIntro}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <TextField
          label={m.email}
          type="email"
          required
          maxLength={254}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value)
          }}
        />
        <TextField
          label={m.displayName}
          hint={m.displayNameHint}
          maxLength={80}
          value={displayName}
          onChange={(event) => {
            setDisplayName(event.target.value)
          }}
        />
        <SelectField<Role>
          label={m.role}
          hint={m.inviteRoleHint}
          value={roles.includes(role) ? role : (roles[0] ?? 'viewer')}
          options={roles.map((value) => ({ value, label: shell[`role_${value}`] }))}
          onValueChange={setRole}
        />
        <ActionError error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={close}>{m.cancel}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={email.trim() === ''}>
            {m.inviteSubmit}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function RoleDialog({
  operator,
  roles,
  onClose,
  onSave,
}: {
  operator: Operator | null
  roles: readonly Role[]
  onClose: () => void
  onSave: (operator: Operator, role: Role) => Promise<void>
}) {
  const m = useMessages(operationsMessages)
  const shell = useMessages(shellMessages)
  const [role, setRole] = useState<Role | null>(null)
  const chosen = role !== null && roles.includes(role) ? role : (roles[0] ?? null)
  const save = useAction(onSave)

  function close() {
    setRole(null)
    save.reset()
    onClose()
  }

  return (
    <Dialog
      open={operator !== null}
      onClose={close}
      title={operator ? interpolate(m.roleTitle, { name: operator.displayName }) : m.changeRole}
      description={m.roleConsequence}
      footer={
        <>
          <Button onClick={close}>{m.cancel}</Button>
          <Button
            variant="danger"
            loading={save.busy}
            disabled={chosen === null}
            onClick={() => {
              if (operator && chosen) {
                void save.run(operator, chosen).then(() => {
                  setRole(null)
                })
              }
            }}
          >
            {m.changeRole}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {chosen ? (
          <SelectField<Role>
            label={m.newRole}
            value={chosen}
            options={roles.map((value) => ({ value, label: shell[`role_${value}`] }))}
            onValueChange={setRole}
          />
        ) : null}
        <ActionError error={save.error} />
      </div>
    </Dialog>
  )
}

function menuItemsOf(
  operator: Operator,
  allowed: ReturnType<typeof allowedActions>,
  m: ReturnType<typeof useMessages<(typeof operationsMessages)['en']>>,
  onAction: (action: PendingAction) => void,
): MenuItem[] {
  const item = (type: PendingAction['type'], label: string, danger = false): MenuItem => ({
    id: type,
    label,
    danger,
    onSelect: () => {
      onAction({ type, operator })
    },
  })
  return [
    allowed.changeRole ? item('role', m.changeRole) : null,
    allowed.enable ? item('enable', m.enable) : null,
    allowed.reset ? item('reset', m.resetCredentials, true) : null,
    allowed.disable ? item('disable', m.disable, true) : null,
  ].filter((entry) => entry !== null)
}

function OperatorTable({
  operators,
  allOperators,
  actor,
  canManage,
  onAction,
}: {
  operators: readonly Operator[]
  allOperators: readonly Operator[]
  actor: Actor
  canManage: boolean
  onAction: (action: PendingAction) => void
}) {
  const m = useMessages(operationsMessages)
  const shell = useMessages(shellMessages)
  const format = useFormatters()
  const nameOf = (id: string | undefined) =>
    allOperators.find((operator) => operator.id === id)?.displayName ?? id

  return (
    <DataTable<Operator>
      caption={m.teamCaption}
      captionHidden
      cardsBelowMd
      rows={operators}
      rowKey={(row) => row.id}
      columns={[
        {
          id: 'name',
          header: m.name,
          rowHeader: true,
          cell: (row) => (
            <span className="flex items-center gap-2.5">
              <Avatar name={row.displayName} />
              <span className="flex min-w-0 flex-col">
                <span className="flex items-center gap-2 font-semibold text-ink">
                  {row.displayName}
                  {row.id === actor.id ? ` (${m.you})` : ''}
                  {row.status === 'disabled' ? <Badge>{m.status_disabled}</Badge> : null}
                </span>
                <span className="text-xs font-normal text-muted">{row.email}</span>
              </span>
            </span>
          ),
        },
        { id: 'role', header: m.role, cell: (row) => shell[`role_${row.role}`] },
        {
          id: 'mfa',
          header: m.secondFactor,
          cell: (row) =>
            row.mfaEnrolled ? (
              <StateMark tone="ok">{m.enrolled}</StateMark>
            ) : (
              <StateMark tone="alert">{m.notEnrolled}</StateMark>
            ),
        },
        {
          id: 'issued',
          header: m.credentialsIssuedBy,
          cell: (row) => (
            <span className="text-xs text-muted">
              {row.credentialsIssuedBy
                ? interpolate(m.issuedByAt, {
                    issuer: nameOf(row.credentialsIssuedBy) ?? '',
                    time: row.credentialsIssuedAt ? format.dateTime(row.credentialsIssuedAt) : m.unknownTime,
                  })
                : row.invitedBy
                  ? interpolate(m.invitedBy, { issuer: nameOf(row.invitedBy) ?? '' })
                  : m.issuedAtSetup}
            </span>
          ),
        },
        {
          id: 'lastLogin',
          header: m.lastSignIn,
          cell: (row) => (row.lastLoginAt ? <RelativeTime value={row.lastLoginAt} /> : m.never),
        },
        ...(canManage
          ? [
              {
                id: 'actions',
                header: m.actions,
                align: 'end' as const,
                cardCorner: true,
                cell: (row: Operator) => {
                  const items = menuItemsOf(row, allowedActions(actor, row, allOperators), m, onAction)
                  return items.length === 0 ? null : (
                    <Menu label={`${m.actions}: ${row.displayName}`} items={items} />
                  )
                },
              },
            ]
          : []),
      ]}
    />
  )
}

function InvitedGroup({
  invited,
  actor,
  operators,
  canManage,
  onAction,
}: {
  invited: readonly Operator[]
  actor: Actor
  operators: readonly Operator[]
  canManage: boolean
  onAction: (action: PendingAction) => void
}) {
  const m = useMessages(operationsMessages)
  const shell = useMessages(shellMessages)
  const nameOf = (id: string | undefined) =>
    operators.find((operator) => operator.id === id)?.displayName ?? id
  return (
    <section aria-labelledby="team-invited" className="rounded-[10px] border border-line bg-raised">
      <h2 id="team-invited" className="px-4 pt-3 pb-1 text-sm font-semibold text-ink">
        {interpolate(m.invitedHeading, { count: invited.length })}
      </h2>
      <ul>
        {invited.map((row) => (
          <li
            key={row.id}
            className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2 first:border-t-0"
          >
            <span className="flex min-w-0 flex-1 basis-60 flex-col">
              <span className="font-semibold text-ink">{row.displayName}</span>
              <span className="text-xs text-muted">{row.email}</span>
            </span>
            <span className="text-[13px] text-muted">{shell[`role_${row.role}`]}</span>
            <span className="text-xs text-muted">
              {row.invitedBy
                ? interpolate(m.invitedBy, { issuer: nameOf(row.invitedBy) ?? '' })
                : m.issuedAtSetup}
              {' · '}
              <RelativeTime value={row.createdAt} />
            </span>
            {canManage && allowedActions(actor, row, operators).withdraw ? (
              <Button
                size="sm"
                variant="danger"
                aria-label={`${m.withdrawInvitation}: ${row.displayName}`}
                onClick={() => {
                  onAction({ type: 'withdraw', operator: row })
                }}
              >
                {m.withdrawInvitation}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

function useTeamActions(onIssued: (issued: IssuedLink) => void) {
  const client = useApiClient()
  const queryClient = useQueryClient()
  const invalidate = () => queryClient.invalidateQueries({ queryKey: OPERATORS_QUERY_KEY })

  return {
    async patch(operator: Operator, change: { role?: Role; status?: 'active' | 'disabled' }) {
      await client.patch(
        apiPath`/operators/${operator.id}`,
        { ...change, version: operator.version },
        operatorResponseSchema,
        { bodySchema: operatorPatchRequestSchema },
      )
      await invalidate()
    },
    async reset(operator: Operator) {
      const result = await client.post(
        apiPath`/operators/${operator.id}/reset-credentials`,
        undefined,
        resetCredentialsResponseSchema,
      )
      onIssued({
        kind: 'reset',
        email: operator.email,
        link: credentialLink(result.token, window.location),
        expiresAt: result.expiresAt,
      })
      await invalidate()
    },
    async withdraw(operator: Operator) {
      await client.requestNoContent('DELETE', apiPath`/operators/${operator.id}/invitation`)
      await invalidate()
    },
    invalidate,
  }
}

function confirmTexts(
  m: ReturnType<typeof useMessages<(typeof operationsMessages)['en']>>,
  type: 'disable' | 'enable' | 'reset' | 'withdraw',
) {
  switch (type) {
    case 'disable':
      return { title: m.disable, consequence: m.disableConsequence, confirm: m.disable, word: undefined }
    case 'enable':
      return { title: m.enable, consequence: m.enableConsequence, confirm: m.enable, word: undefined }
    case 'reset':
      return {
        title: m.resetCredentials,
        consequence: m.resetConsequence,
        confirm: m.resetCredentials,
        word: m.resetWord,
      }
    case 'withdraw':
      return {
        title: m.withdrawInvitation,
        consequence: m.withdrawConsequence,
        confirm: m.withdrawInvitation,
        word: undefined,
      }
  }
}

export function TeamScreen() {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const toast = useToast()
  const { session, can } = useSession()
  const [inviting, setInviting] = useState(false)
  const inviteIntent = useScreenIntent('invite')
  const [pending, setPending] = useState<PendingAction | null>(null)
  const [issued, setIssued] = useState<IssuedLink | null>(null)
  const actions = useTeamActions(setIssued)
  const query = useQuery({
    queryKey: OPERATORS_QUERY_KEY,
    queryFn: ({ signal }) => client.get('/operators', operatorsResponseSchema, { signal }),
  })
  if (!session) return null
  const actor: Actor = { id: session.operator.id, role: session.operator.role }
  const canManage = can('operator:manage')
  const operators = query.data?.items ?? []
  const inviteRoles = canManage ? assignableRoles(actor, null, operators) : []

  const header = (
    <PageHeader
      title={m.teamTitle}
      description={m.teamIntro}
      actions={
        canManage && inviteRoles.length > 0 ? (
          <Button
            variant="primary"
            onClick={() => {
              setInviting(true)
            }}
          >
            {m.invite}
          </Button>
        ) : null
      }
    />
  )

  let body
  if (query.isPending) body = <Skeleton lines={5} label={m.teamCaption} />
  else if (query.isError) {
    body = (
      <ErrorState
        error={query.error}
        onRetry={() => {
          void query.refetch()
        }}
      />
    )
  } else if (operators.length === 0) body = <EmptyState title={m.teamEmpty} />
  else {
    const invited = operators.filter((operator) => operator.status === 'invited')
    const members = operators.filter((operator) => operator.status !== 'invited')
    body = (
      <div className="flex flex-col gap-4">
        {invited.length > 0 ? (
          <InvitedGroup
            invited={invited}
            actor={actor}
            operators={operators}
            canManage={canManage}
            onAction={setPending}
          />
        ) : null}
        {members.length > 0 ? (
          <OperatorTable
            operators={members}
            allOperators={operators}
            actor={actor}
            canManage={canManage}
            onAction={setPending}
          />
        ) : null}
      </div>
    )
  }

  const confirmAction = pending && pending.type !== 'role' ? pending : null
  const texts = confirmAction ? confirmTexts(m, confirmAction.type) : null
  const runConfirmed = async () => {
    if (!confirmAction) return
    const { operator } = confirmAction
    if (confirmAction.type === 'disable') await actions.patch(operator, { status: 'disabled' })
    if (confirmAction.type === 'enable') await actions.patch(operator, { status: 'active' })
    if (confirmAction.type === 'reset') await actions.reset(operator)
    if (confirmAction.type === 'withdraw') await actions.withdraw(operator)
    setPending(null)
    if (confirmAction.type !== 'reset') toast.show({ message: m.teamUpdated, tone: 'success' })
  }
  const roleTarget = pending?.type === 'role' ? pending.operator : null

  return (
    <>
      {header}
      {canManage ? null : <Notice>{m.teamReadOnly}</Notice>}
      <div className="mt-4">{body}</div>
      <InviteDialog
        open={inviting || (inviteIntent.requested && inviteRoles.length > 0)}
        roles={inviteRoles}
        onClose={() => {
          setInviting(false)
          inviteIntent.clear()
        }}
        onInvited={(link) => {
          setInviting(false)
          inviteIntent.clear()
          setIssued(link)
          void actions.invalidate()
        }}
      />
      <RoleDialog
        operator={roleTarget}
        roles={roleTarget ? assignableRoles(actor, roleTarget, operators) : []}
        onClose={() => {
          setPending(null)
        }}
        onSave={async (operator, role) => {
          await actions.patch(operator, { role })
          setPending(null)
          toast.show({ message: m.teamUpdated, tone: 'success' })
        }}
      />
      <ConfirmDialog
        open={confirmAction !== null}
        title={texts ? `${texts.title}: ${confirmAction?.operator.displayName ?? ''}` : ''}
        consequence={texts?.consequence ?? ''}
        confirmLabel={texts?.confirm ?? m.confirm}
        tone={confirmAction?.type === 'enable' ? 'primary' : 'danger'}
        {...(texts?.word ? { confirmWord: texts.word } : {})}
        onConfirm={runConfirmed}
        onCancel={() => {
          setPending(null)
        }}
      />
      <IssuedLinkDialog
        issued={issued}
        onClose={() => {
          setIssued(null)
        }}
      />
    </>
  )
}
