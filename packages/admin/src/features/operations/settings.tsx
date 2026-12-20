import {
  PLATFORMS,
  SnippetError,
  eventNamesResponseSchema,
  installationSnippet,
  installationStatusSchema,
  settingsResponseSchema,
  type Client,
  type EventName,
  type InstallationStatus,
  type Platform,
  type SettingsResponse,
} from '@ayumi-cx/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { apiPath, useApiClient } from '../../api/index.js'
import { shellMessages } from '../../app/messages.js'
import { useSession } from '../../app/session-provider.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Button,
  ConfirmDialog,
  CopyField,
  DataTable,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  Notice,
  PageHeader,
  Skeleton,
  Spinner,
  useToast,
} from '../../ui/index.js'
import { PushSettingsCard } from '../push/push-settings.js'
import { ExportSection } from './export-status.js'
import { checkWebClientIntegrity, type IntegrityResult } from './integrity.js'
import { operationsMessages } from './messages.js'
import { Section, StateMark, type MarkTone } from './shared.js'

export const SETTINGS_QUERY_KEY = ['operations', 'settings'] as const
export const INSTALLATION_QUERY_KEY = ['operations', 'installation'] as const
export const EVENT_NAMES_QUERY_KEY = ['operations', 'event-names'] as const

type SnippetResult =
  { ok: true; fileName: string; language: string; code: string } | { ok: false; code: string }

function hasKeyFor(client: Client, settings: SettingsResponse): boolean {
  const keys = settings.clientKeys
  if (client === 'flutter') return keys.ios !== undefined || keys.android !== undefined
  return keys[client] !== undefined
}

export function snippetFor(client: Client, settings: SettingsResponse): SnippetResult | null {
  if (!hasKeyFor(client, settings)) return null
  try {
    const snippet = installationSnippet(client, {
      endpoint: new URL(settings.publicUrl).origin,
      clientKeys: settings.clientKeys,
      ...(client === 'web'
        ? { webClient: { url: settings.webClient.url, integrity: settings.webClient.integrity } }
        : {}),
    })
    return { ok: true, ...snippet }
  } catch (error) {
    if (error instanceof SnippetError) return { ok: false, code: error.code }
    if (error instanceof TypeError) return { ok: false, code: 'invalid_endpoint' }
    throw error
  }
}

function ListValue({ values }: { values: readonly string[] }) {
  return <span className="font-mono text-xs">{values.join(', ')}</span>
}

interface ConfigRow {
  key: string
  label: string
  value: ReactNode
  unset?: boolean
}

function listRow(key: string, label: string, values: readonly string[]): ConfigRow {
  return { key, label, value: <ListValue values={values} />, unset: values.length === 0 }
}

