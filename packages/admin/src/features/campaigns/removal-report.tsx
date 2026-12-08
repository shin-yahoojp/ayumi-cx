import type { Removal, SanitizationReport } from '@ayumi-cx/core'
import { useState } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, Icon } from '../../ui/index.js'
import { campaignMessages } from './messages.js'

export function RemovalList({ removed }: { removed: readonly Removal[] }) {
  const m = useMessages(campaignMessages)
  return (
    <ul className="flex flex-col gap-0.5 text-sm text-ink">
      {removed.map((removal, index) => (
        <li key={`${removal.kind}-${removal.name}-${index}`}>
          {interpolate(m.removalItem, {
            kind: m[`kind_${removal.kind}`],
            name: removal.name,
            count: removal.count,
          })}
        </li>
      ))}
    </ul>
  )
}

export function RemovalReport({
  reports,
  variantName,
}: {
  reports: readonly SanitizationReport[]
  variantName: (variantId: string) => string
}) {
  const m = useMessages(campaignMessages)
  const withRemovals = reports.filter((report) => report.removed.length > 0)
  if (withRemovals.length === 0) return <p className="text-[13px] leading-5 text-muted">{m.removalNone}</p>
  return (
    <section
      aria-labelledby="campaign-removal-report"
      className="rounded-lg border border-warning bg-warning-soft p-4"
    >
      <h2 id="campaign-removal-report" className="mb-2 text-sm font-semibold text-ink">
        {m.removalTitle}
      </h2>
      <ul className="flex flex-col gap-3">
        {withRemovals.map((report) => (
          <li key={`${report.variantId}-${report.field}`}>
            <h3 className="text-sm font-semibold text-ink">
              {interpolate(m.removalVariant, {
                variant: variantName(report.variantId),
                field: report.field === 'html' ? m.fieldHtml : m.fieldCss,
              })}
            </h3>
            <RemovalList removed={report.removed} />
          </li>
        ))}
      </ul>
    </section>
  )
}

export function RemovalStatus({ removed }: { removed: readonly Removal[] }) {
  const m = useMessages(campaignMessages)
  const [open, setOpen] = useState(false)
  const count = removed.reduce((total, removal) => total + removal.count, 0)
  return (
    <div className="border-t border-line bg-subtle px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        {removed.length === 0 ? (
          <p className="flex items-center gap-1.5 text-success">
            <Icon name="check" size={14} />
            {m.removalClean}
          </p>
        ) : (
          <p className="flex items-center gap-2 font-semibold text-warning">
            <Icon name="alert" size={14} />
            {interpolate(m.removalFound, { count })}
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={open}
              onClick={() => {
                setOpen((current) => !current)
              }}
            >
              {open ? m.removalHide : m.removalShow}
            </Button>
          </p>
        )}
        <p className="text-muted">{m.wrapNote}</p>
      </div>
      {open && removed.length > 0 ? (
        <div className="mt-2">
          <RemovalList removed={removed} />
        </div>
      ) : null}
    </div>
  )
}
