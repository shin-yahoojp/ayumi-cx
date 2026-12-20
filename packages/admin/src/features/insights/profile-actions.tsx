import {
  profileEraseRequestSchema,
  profileEraseResponseSchema,
  profileExportPageSchema,
  profileExportRequestSchema,
} from '@ayumi-cx/core'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { isAbortError, isApiError, useApiClient } from '../../api/index.js'
import { usePermissions } from '../../app/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import { Button, Card, ConfirmDialog, Menu, Notice, describeError, uiMessages } from '../../ui/index.js'
import { EXPORT_STATUS_QUERY_KEY, readExportStatus } from '../operations/export-status.js'
import { saveTextFile } from './download.js'
import { insightMessages, type InsightText } from './messages.js'
import {
  ERASURE_START,
  collectExport,
  runErasure,
  type ErasureProgress,
  type ExportProgress,
} from './profile-tasks.js'

const EXPORT_FILE = 'ayumi-profile-export.json'

type ExportState =
  | { status: 'idle' }
  | { status: 'running'; progress: ExportProgress }
  | { status: 'done'; progress: ExportProgress }
  | { status: 'failed'; error: unknown }

type EraseState =
  | { status: 'idle' }
  | { status: 'running'; progress: ErasureProgress }
  | { status: 'failed'; progress: ErasureProgress; error: unknown }

function useAbortOnUnmount() {
  const controllers = useRef(new Set<AbortController>())
  useEffect(() => {
    const active = controllers.current
    return () => {
      for (const controller of active) controller.abort()
      active.clear()
    }
  }, [])
  return () => {
    const controller = new AbortController()
    controllers.current.add(controller)
    return {
      signal: controller.signal,
      release: () => controllers.current.delete(controller),
    }
  }
}

function errorText(error: unknown, messages: InsightText, ui: Parameters<typeof describeError>[1]): string {
  if (isApiError(error, 'validation_failed')) return messages.profileHandleExpired
  return describeError(error, ui)
}

