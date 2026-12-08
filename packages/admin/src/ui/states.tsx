import type { ReactNode } from 'react'
import { interpolate, useMessages } from '../i18n/index.js'
import { Button } from './button.js'
import { describeError, requestIdOf } from './errors.js'
import { Icon } from './icon.js'
import { uiMessages } from './messages.js'
import { StepsArt } from './steps.js'

export function EmptyState({
  title,
  description,
  action,
}: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <StepsArt reached={0} />
      <p className="text-[17px] leading-6 font-semibold text-ink">{title}</p>
      {description ? <p className="max-w-md text-sm text-muted">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}

export function ErrorState({
  error,
  onRetry,
  title,
}: {
  error: unknown
  onRetry?: () => void
  title?: ReactNode
}) {
  const messages = useMessages(uiMessages)
  const requestId = requestIdOf(error)
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-lg bg-danger-soft px-5 py-4 text-sm text-danger"
    >
      <Icon name="alert" className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{title ?? messages.errorTitle}</p>
        <p className="mt-1">{describeError(error, messages)}</p>
        {requestId ? (
          <p className="mt-1 font-mono text-xs">{interpolate(messages.requestId, { id: requestId })}</p>
        ) : null}
        {onRetry ? (
          <div className="mt-3">
            <Button size="sm" onClick={onRetry}>
              {messages.retry}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function Skeleton({ lines = 3, label }: { lines?: number; label?: string }) {
  const messages = useMessages(uiMessages)
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{label ?? messages.loading}</span>
      <div aria-hidden="true" className="ay-delayed flex flex-col gap-2">
        {Array.from({ length: lines }, (_, index) => (
          <div key={index} className="ay-skeleton h-4 rounded bg-subtle" />
        ))}
      </div>
    </div>
  )
}
