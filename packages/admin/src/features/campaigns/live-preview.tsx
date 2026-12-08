import {
  renderPreviewDocument,
  requiredVariables,
  sanitizeContent,
  type Content,
  type ContentPolicy,
  type ProfileProperties,
  type Removal,
} from '@ayumi-cx/core'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Icon, Tabs, TextField, cx } from '../../ui/index.js'
import { campaignMessages } from './messages.js'

export const PREVIEW_DEBOUNCE_MS = 150
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor'])

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value)
    }, delayMs)
    return () => {
      clearTimeout(timer)
    }
  }, [value, delayMs])
  return settled
}

export function removalsOf(content: Content, policy: ContentPolicy): Removal[] {
  try {
    const sanitized = sanitizeContent({ html: content.html, css: content.css }, policy)
    return [...sanitized.removed.html, ...sanitized.removed.css]
  } catch {
    return []
  }
}

interface PreviewResult {
  document: string
  removed: Removal[]
}

export function buildPreview(
  content: Content,
  sample: ReadonlyMap<string, string>,
  policy: ContentPolicy,
): PreviewResult | null {
  const profile: ProfileProperties = Object.create(null) as ProfileProperties
  for (const [key, value] of sample) {
    if (!FORBIDDEN_KEYS.has(key) && value !== '') profile[key] = value
  }
  try {
    const sanitized = sanitizeContent({ html: content.html, css: content.css }, policy)
    return {
      document: renderPreviewDocument(content, profile, policy),
      removed: [...sanitized.removed.html, ...sanitized.removed.css],
    }
  } catch {
    return null
  }
}

const VARIABLE_PATTERN = /\{\{\s{0,16}profile\.([A-Za-z_][A-Za-z0-9_]{0,63})/g
const MAX_SAMPLE_FIELDS = 25

export function variablesOf(html: string): string[] {
  const found = new Set<string>()
  try {
    for (const key of requiredVariables(html)) found.add(key)
  } catch {
    return []
  }
  for (const match of html.matchAll(VARIABLE_PATTERN)) {
    const key = match[1]
    if (key !== undefined && !FORBIDDEN_KEYS.has(key)) found.add(key)
  }
  return [...found].sort().slice(0, MAX_SAMPLE_FIELDS)
}

export type PreviewWidth = 'desktop' | 'mobile'

export interface LivePreviewProps {
  name: string
  content: Content
  policy: ContentPolicy
  titled?: boolean
  initialWidth?: PreviewWidth
  headerAction?: ReactNode
  footerAction?: ReactNode
}

const STAGE =
  'rounded-xl bg-subtle bg-[radial-gradient(var(--color-line-strong)_1px,transparent_1px)] bg-[length:14px_14px] p-4'

const DESKTOP_SIZE =
  'h-[200px] w-[320px] min-[768px]:h-[240px] min-[768px]:w-[384px] min-[1280px]:h-[208px] min-[1280px]:w-[333px] min-[1440px]:h-[256px] min-[1440px]:w-[410px]'
const DESKTOP_SCALE =
  'scale-[0.25] min-[768px]:scale-[0.3] min-[1280px]:scale-[0.26] min-[1440px]:scale-[0.32]'

interface PreviewFrameProps {
  title: string
  document: string
  className: string
}

// The new document loads in a hidden second frame and takes over once it has
// loaded, so the previous document stays on screen until then.
export function PreviewFrame({ title, document, className }: PreviewFrameProps) {
  const [front, setFront] = useState<{ slot: 'a' | 'b'; document: string }>({ slot: 'a', document })
  const incoming = document !== front.document
  const backSlot = front.slot === 'a' ? 'b' : 'a'
  return (
    <div className="relative size-full">
      <iframe
        key={front.slot}
        title={title}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={front.document}
        className={className}
      />
      {incoming ? (
        <iframe
          key={backSlot}
          title=""
          aria-hidden="true"
          tabIndex={-1}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={document}
          className={cx(className, 'invisible absolute top-0 left-0')}
          onLoad={() => {
            setFront({ slot: backSlot, document })
          }}
        />
      ) : null}
    </div>
  )
}

export function LivePreview({
  name,
  content,
  policy,
  titled = true,
  initialWidth = 'desktop',
  headerAction,
  footerAction,
}: LivePreviewProps) {
  const m = useMessages(campaignMessages)
  const [width, setWidth] = useState<PreviewWidth>(initialWidth)
  const settled = useDebouncedValue(content, PREVIEW_DEBOUNCE_MS)
  const [sample, setSample] = useState<ReadonlyMap<string, string>>(() => new Map())
  const variables = useMemo(() => variablesOf(settled.html), [settled.html])
  const preview = useMemo(() => buildPreview(settled, sample, policy), [settled, sample, policy])
  const pending = settled !== content

  function frame(widthLabel: string, className: string) {
    if (!preview) return <p className="text-sm text-danger">{m.previewFailed}</p>
    return (
      <PreviewFrame
        title={interpolate(m.previewFrame, { name, width: widthLabel })}
        document={preview.document}
        className={className}
      />
    )
  }

  const desktop = (
    <div className={cx(STAGE, 'flex justify-center')}>
      <div className="overflow-hidden rounded-lg border border-line-strong bg-raised">
        <div aria-hidden="true" className="flex h-4 items-center gap-1 border-b border-line bg-subtle px-2">
          <span className="size-1.5 rounded-full bg-line-strong" />
          <span className="size-1.5 rounded-full bg-line-strong" />
          <span className="size-1.5 rounded-full bg-line-strong" />
        </div>
        <div className={cx('overflow-hidden', DESKTOP_SIZE)}>
          {frame(m.previewDesktop, cx('h-[800px] w-[1280px] origin-top-left bg-surface', DESKTOP_SCALE))}
        </div>
      </div>
    </div>
  )

  const mobile = (
    <div className={cx(STAGE, 'flex justify-center')}>
      <div className="h-[608px] w-[300px] max-w-full overflow-hidden rounded-[38px] border-[10px] border-[#1c1b18] bg-surface">
        {frame(m.previewMobile, 'size-full bg-surface')}
      </div>
    </div>
  )

  return (
    <section className="flex flex-col gap-3" aria-label={interpolate(m.previewRegion, { name })}>
      {titled ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">{m.previewColumn}</h2>
          {headerAction}
        </div>
      ) : null}
      <Tabs
        label={m.previewWidths}
        variant="segmented"
        selected={width}
        onSelect={(id) => {
          setWidth(id === 'mobile' ? 'mobile' : 'desktop')
        }}
        tabs={[
          { id: 'desktop', label: m.previewDesktop, content: desktop },
          { id: 'mobile', label: m.previewMobile, content: mobile },
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted">
        <p role="status" className="flex items-center gap-1.5">
          <Icon name="check" size={14} />
          {pending ? m.previewPending : m.previewLive}
        </p>
        {footerAction}
      </div>
      {variables.length > 0 ? (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-semibold text-ink">{m.sampleValues}</legend>
          {variables.map((key) => (
            <TextField
              key={key}
              label={interpolate(m.sampleValueFor, { key })}
              value={sample.get(key) ?? ''}
              maxLength={256}
              onChange={(event) => {
                const value = event.target.value
                setSample((current) => new Map(current).set(key, value))
              }}
            />
          ))}
        </fieldset>
      ) : null}
    </section>
  )
}