function ExportAction({ handle }: { handle: string }) {
  const messages = useMessages(insightMessages)
  const ui = useMessages(uiMessages)
  const format = useFormatters()
  const client = useApiClient()
  const track = useAbortOnUnmount()
  const [confirming, setConfirming] = useState(false)
  const [state, setState] = useState<ExportState>({ status: 'idle' })

  const start = async () => {
    const { signal, release } = track()
    setState({ status: 'running', progress: { pages: 0, events: 0 } })
    try {
      const document = await collectExport(
        (cursor, pageSignal) =>
          client.post(
            '/profiles/export',
            { handle, ...(cursor ? { cursor } : {}) },
            profileExportPageSchema,
            { bodySchema: profileExportRequestSchema, ...(pageSignal ? { signal: pageSignal } : {}) },
          ),
        {
          signal,
          now: () => new Date(),
          onProgress: (progress) => setState({ status: 'running', progress }),
        },
      )
      saveTextFile(EXPORT_FILE, JSON.stringify(document, null, 2), 'application/json')
      setState({ status: 'done', progress: { pages: 0, events: document.events.length } })
    } catch (error) {
      if (isAbortError(error) || signal.aborted) return
      setState({ status: 'failed', error })
    } finally {
      release()
    }
  }

  return (
    <>
      <Button
        className="order-1"
        loading={state.status === 'running'}
        disabled={state.status === 'running'}
        onClick={() => setConfirming(true)}
      >
        {messages.profileExport}
      </Button>
      <div className="order-2 flex w-full flex-col gap-2">
        <p className="text-xs text-muted">{messages.profileExportHint}</p>
        <div role="status" className="text-sm text-ink">
          {state.status === 'running'
            ? interpolate(messages.profileExportProgress, {
                pages: format.number(state.progress.pages),
                events: format.number(state.progress.events),
              })
            : state.status === 'done'
              ? interpolate(messages.profileExportDone, { events: format.number(state.progress.events) })
              : ''}
        </div>
        {state.status === 'failed' ? (
          <Notice tone="danger" urgent title={messages.profileExportFailed}>
            {errorText(state.error, messages, ui)}
          </Notice>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirming}
        title={messages.profileExportTitle}
        consequence={
          <span className="flex flex-col gap-2">
            <span>{messages.profileExportConsequence}</span>
            <span>{messages.profileExportHandling}</span>
          </span>
        }
        confirmLabel={messages.profileExportConfirm}
        tone="primary"
        confirmWord={messages.profileExportWord}
        onConfirm={() => {
          setConfirming(false)
          void start()
        }}
        onCancel={() => setConfirming(false)}
      />
    </>
  )
}

function useExportRetentionDays(enabled: boolean): number | 'loading' | 'unknown' | null {
  const client = useApiClient()
  const { can } = usePermissions()
  const readable = can('settings:read')
  const query = useQuery({
    queryKey: EXPORT_STATUS_QUERY_KEY,
    queryFn: ({ signal }) => readExportStatus(client, signal),
    enabled: enabled && readable,
  })
  if (!readable) return 'unknown'
  if (query.data === undefined) return query.isError ? 'unknown' : 'loading'
  if (!query.data.configured) return null
  return query.data.retentionDays ?? 'unknown'
}

function EraseAction({ handle, onErased }: { handle: string; onErased: (erased: number) => void }) {
  const messages = useMessages(insightMessages)
  const ui = useMessages(uiMessages)
  const format = useFormatters()
  const client = useApiClient()
  const track = useAbortOnUnmount()
  const [confirming, setConfirming] = useState(false)
  const [state, setState] = useState<EraseState>({ status: 'idle' })
  const exportDays = useExportRetentionDays(confirming)

  const run = async (from: ErasureProgress) => {
    const { signal, release } = track()
    let latest = from
    setState({ status: 'running', progress: from })
    try {
      const result = await runErasure(
        (cursor, pageSignal) =>
          client.post(
            '/profiles/erase',
            { handle, ...(cursor ? { cursor } : {}) },
            profileEraseResponseSchema,
            { bodySchema: profileEraseRequestSchema, ...(pageSignal ? { signal: pageSignal } : {}) },
          ),
        from,
        {
          signal,
          onProgress: (progress) => {
            latest = progress
            setState({ status: 'running', progress })
          },
        },
      )
      onErased(result.erased)
    } catch (error) {
      if (isAbortError(error) || signal.aborted) return
      setState({ status: 'failed', progress: latest, error })
    } finally {
      release()
    }
  }

  const running = state.status === 'running'
  return (
    <>
      <span className="order-1">
        <Menu
          label={messages.profileMoreActions}
          items={[
            {
              id: 'erase',
              label: messages.profileErase,
              danger: true,
              disabled: running || state.status === 'failed',
              onSelect: () => setConfirming(true),
            },
          ]}
        />
      </span>
      <div className="order-2 flex w-full flex-col gap-2">
        <div role="status" className="text-sm text-ink">
          {running
            ? interpolate(messages.profileEraseProgress, {
                pages: format.number(state.progress.pages),
                erased: format.number(state.progress.erased),
              })
            : ''}
        </div>
        {state.status === 'failed' ? (
          <Notice
            tone="danger"
            urgent
            title={messages.profileEraseFailed}
            actions={
              isApiError(state.error, 'validation_failed') ? null : (
                <Button size="sm" variant="danger" onClick={() => void run(state.progress)}>
                  {messages.profileEraseResume}
                </Button>
              )
            }
          >
            <p>{errorText(state.error, messages, ui)}</p>
            <p className="mt-1">
              {interpolate(messages.profileEraseStopped, {
                pages: format.number(state.progress.pages),
                erased: format.number(state.progress.erased),
              })}
            </p>
          </Notice>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirming}
        title={messages.profileEraseTitle}
        consequence={
          <span className="flex flex-col gap-2">
            <span>{messages.profileEraseConsequence}</span>
            <span>{messages.profileEraseKept}</span>
            <span>{messages.profileEraseBackups}</span>
            {exportDays === null || exportDays === 'loading' ? null : exportDays === 'unknown' ? (
              <span>{messages.profileEraseExportUnknown}</span>
            ) : (
              <span>{interpolate(messages.profileEraseExported, { days: format.number(exportDays) })}</span>
            )}
          </span>
        }
        confirmLabel={messages.profileEraseConfirm}
        confirmWord={messages.profileEraseWord}
        onConfirm={() => {
          setConfirming(false)
          void run(ERASURE_START)
        }}
        onCancel={() => setConfirming(false)}
      />
    </>
  )
}

export function ProfileActions({ handle, onErased }: { handle: string; onErased: (erased: number) => void }) {
  const messages = useMessages(insightMessages)
  const { can } = usePermissions()
  const canExport = can('profile:export')
  const canErase = can('profile:erase')
  if (!canExport && !canErase) return null
  return (
    <Card title={messages.profileRequests}>
      <p className="mb-3 text-sm text-muted">{messages.profileRequestsBody}</p>
      <div className="flex flex-wrap items-center gap-2">
        {canExport ? <ExportAction handle={handle} /> : null}
        {canErase ? <EraseAction handle={handle} onErased={onErased} /> : null}
      </div>
    </Card>
  )
}
