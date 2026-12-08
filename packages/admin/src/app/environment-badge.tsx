import type { EnvKind, MetaResponse } from '@ayumi-cx/core'
import { useLayoutEffect, useState } from 'react'
import { useMessages } from '../i18n/index.js'
import { Tooltip, cx } from '../ui/index.js'
import { shellMessages } from './messages.js'

export const ENVIRONMENT_KIND_CLASSES: Readonly<Record<EnvKind, string>> = {
  production: 'bg-env-production text-on-env-production',
  staging: 'bg-env-staging text-on-env-staging',
  test: 'bg-env-test text-on-env-test',
  development: 'bg-env-development text-on-env-development',
}

export function EnvironmentBadge({ meta }: { meta: MetaResponse | null }) {
  const messages = useMessages(shellMessages)
  if (!meta) {
    return (
      <span className="inline-flex h-[22px] items-center rounded-[5px] px-2 text-xs leading-4 font-semibold text-muted ring-1 ring-line-strong">
        {messages.environmentUnknown}
      </span>
    )
  }
  return (
    <KnownEnvironmentBadge
      meta={meta}
      kindLabel={messages[`kind_${meta.kind}`]}
      label={messages.environment}
    />
  )
}

function useCut(node: HTMLElement | null): boolean {
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    if (!node) return undefined
    const measure = () => {
      setCut(node.scrollWidth > node.clientWidth)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => {
      observer.disconnect()
    }
  }, [node])
  return cut
}

function KnownEnvironmentBadge({
  meta,
  kindLabel,
  label,
}: {
  meta: MetaResponse
  kindLabel: string
  label: string
}) {
  const [name, setName] = useState<HTMLSpanElement | null>(null)
  const cut = useCut(name)
  const badge = (
    <span
      data-kind={meta.kind}
      tabIndex={cut ? 0 : undefined}
      className={cx(
        'inline-flex h-[22px] max-w-full min-w-0 items-center gap-1.5 rounded-[5px] px-2 text-xs leading-4 font-semibold whitespace-nowrap ring-1 ring-line-strong',
        ENVIRONMENT_KIND_CLASSES[meta.kind],
      )}
    >
      <span className="sr-only">{label}: </span>
      <span ref={setName} className="min-w-0 truncate">
        {meta.environment}
      </span>
      <span aria-hidden="true" className="shrink-0">
        ・
      </span>
      <span className="shrink-0">{kindLabel}</span>
    </span>
  )
  if (!cut) return badge
  return (
    <Tooltip
      text={`${meta.environment} ・ ${kindLabel}`}
      side="bottom"
      align="start"
      className="max-w-full min-w-0"
    >
      {badge}
    </Tooltip>
  )
}
