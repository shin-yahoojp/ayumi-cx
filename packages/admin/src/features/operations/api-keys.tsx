import {
  API_KEY_SCOPES,
  MAX_API_KEY_DAYS,
  apiKeyCreateRequestSchema,
  apiKeyCreateResponseSchema,
  apiKeysResponseSchema,
  type ApiKey,
  type ApiKeyScope,
  type Permission,
} from '@ayumi-cx/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type SyntheticEvent } from 'react'
import { apiPath, useApiClient } from '../../api/index.js'
import { useScreenIntent } from '../../app/command.js'
import { useSession } from '../../app/session-provider.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Button,
  Checkbox,
  ConfirmDialog,
  DataTable,
  Dialog,
  EmptyState,
  ErrorState,
  Icon,
  Menu,
  Notice,
  PageHeader,
  RelativeTime,
  Skeleton,
  TextField,
  TextInput,
  uiMessages,
  useToast,
} from '../../ui/index.js'
import { operationsMessages } from './messages.js'
import { ActionError, StateMark, useCopy, type MarkTone } from './shared.js'

export const API_KEYS_QUERY_KEY = ['operations', 'api-keys'] as const

type KeyState = 'active' | 'revoked' | 'expired'

export function keyState(key: ApiKey, now: number): KeyState {
  if (key.revokedAt !== undefined) return 'revoked'
  return Date.parse(key.expiresAt) <= now ? 'expired' : 'active'
}

const STATE_TONES: Record<KeyState, MarkTone> = { active: 'ok', revoked: 'off', expired: 'warn' }

const SCOPE_LABELS = {
  'events:write': 'scope_events_write',
  'segment:match': 'scope_segment_match',
  'email:write': 'scope_email_write',
  'analytics:read': 'scope_analytics_read',
  'campaign:read': 'scope_campaign_read',
  'segment:read': 'scope_segment_read',
} as const satisfies Record<ApiKeyScope, string>

const SCOPE_PERMISSIONS: Readonly<Partial<Record<ApiKeyScope, Permission>>> = {
  'segment:match': 'profile:read',
  'email:write': 'operator:manage',
  'analytics:read': 'analytics:read',
  'campaign:read': 'campaign:read',
  'segment:read': 'segment:read',
}

export function scopeAvailable(scope: ApiKeyScope, can: (permission: Permission) => boolean): boolean {
  const permission = SCOPE_PERMISSIONS[scope]
  return permission === undefined || can(permission)
}

export function parseExpiryDays(value: string): number | null {
  if (!/^[0-9]{1,3}$/.test(value)) return null
  const days = Number(value)
  return days >= 1 && days <= MAX_API_KEY_DAYS ? days : null
}

interface CreatedKey {
  name: string
  secret: string
  expiresAt: string
}

function CreateKeyDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  onCreated: (created: CreatedKey) => void
}) {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const { can } = useSession()
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<ApiKeyScope[]>([])
  const [days, setDays] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const expiresInDays = parseExpiryDays(days.trim())
  const daysError = days.trim() !== '' && expiresInDays === null ? m.keyExpiryInvalid : null
  const ready = name.trim() !== '' && scopes.length > 0 && expiresInDays !== null

  function close() {
    setName('')
    setScopes([])
    setDays('')
    setError(null)
    onClose()
  }

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (busy || !ready) return
    setBusy(true)
    setError(null)
    try {
      const result = await client.post(
        '/api-keys',
        {
          name: name.trim(),
          scopes: API_KEY_SCOPES.filter((scope) => scopes.includes(scope)),
          expiresInDays,
        },
        apiKeyCreateResponseSchema,
        { bodySchema: apiKeyCreateRequestSchema },
      )
      setBusy(false)
      setName('')
      setScopes([])
      setDays('')
      onCreated({ name: result.apiKey.name, secret: result.secret, expiresAt: result.apiKey.expiresAt })
    } catch (caught) {
      setBusy(false)
      setError(caught)
    }
  }

  return (
    <Dialog open={open} onClose={close} title={m.keyCreateTitle} description={m.keyCreateIntro}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <TextField
          label={m.keyName}
          required
          maxLength={80}
          value={name}
          onChange={(event) => {
            setName(event.target.value)
          }}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold text-ink">{m.keyScopes}</legend>
          {API_KEY_SCOPES.map((scope) => {
            const available = scopeAvailable(scope, (permission) => can(permission))
            return (
              <Checkbox
                key={scope}
                label={m[SCOPE_LABELS[scope]]}
                hint={available ? scope : m.scopeUnavailable}
                disabled={!available}
                checked={scopes.includes(scope)}
                onChange={(checked) => {
                  setScopes((current) =>
                    checked
                      ? [...current.filter((entry) => entry !== scope), scope]
                      : current.filter((entry) => entry !== scope),
                  )
                }}
              />
            )
          })}
        </fieldset>
        <TextField
          label={m.keyExpiry}
          hint={interpolate(m.keyExpiryHint, { max: MAX_API_KEY_DAYS })}
          required
          inputMode="numeric"
          maxLength={3}
          value={days}
          error={daysError}
          onChange={(event) => {
            setDays(event.target.value)
          }}
        />
        <ActionError error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={close}>{m.cancel}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!ready}>
            {m.keyCreate}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function SecretLine({ label, value }: { label: string; value: string }) {
  const ui = useMessages(uiMessages)
  const id = useId()
  const { status, copy } = useCopy(value)

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[13px] leading-5 font-semibold text-ink">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <TextInput
          id={id}
          value={value}
          readOnly
          spellCheck={false}
          autoComplete="off"
          className="font-mono text-xs"
          onFocus={(event) => {
            event.currentTarget.select()
          }}
        />
        <Button
          className="shrink-0"
          onClick={() => {
            void copy()
          }}
        >
          <Icon name={status === 'copied' ? 'check' : 'copy'} size={14} />
          {ui.copy}
        </Button>
      </div>
      <p role="status" className="text-xs text-muted">
        {status === 'copied' ? ui.copied : status === 'failed' ? ui.copyFailed : ''}
      </p>
    </div>
  )
}

function CreatedKeyDialog({ created, onClose }: { created: CreatedKey | null; onClose: () => void }) {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  const [stored, setStored] = useState(false)
  const close = () => {
    setStored(false)
    onClose()
  }
  return (
    <Dialog
      open={created !== null}
      onClose={close}
      dismissible={false}
      title={m.keyCreatedTitle}
      description={m.keyOnce}
      footer={
        <Button variant="primary" disabled={!stored} onClick={close}>
          {m.done}
        </Button>
      }
    >
      {created ? (
        <div className="flex flex-col gap-3" data-created-key="">
          <p className="text-sm text-ink">
            {interpolate(m.keyCreatedFor, { name: created.name, time: format.dateTime(created.expiresAt) })}
          </p>
          <SecretLine label={m.keySecret} value={created.secret} />
          <Checkbox label={m.keyStored} checked={stored} onChange={setStored} />
        </div>
      ) : null}
    </Dialog>
  )
}

