import type { PushSettings } from '@ayumi-cx/core'
import { useQuery } from '@tanstack/react-query'
import { useApiClient } from '../../api/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import { Card, Notice } from '../../ui/index.js'
import { pushMessages } from './messages.js'
import { pushKeys, readPushStatus } from './push-api.js'

const STALE_HEARTBEAT_MS = 2 * 60 * 60 * 1000

export function PushSettingsCard({
  settings,
  now = Date.now,
}: {
  settings: PushSettings
  now?: () => number
}) {
  const messages = useMessages(pushMessages)
  const format = useFormatters()
  const client = useApiClient()
  const status = useQuery({
    queryKey: pushKeys.status,
    queryFn: ({ signal }) => readPushStatus(client, signal),
    enabled: settings.configured,
  })
  if (!settings.configured) {
    return (
      <Card title={messages.settingsTitle}>
        <p className="text-sm text-muted">{messages.settingsOff}</p>
      </Card>
    )
  }
  const data = status.data
  const heartbeat = data?.heartbeatAt === undefined ? null : Date.parse(data.heartbeatAt)
  return (
    <Card title={messages.settingsTitle}>
      <dl className="grid gap-2 text-sm md:grid-cols-2">
        <div>
          <dt className="text-muted">{messages.settingsProject}</dt>
          <dd>{settings.projectId}</dd>
        </div>
        <div>
          <dt className="text-muted">{messages.settingsCredentials}</dt>
          <dd>{settings.credentials}</dd>
        </div>
        {data === undefined ? null : (
          <div>
            <dt className="text-muted">{messages.settingsDevices}</dt>
            <dd>
              {messages.platform_ios} {format.number(data.devices.ios)} · {messages.platform_android}{' '}
              {format.number(data.devices.android)}
            </dd>
          </div>
        )}
      </dl>
      <p className="mt-2 text-sm">{interpolate(messages.settingsTick, { minutes: settings.tickMinutes })}</p>
      {data === undefined ? null : (
        <p className="text-sm">
          {interpolate(messages.settingsToday, {
            examined: format.number(data.today.examined),
            limit: format.number(data.today.limit),
          })}
        </p>
      )}
      {data === undefined ? null : heartbeat === null ? (
        <Notice tone="warning">{messages.settingsHeartbeatNever}</Notice>
      ) : now() - heartbeat > STALE_HEARTBEAT_MS ? (
        <Notice tone="warning">{messages.settingsHeartbeatOld}</Notice>
      ) : (
        <p className="text-sm text-muted">
          {interpolate(messages.settingsHeartbeat, { time: format.dateTime(data.heartbeatAt) })}
        </p>
      )}
    </Card>
  )
}