function RowList({ rows }: { rows: readonly ConfigRow[] }) {
  return (
    <dl className="grid grid-cols-1 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map((row) => (
        <div key={row.key} className="contents">
          <dt className="border-b border-line pt-2 pb-0 text-muted max-sm:border-b-0 sm:py-2">{row.label}</dt>
          <dd className="border-b border-line pb-2 break-all text-ink sm:py-2 sm:pl-6">{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

const SAFETY_TONES = {
  required: 'ok',
  optional: 'warn',
  off: 'warn',
  solo: 'warn',
  unverified: 'warn',
} as const satisfies Record<string, MarkTone>

function SafetySection({ settings }: { settings: SettingsResponse }) {
  const m = useMessages(operationsMessages)
  const { session } = useSession()
  const approval = session?.approvalMode === 'solo' ? 'solo' : settings.approval
  const rows: ConfigRow[] = [
    {
      key: 'mfa',
      label: m.settingsMfa,
      value: <StateMark tone={SAFETY_TONES[settings.mfa]}>{m[`mfa_${settings.mfa}`]}</StateMark>,
    },
    {
      key: 'approval',
      label: m.settingsApproval,
      value: <StateMark tone={SAFETY_TONES[approval]}>{m[`approval_${approval}`]}</StateMark>,
    },
    {
      key: 'identity',
      label: m.settingsIdentity,
      value: (
        <StateMark tone={SAFETY_TONES[settings.identityVerification]}>
          {m[`identity_${settings.identityVerification}`]}
        </StateMark>
      ),
    },
  ]
  return (
    <Section id="settings-safety" title={m.settingsSafety} description={m.settingsSafetyIntro}>
      <RowList rows={rows} />
    </Section>
  )
}

function ConfigurationSection({ settings }: { settings: SettingsResponse }) {
  const m = useMessages(operationsMessages)
  const shell = useMessages(shellMessages)
  const format = useFormatters()
  const [showUnset, setShowUnset] = useState(false)
  const rows: ConfigRow[] = [
    {
      key: 'environment',
      label: m.settingsEnvironment,
      value: `${settings.environment} (${shell[`kind_${settings.kind}`]})`,
    },
    {
      key: 'cloud',
      label: m.settingsCloud,
      value: `${settings.cloud}${settings.region ? ` · ${settings.region}` : ''}`,
    },
    { key: 'version', label: m.settingsVersion, value: settings.version },
    { key: 'publicUrl', label: m.settingsPublicUrl, value: settings.publicUrl },
    { key: 'timezone', label: m.settingsTimezone, value: settings.timezone },
    { key: 'storage', label: m.settingsStorage, value: settings.storage },
    { key: 'edge', label: m.settingsEdge, value: m[`edge_${settings.edge}`] },
    { key: 'liveFeed', label: m.settingsLiveFeed, value: settings.liveFeed === 'on' ? m.on : m.off },
    {
      key: 'retention',
      label: m.settingsRetention,
      value: interpolate(m.settingsRetentionValue, {
        events: format.number(settings.retention.eventDays),
        profiles: format.number(settings.retention.profileDays),
      }),
    },
    listRow('allowedOrigins', m.settingsAllowedOrigins, settings.allowedOrigins),
    listRow('assetOrigins', m.settingsAssetOrigins, settings.assetOrigins),
    listRow('linkSchemes', m.settingsLinkSchemes, settings.linkSchemes),
    {
      key: 'httpLinks',
      label: m.settingsHttpLinks,
      value: settings.allowHttpLinks ? m.allowed : m.notAllowed,
    },
    listRow('piiKeys', m.settingsPiiKeys, settings.piiKeys),
    listRow('plainKeys', m.settingsPlainKeys, settings.piiPlainKeys),
    listRow('queryAllowlist', m.settingsQueryAllowlist, settings.urlQueryAllowlist),
    listRow('pathRedact', m.settingsPathRedact, settings.urlPathRedact),
    {
      key: 'webClient',
      label: m.settingsWebClient,
      value: interpolate(m.settingsWebClientValue, {
        version: settings.webClient.version,
        url: settings.webClient.url,
      }),
    },
  ]
  const unset = rows.filter((row) => row.unset === true)
  const visible = showUnset ? rows : rows.filter((row) => row.unset !== true)
  return (
    <Section
      id="settings-configuration"
      title={m.settingsConfiguration}
      description={m.settingsConfigurationIntro}
    >
      <RowList rows={visible} />
      {unset.length > 0 ? (
        <div className="mt-2">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={showUnset}
            onClick={() => {
              setShowUnset((value) => !value)
            }}
          >
            <Icon name={showUnset ? 'chevDown' : 'chevRight'} size={12} />
            {interpolate(showUnset ? m.settingsHideUnset : m.settingsShowUnset, { count: unset.length })}
          </Button>
        </div>
      ) : null}
    </Section>
  )
}

function IntegrityPanel({ settings }: { settings: SettingsResponse }) {
  const m = useMessages(operationsMessages)
  const { url, integrity } = settings.webClient
  const query = useQuery({
    queryKey: ['operations', 'web-client-integrity', url, integrity],
    queryFn: ({ signal }) =>
      checkWebClientIntegrity({ url, integrity }, { origin: window.location.origin, signal }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const result: IntegrityResult | undefined = query.data
  let content: ReactNode
  if (query.isPending) content = <Spinner label={m.integrityChecking} />
  else if (query.isError || result === undefined) {
    content = <Notice tone="warning">{m.integrityUnavailable}</Notice>
  } else if (result.status === 'match') {
    content = (
      <div data-integrity="match">
        <Notice tone="success" title={m.integrityMatchTitle}>
          {m.integrityMatch}
        </Notice>
      </div>
    )
  } else if (result.status === 'mismatch') {
    content = (
      <div data-integrity="mismatch">
        <Notice tone="danger" urgent title={m.integrityAlarmTitle}>
          <p>{m.integrityAlarm}</p>
          <p className="mt-2 font-mono text-xs break-all">
            {interpolate(m.integrityExpected, { value: integrity })}
          </p>
          <p className="font-mono text-xs break-all">
            {interpolate(m.integrityActual, { value: result.actual })}
          </p>
        </Notice>
      </div>
    )
  } else {
    const text = {
      cross_origin: m.integrityCrossOrigin,
      too_large: m.integrityTooLarge,
      unavailable: m.integrityUnavailable,
    }[result.status]
    content = (
      <div data-integrity={result.status}>
        <Notice tone="warning" title={m.integrityNotCheckedTitle}>
          {text}
        </Notice>
      </div>
    )
  }
  return (
    <section aria-label={m.integrityTitle} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-ink">{m.integrityTitle}</h3>
      <div aria-live="polite">{content}</div>
      <div>
        <Button
          size="sm"
          loading={query.isFetching}
          onClick={() => {
            void query.refetch()
          }}
        >
          {m.integrityRecheck}
        </Button>
      </div>
    </section>
  )
}

const REJECTION_REASONS = ['invalid_client_key', 'origin_not_allowed', 'platform_mismatch'] as const
type RejectionReason = (typeof REJECTION_REASONS)[number]

function isRejectionReason(code: string): code is RejectionReason {
  return (REJECTION_REASONS as readonly string[]).includes(code)
}

function rejectionText(
  code: string | undefined,
  m: ReturnType<typeof useMessages<(typeof operationsMessages)['en']>>,
): string {
  if (code === undefined) return '—'
  if (!isRejectionReason(code)) return code
  const name = m[`installReason_${code}`]
  return name === code ? code : `${name}(${code})`
}

function PlatformStatusLine({ status }: { status: InstallationStatus['platforms'][Platform] }) {
  const m = useMessages(operationsMessages)
  const format = useFormatters()
  if (status === undefined)
    return (
      <div className="self-start">
        <StateMark tone="off">{m.installNothingYet}</StateMark>
      </div>
    )
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
      <dt className="text-muted">{m.installLastAccepted}</dt>
      <dd>
        {status.lastAcceptedAt
          ? interpolate(m.installAcceptedValue, {
              time: format.dateTime(status.lastAcceptedAt),
              version: status.clientVersion ?? '—',
            })
          : m.never}
      </dd>
      <dt className="text-muted">{m.installLastRejected}</dt>
      <dd>
        {status.lastRejectedAt
          ? interpolate(m.installRejectedValue, {
              time: format.dateTime(status.lastRejectedAt),
              reason: rejectionText(status.lastRejectionReason, m),
            })
          : m.never}
      </dd>
    </dl>
  )
}

function SnippetBlock({ client, settings }: { client: Client; settings: SettingsResponse }) {
  const m = useMessages(operationsMessages)
  const snippet = snippetFor(client, settings)
  if (snippet === null) return null
  if (!snippet.ok)
    return <Notice tone="danger">{interpolate(m.snippetFailed, { code: snippet.code })}</Notice>
  return (
    <div data-snippet={client}>
      <CopyField
        label={interpolate(m.snippetLabel, { file: snippet.fileName })}
        value={snippet.code}
        multiline
      />
    </div>
  )
}

function FlutterSection({ settings }: { settings: SettingsResponse }) {
  const m = useMessages(operationsMessages)
  return (
    <section aria-label={m.client_flutter} className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold text-ink">{m.client_flutter}</h3>
      <p className="text-sm text-muted">{m.flutterKeys}</p>
      <SnippetBlock client="flutter" settings={settings} />
    </section>
  )
}

function UnsetPlatforms({
  platforms,
}: {
  platforms: readonly { id: string; name: string; status: string }[]
}) {
  const m = useMessages(operationsMessages)
  if (platforms.length === 0) return null
  return (
    <DataTable<{ id: string; name: string; status: string }>
      caption={m.installUnsetCaption}
      captionHidden
      dense
      rows={platforms}
      rowKey={(row) => row.id}
      columns={[
        { id: 'platform', header: m.installPlatform, rowHeader: true, cell: (row) => row.name },
        {
          id: 'status',
          header: m.status,
          cell: (row) => <StateMark tone="off">{row.status}</StateMark>,
        },
      ]}
    />
  )
}

function InstallationSection({ settings }: { settings: SettingsResponse }) {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const query = useQuery({
    queryKey: INSTALLATION_QUERY_KEY,
    queryFn: ({ signal }) => client.get('/installation', installationStatusSchema, { signal }),
  })
  const configured = PLATFORMS.filter((platform) => settings.clientKeys[platform])
  const unset = [
    ...PLATFORMS.filter((platform) => !settings.clientKeys[platform]).map((platform) => ({
      id: platform,
      name: m[`platform_${platform}`],
      status: m.noClientKey,
    })),
    ...(hasKeyFor('flutter', settings)
      ? []
      : [{ id: 'flutter', name: m.client_flutter, status: m.noAppClientKey }]),
  ]
  return (
    <Section id="settings-installation" title={m.installTitle} description={m.installIntro}>
      <div className="flex flex-col gap-6">
        {configured.map((platform) => (
          <section key={platform} aria-label={m[`platform_${platform}`]} className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold text-ink">{m[`platform_${platform}`]}</h3>
            <CopyField label={m.clientKey} value={settings.clientKeys[platform] ?? ''} />
            <SnippetBlock client={platform} settings={settings} />
            {query.isPending ? <Skeleton lines={1} /> : null}
            {query.isSuccess ? <PlatformStatusLine status={query.data.platforms[platform]} /> : null}
            {platform === 'web' ? <IntegrityPanel settings={settings} /> : null}
          </section>
        ))}
        {hasKeyFor('flutter', settings) ? <FlutterSection settings={settings} /> : null}
        <UnsetPlatforms platforms={unset} />
        {query.isError ? (
          <ErrorState
            error={query.error}
            onRetry={() => {
              void query.refetch()
            }}
          />
        ) : null}
      </div>
    </Section>
  )
}

const EVENT_SOURCES = ['referenced', 'server', 'observed'] as const

function EventNamesSection() {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const queryClient = useQueryClient()
  const toast = useToast()
  const { can } = useSession()
  const [removing, setRemoving] = useState<EventName | null>(null)
  const canWrite = can('segment:write')
  const query = useQuery({
    queryKey: EVENT_NAMES_QUERY_KEY,
    queryFn: ({ signal }) => client.get('/event-names', eventNamesResponseSchema, { signal }),
  })
  const remove = async () => {
    if (!removing) return
    await client.requestNoContent('DELETE', apiPath`/event-names/${removing.name}`)
    setRemoving(null)
    await queryClient.invalidateQueries({ queryKey: EVENT_NAMES_QUERY_KEY })
    toast.show({ message: m.eventNameRemoved, tone: 'success' })
  }
  let body
  if (query.isPending) body = <Skeleton lines={3} label={m.eventNamesTitle} />
  else if (query.isError) {
    body = (
      <ErrorState
        error={query.error}
        onRetry={() => {
          void query.refetch()
        }}
      />
    )
  } else if (query.data.items.length === 0) body = <EmptyState title={m.eventNamesEmpty} />
  else {
    const items = query.data.items
    body = (
      <div className="flex flex-col gap-4">
        {EVENT_SOURCES.map((source) => {
          const names = items.filter((item) => item.source === source)
          if (names.length === 0) return null
          return (
            <div key={source}>
              <h3 className="mb-2 text-xs text-muted">{m[`source_${source}`]}</h3>
              <ul className="flex flex-wrap gap-2">
                {names.map((item) => (
                  <li
                    key={item.name}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-raised pl-2.5 font-mono text-[13px] text-ink"
                  >
                    {item.name}
                    {canWrite ? (
                      <IconButton
                        icon="x"
                        label={`${m.eventNameRemove}: ${item.name}`}
                        className="size-6"
                        onClick={() => {
                          setRemoving(item)
                        }}
                      />
                    ) : (
                      <span className="w-1.5" />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
    )
  }
  return (
    <Section id="settings-event-names" title={m.eventNamesTitle} description={m.eventNamesIntro}>
      {body}
      <ConfirmDialog
        open={removing !== null}
        title={removing ? `${m.eventNameRemove}: ${removing.name}` : m.eventNameRemove}
        consequence={m.eventNameRemoveConsequence}
        confirmLabel={m.eventNameRemove}
        tone="danger"
        onConfirm={remove}
        onCancel={() => {
          setRemoving(null)
        }}
      />
    </Section>
  )
}

function SectionNav({ items }: { items: readonly { id: string; label: string }[] }) {
  const m = useMessages(operationsMessages)
  return (
    <nav aria-label={m.settingsSections} className="sticky top-4 hidden w-40 shrink-0 self-start md:block">
      <ul className="flex flex-col gap-0.5">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => {
                document.getElementById(item.id)?.scrollIntoView({ block: 'start' })
              }}
              className="h-8 w-full rounded-md px-2 text-left text-[13px] text-muted hover:bg-subtle hover:text-ink"
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}

export function SettingsScreen() {
  const m = useMessages(operationsMessages)
  const client = useApiClient()
  const { can } = useSession()
  const query = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: ({ signal }) => client.get('/settings', settingsResponseSchema, { signal }),
  })
  const showEventNames = can('segment:read')
  const nav = [
    { id: 'settings-safety', label: m.settingsSafety },
    { id: 'settings-configuration', label: m.settingsConfiguration },
    { id: 'settings-installation', label: m.installTitle },
    { id: 'settings-export', label: m.exportTitle },
    ...(showEventNames ? [{ id: 'settings-event-names', label: m.eventNamesTitle }] : []),
  ]
  let body
  if (query.isPending) body = <Skeleton lines={8} label={m.settingsTitle} />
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
      <>
        <SafetySection settings={query.data} />
        <ConfigurationSection settings={query.data} />
        <InstallationSection settings={query.data} />
        <PushSettingsCard settings={query.data.push} />
        <ExportSection />
      </>
    )
  }
  return (
    <>
      <PageHeader title={m.settingsTitle} description={m.settingsIntro} />
      <div className="flex items-start gap-8">
        {query.isSuccess ? <SectionNav items={nav} /> : null}
        <div className="flex min-w-0 flex-1 flex-col gap-10">
          {body}
          {showEventNames ? <EventNamesSection /> : null}
        </div>
      </div>
    </>
  )
}