export function ApiKeysScreen() {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  const client = useApiClient()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [creating, setCreating] = useState(false)
  const createIntent = useScreenIntent('create-key')
  const [created, setCreated] = useState<CreatedKey | null>(null)
  const [revoking, setRevoking] = useState<ApiKey | null>(null)
  const [showRevoked, setShowRevoked] = useState(false)
  const query = useQuery({
    queryKey: API_KEYS_QUERY_KEY,
    queryFn: ({ signal }) => client.get('/api-keys', apiKeysResponseSchema, { signal }),
  })
  const [now] = useState(() => Date.now())

  const revoke = async () => {
    if (!revoking) return
    await client.requestNoContent('DELETE', apiPath`/api-keys/${revoking.id}`)
    setRevoking(null)
    await queryClient.invalidateQueries({ queryKey: API_KEYS_QUERY_KEY })
    toast.show({ message: m.keyRevoked, tone: 'success' })
  }

  let body
  if (query.isPending) body = <Skeleton lines={4} label={m.keysCaption} />
  else if (query.isError) {
    body = (
      <ErrorState
        error={query.error}
        onRetry={() => {
          void query.refetch()
        }}
      />
    )
  } else if (query.data.items.length === 0) {
    body = <EmptyState title={m.keysEmpty} description={m.keysEmptyText} />
  } else {
    const items = query.data.items
    const revoked = items.filter((key) => keyState(key, now) === 'revoked')
    const shown = showRevoked
      ? [...items.filter((key) => !revoked.includes(key)), ...revoked]
      : items.filter((key) => !revoked.includes(key))
    body = (
      <div className="flex flex-col gap-3">
        <DataTable<ApiKey>
          caption={m.keysCaption}
          captionHidden
          cardsBelowMd
          dense
          rows={shown}
          rowKey={(row) => row.id}
          empty={m.keysNoneActive}
          columns={[
            {
              id: 'name',
              header: m.keyName,
              rowHeader: true,
              cell: (row) => (
                <span className={keyState(row, now) === 'revoked' ? 'font-normal text-muted' : undefined}>
                  {row.name}
                </span>
              ),
            },
            {
              id: 'prefix',
              header: m.keyPrefix,
              cell: (row) => (
                <span className="font-mono text-xs text-muted">{`ayk_${row.id.slice(4)}…`}</span>
              ),
            },
            {
              id: 'scopes',
              header: m.keyScopes,
              cell: (row) => <span className="font-mono text-xs">{row.scopes.join(', ')}</span>,
            },
            {
              id: 'used',
              header: m.keyLastUsed,
              cell: (row) => (row.lastUsedDay ? format.day(row.lastUsedDay) : m.never),
            },
            {
              id: 'expires',
              header: m.keyExpires,
              cell: (row) => <RelativeTime value={row.expiresAt} />,
            },
            {
              id: 'state',
              header: m.status,
              cell: (row) => {
                const state = keyState(row, now)
                return <StateMark tone={STATE_TONES[state]}>{m[`key_${state}`]}</StateMark>
              },
            },
            {
              id: 'actions',
              header: m.actions,
              align: 'end',
              cardCorner: true,
              cell: (row) =>
                keyState(row, now) === 'active' ? (
                  <Menu
                    label={`${m.actions}: ${row.name}`}
                    items={[
                      {
                        id: 'revoke',
                        label: m.keyRevoke,
                        danger: true,
                        onSelect: () => {
                          setRevoking(row)
                        },
                      },
                    ]}
                  />
                ) : null,
            },
          ]}
        />
        {revoked.length > 0 ? (
          <div>
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={showRevoked}
              onClick={() => {
                setShowRevoked((value) => !value)
              }}
            >
              <Icon name={showRevoked ? 'chevDown' : 'chevRight'} size={12} />
              {interpolate(showRevoked ? m.keysHideRevoked : m.keysShowRevoked, { count: revoked.length })}
            </Button>
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <>
      <PageHeader
        title={m.keysTitle}
        description={m.keysIntro}
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setCreating(true)
            }}
          >
            {m.keyCreate}
          </Button>
        }
      />
      <Notice>{m.keysRule}</Notice>
      <div className="mt-4">{body}</div>
      <CreateKeyDialog
        open={creating || createIntent.requested}
        onClose={() => {
          setCreating(false)
          createIntent.clear()
        }}
        onCreated={(key) => {
          setCreating(false)
          createIntent.clear()
          setCreated(key)
          void queryClient.invalidateQueries({ queryKey: API_KEYS_QUERY_KEY })
        }}
      />
      <CreatedKeyDialog
        created={created}
        onClose={() => {
          setCreated(null)
        }}
      />
      <ConfirmDialog
        open={revoking !== null}
        title={revoking ? `${m.keyRevoke}: ${revoking.name}` : m.keyRevoke}
        consequence={m.keyRevokeConsequence}
        confirmLabel={m.keyRevoke}
        tone="danger"
        onConfirm={revoke}
        onCancel={() => {
          setRevoking(null)
        }}
      />
    </>
  )
}
