import { importBundleSchema, importResultSchema, type ImportBundle, type ImportResult } from '@ayumi-cx/core'
import { useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { useApiClient } from '../../api/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import { Button, Dialog, ErrorState, Notice, uiMessages, useToast } from '../../ui/index.js'
import { bundleFileName, downloadJson, exportInBundles, readBundleFile } from './bundles.js'
import type { CampaignText } from './issues.js'
import { campaignMessages } from './messages.js'
import { campaignKeys, wantCounts } from './query-keys.js'

const READ_ERRORS = {
  too_large: 'importTooLarge',
  invalid_json: 'importInvalidJson',
  invalid_bundle: 'importInvalidBundle',
} as const

function removalCount(result: ImportResult['campaigns'][number]): number {
  return result.sanitization.reduce(
    (sum, report) => sum + report.removed.reduce((inner, removal) => inner + removal.count, 0),
    0,
  )
}

function ImportOutcome({ result, m }: { result: ImportResult; m: CampaignText }) {
  return (
    <div className="flex flex-col gap-3 text-sm text-ink">
      <h3 className="font-semibold">{m.importResultTitle}</h3>
      {result.segments.length > 0 ? (
        <section>
          <h4 className="font-semibold">{m.importSegments}</h4>
          <ul className="list-disc pl-5">
            {result.segments.map((segment) => (
              <li key={segment.ref}>
                {interpolate(segment.action === 'create' ? m.importSegmentCreate : m.importSegmentReuse, {
                  name: segment.name,
                })}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h4 className="font-semibold">{m.importCampaigns}</h4>
        <ul className="flex list-disc flex-col gap-2 pl-5">
          {result.campaigns.map((campaign, index) => {
            const removed = removalCount(campaign)
            const ok = campaign.problems.length === 0
            const text = interpolate(
              ok ? (result.dryRun ? m.importCampaignOk : m.importCampaignCreated) : m.importCampaignProblems,
              { name: campaign.name },
            )
            return (
              <li key={`${campaign.name}-${index}`}>
                {campaign.id && !result.dryRun ? <Link to={`/campaigns/${campaign.id}`}>{text}</Link> : text}
                {removed > 0 ? (
                  <p className="text-xs text-muted">{interpolate(m.importRemovals, { count: removed })}</p>
                ) : null}
                {campaign.problems.length > 0 ? (
                  <ul className="text-xs text-danger">
                    {campaign.problems.map((problem, position) => (
                      <li key={`${problem.path}-${position}`}>
                        <code>{problem.path}</code> {problem.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const m = useMessages(campaignMessages)
  const ui = useMessages(uiMessages)
  const client = useApiClient()
  const queryClient = useQueryClient()
  const toast = useToast()
  const inputId = useId()
  const [bundle, setBundle] = useState<ImportBundle | null>(null)
  const [readError, setReadError] = useState<keyof CampaignText | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const importable = result?.dryRun
    ? result.campaigns.filter((campaign) => campaign.problems.length === 0).length
    : 0

  async function send(target: ImportBundle, dryRun: boolean) {
    setBusy(true)
    setError(null)
    try {
      const answer = await client.post('/import', target, importResultSchema, {
        bodySchema: importBundleSchema,
        query: { dryRun },
      })
      setResult(answer)
      if (!dryRun) {
        const created = answer.campaigns.filter((campaign) => campaign.id !== undefined).length
        toast.show({ message: interpolate(m.importDone, { count: created }), tone: 'success' })
        wantCounts(queryClient)
        void queryClient.invalidateQueries({ queryKey: campaignKeys.lists() })
      }
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  async function choose(file: File | undefined) {
    setBundle(null)
    setResult(null)
    setReadError(null)
    setError(null)
    if (!file) return
    const read = await readBundleFile(file)
    if (!read.ok) {
      setReadError(READ_ERRORS[read.reason])
      return
    }
    setBundle(read.bundle)
    await send(read.bundle, true)
  }

  return (
    <Dialog
      open
      size="lg"
      title={m.importTitle}
      description={m.importBody}
      dismissible={!busy}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {ui.close}
          </Button>
          {result?.dryRun && bundle && importable > 0 ? (
            <Button
              variant="primary"
              loading={busy}
              onClick={() => {
                void send(bundle, false)
              }}
            >
              {interpolate(m.importConfirm, { count: importable })}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <label htmlFor={inputId} className="text-sm font-semibold text-ink">
            {m.importFile}
          </label>
          <input
            id={inputId}
            type="file"
            accept="application/json,.json"
            disabled={busy}
            className="text-sm text-ink"
            onChange={(event) => {
              void choose(event.target.files?.[0])
            }}
          />
        </div>
        <p role="status" className="text-sm text-muted">
          {busy && !result ? m.importReading : ''}
        </p>
        {readError ? (
          <Notice tone="danger" urgent>
            {m[readError]}
          </Notice>
        ) : null}
        {result ? <ImportOutcome result={result} m={m} /> : null}
        {result?.dryRun && importable === 0 ? <Notice tone="warning">{m.importNothing}</Notice> : null}
        {error !== null ? <ErrorState error={error} /> : null}
      </div>
    </Dialog>
  )
}

export function ExportDialog({
  campaignIds,
  onClose,
}: {
  campaignIds: readonly string[]
  onClose: () => void
}) {
  const m = useMessages(campaignMessages)
  const ui = useMessages(uiMessages)
  const format = useFormatters()
  const client = useApiClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [done, setDone] = useState<number | null>(null)

  async function start() {
    setBusy(true)
    setError(null)
    try {
      const bundles = await exportInBundles(client, campaignIds)
      const day = format.today()
      bundles.forEach((bundle, index) => {
        downloadJson(bundleFileName(day, index, bundles.length), bundle)
      })
      setDone(bundles.length)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      title={m.exportTitle}
      description={m.exportBody}
      dismissible={!busy}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {ui.close}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={done !== null}
            onClick={() => {
              void start()
            }}
          >
            {m.exportStart}
          </Button>
        </>
      }
    >
      <p role="status" className="text-sm text-ink">
        {done !== null ? interpolate(m.exportDone, { count: done }) : ''}
      </p>
      {error !== null ? <ErrorState error={error} title={m.exportFailed} /> : null}
    </Dialog>
  )
}
