import { campaignSummaryPageSchema, installationStatusSchema, type InstallationStatus } from '@ayumi-cx/core'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useApiClient } from '../../api/index.js'
import { usePermissions } from '../../app/index.js'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, Icon, buttonClasses, cx } from '../../ui/index.js'
import { insightMessages, type InsightText } from './messages.js'

type StepId = 'install' | 'event' | 'create' | 'publish'

interface ChecklistStep {
  id: StepId
  label: string
  description: string
  done: boolean
}

export interface Checklist {
  steps: readonly ChecklistStep[]
  refresh: () => void
  refreshing: boolean
}

function checklistSteps(
  status: InstallationStatus,
  hasCampaign: boolean,
  messages: InsightText,
): ChecklistStep[] {
  const platforms = Object.values(status.platforms)
  const installed = platforms.some(
    (entry) => entry.lastAcceptedAt !== undefined || entry.lastRejectedAt !== undefined,
  )
  const received = platforms.some((entry) => entry.lastAcceptedAt !== undefined)
  return [
    {
      id: 'install',
      label: messages.checklistInstall,
      description: messages.checklistInstallBody,
      done: installed || received,
    },
    {
      id: 'event',
      label: messages.checklistEvent,
      description: messages.checklistEventBody,
      done: received,
    },
    {
      id: 'create',
      label: messages.checklistCreate,
      description: messages.checklistCreateBody,
      done: hasCampaign || status.firstCampaignPublished,
    },
    {
      id: 'publish',
      label: messages.checklistPublish,
      description: messages.checklistPublishBody,
      done: status.firstCampaignPublished,
    },
  ]
}

/** The getting-started checklist (SPEC §13), or null while it is not shown. */
export function useChecklist(enabled: boolean): Checklist | null {
  const messages = useMessages(insightMessages)
  const client = useApiClient()
  const { can } = usePermissions()
  const installation = useQuery({
    queryKey: ['installation'],
    queryFn: ({ signal }) => client.get('/installation', installationStatusSchema, { signal }),
    enabled,
  })
  const needsCampaigns =
    enabled && installation.data?.firstCampaignPublished === false && can('campaign:read')
  const campaigns = useQuery({
    queryKey: ['campaigns', 'any'],
    queryFn: ({ signal }) =>
      client.get('/campaigns', campaignSummaryPageSchema, { query: { limit: 1 }, signal }),
    enabled: needsCampaigns,
  })
  if (!enabled || !installation.data || installation.data.firstCampaignPublished) return null
  return {
    steps: checklistSteps(installation.data, (campaigns.data?.items.length ?? 0) > 0, messages),
    refresh: () => {
      void installation.refetch()
    },
    refreshing: installation.isFetching,
  }
}

function StepActions({ step, checklist }: { step: StepId; checklist: Checklist }) {
  const messages = useMessages(insightMessages)
  const { can } = usePermissions()
  const primary = buttonClasses('primary', 'sm')
  const secondary = buttonClasses('secondary', 'sm')
  const actions: Record<StepId, ReactNode> = {
    install: (
      <Link to="/settings" className={primary}>
        {messages.checklistOpenSettings}
      </Link>
    ),
    event: (
      <>
        <Button size="sm" variant="primary" loading={checklist.refreshing} onClick={checklist.refresh}>
          {messages.checklistCheck}
        </Button>
        <Link to="/settings" className={secondary}>
          {messages.checklistOpenSettings}
        </Link>
      </>
    ),
    create: can('campaign:write') ? (
      <Link to="/campaigns/new" className={primary}>
        {messages.checklistNewCampaign}
      </Link>
    ) : null,
    publish: can('campaign:read') ? (
      <Link to="/campaigns" className={primary}>
        {messages.checklistOpenCampaigns}
      </Link>
    ) : null,
  }
  const content = actions[step]
  return content ? <div className="mt-3 flex flex-wrap gap-2">{content}</div> : null
}

function StepMark({ done, current, number }: { done: boolean; current: boolean; number: number }) {
  return (
    <span
      className={cx(
        'inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold',
        done && 'bg-accent text-on-accent',
        !done && current && 'bg-raised text-accent ring-2 ring-accent ring-inset',
        !done && !current && 'bg-raised text-muted ring-1 ring-line-strong ring-inset',
      )}
    >
      {done ? <Icon name="check" size={14} /> : number}
    </span>
  )
}

export function GettingStarted({ checklist }: { checklist: Checklist }) {
  const messages = useMessages(insightMessages)
  const { steps } = checklist
  const doneCount = steps.filter((step) => step.done).length
  const currentIndex = Math.max(
    0,
    steps.findIndex((step) => !step.done),
  )
  const current = steps[currentIndex]
  return (
    <section
      aria-labelledby="getting-started-title"
      className="rounded-[10px] border border-line bg-raised p-6 max-md:p-4"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="getting-started-title" className="text-[17px] leading-6 font-semibold text-ink">
            {messages.checklistTitle}
          </h2>
          <p className="mt-1 text-[13px] leading-5 text-muted">
            {interpolate(messages.checklistSummary, {
              done: doneCount,
              total: steps.length,
              step: current?.label ?? '',
            })}
          </p>
        </div>
        <p aria-hidden="true" className="shrink-0 text-muted tabular-nums">
          <span className="text-[26px] leading-[34px] font-semibold text-accent">{doneCount}</span>
          <span className="text-sm"> / {steps.length}</span>
        </p>
      </div>
      <ol className="mt-5 grid gap-2 md:grid-cols-4">
        {steps.map((step, index) => {
          const isCurrent = index === currentIndex
          const last = index === steps.length - 1
          return (
            <li
              key={step.id}
              aria-current={isCurrent ? 'step' : undefined}
              data-step={step.done ? 'done' : isCurrent ? 'current' : 'upcoming'}
              className={cx('flex gap-3 rounded-lg p-3 md:flex-col md:gap-2', isCurrent && 'bg-accent-soft')}
            >
              <div className="flex flex-col items-center md:flex-row">
                <StepMark done={step.done} current={isCurrent} number={index + 1} />
                {last ? null : (
                  <span
                    aria-hidden="true"
                    className={cx(
                      'mt-1 w-0.5 flex-1 md:mt-0 md:ml-1 md:h-0.5 md:w-auto',
                      step.done ? 'bg-accent' : 'bg-line',
                    )}
                  />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-sm leading-5 font-semibold text-ink">
                  {step.label}
                  {step.done ? <span className="sr-only"> ({messages.checklistDone})</span> : null}
                </p>
                <p className="mt-0.5 text-[13px] leading-5 text-muted">{step.description}</p>
                {isCurrent && step.id === 'event' ? (
                  <p className="mt-2 flex items-center gap-2 text-[13px] leading-5 text-muted">
                    <span aria-hidden="true" className="size-2 rounded-full bg-accent" />
                    {messages.checklistWaiting}
                  </p>
                ) : null}
                {isCurrent ? <StepActions step={step.id} checklist={checklist} /> : null}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
