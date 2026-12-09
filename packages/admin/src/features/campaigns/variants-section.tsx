import {
  MAX_RAW_CSS_UNITS,
  MAX_RAW_HTML_UNITS,
  MAX_VARIANTS,
  positionSchema,
  type ContentPolicy,
  type Layout,
  type Position,
  type VariantInput,
} from '@ayumi-cx/core'
import { Suspense, useMemo, useRef, useState } from 'react'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import {
  Button,
  Checkbox,
  Field,
  Icon,
  SelectField,
  Segmented,
  Tabs,
  TextField,
  TextInput,
  cx,
} from '../../ui/index.js'
import { ImagePicker } from '../images/index.js'
import { CodeEditor, type CodeEditorHandle } from './code-editor.js'
import type { DraftUpdater, VariantSectionProps } from './editor-context.js'
import type { CampaignText, IssueMap } from './issues.js'
import { FactList } from './controls.js'
import { PREVIEW_DEBOUNCE_MS, removalsOf, useDebouncedValue } from './live-preview.js'
import { campaignMessages } from './messages.js'
import { RemovalStatus } from './removal-report.js'
import {
  allocationTotal,
  basisPointsToPercentText,
  clampAllocation,
  hasFrameExit,
  holdoutOf,
  isDefaultLayout,
  maxAllocationFor,
  newVariant,
  percentToBasisPoints,
  withLayout,
} from './model.js'
import { TemplateGallery } from './template-gallery.js'
import { starterContent } from './templates.js'

const LETTERS = 'ABCDE'

const SWATCHES = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-accent', 'bg-ink'] as const
const BAR_FILLS = ['fill-chart-1', 'fill-chart-2', 'fill-chart-3', 'fill-accent', 'fill-ink'] as const

export function variantLabel(variant: VariantInput, index: number, m: CampaignText): string {
  if (variant.name.trim() !== '') return variant.name
  return interpolate(m.newVariantName, { letter: LETTERS[index] ?? '' })
}

function AllocationField({
  variants,
  index,
  m,
  error,
  onChange,
}: {
  variants: readonly VariantInput[]
  index: number
  m: CampaignText
  error: string | undefined
  onChange: (basisPoints: number) => void
}) {
  const value = variants[index]?.allocation ?? 0
  const [text, setText] = useState(() => basisPointsToPercentText(value))
  const [invalid, setInvalid] = useState(false)
  const parsed = percentToBasisPoints(text)
  const shown = parsed === value || invalid ? text : basisPointsToPercentText(value)
  const max = maxAllocationFor(variants, index)
  return (
    <Field
      label={<span className="sr-only">{m.allocation}</span>}
      hint={interpolate(m.allocationHint, { max: basisPointsToPercentText(max) })}
      error={invalid ? m.allocationInvalid : error}
      className="w-14 [&>p[id$=-hint]]:sr-only"
    >
      {(control) => (
        <TextInput
          {...control}
          inputMode="decimal"
          value={shown}
          className="text-right"
          onChange={(event) => {
            const next = event.target.value
            const basisPoints = percentToBasisPoints(next)
            setInvalid(basisPoints === null)
            if (basisPoints === null) {
              setText(next)
              return
            }
            const clamped = clampAllocation(variants, index, basisPoints)
            setText(clamped === basisPoints ? next : basisPointsToPercentText(clamped))
            onChange(clamped)
          }}
        />
      )}
    </Field>
  )
}

export function AllocationBar({ variants, label }: { variants: readonly VariantInput[]; label: string }) {
  const segments = variants.map((variant, index) => {
    const before = variants
      .slice(0, index)
      .reduce((total, earlier) => total + Math.max(earlier.allocation, 0), 0)
    const width = Math.min(Math.max(variant.allocation, 0), Math.max(10000 - before, 0)) / 100
    return {
      key: variant.id ?? `new-${index}`,
      start: before / 100,
      width,
      fill: BAR_FILLS[index % BAR_FILLS.length],
    }
  })
  return (
    <div className="overflow-hidden rounded-full">
      <svg
        viewBox="0 0 100 2"
        preserveAspectRatio="none"
        role="img"
        aria-label={label}
        className="block h-2 w-full"
      >
        <rect x="0" y="0" width="100" height="2" className="fill-line" />
        {segments.map((segment) => (
          <rect
            key={segment.key}
            x={segment.start}
            y="0"
            width={segment.width}
            height="2"
            className={segment.fill}
          />
        ))}
      </svg>
    </div>
  )
}

function AllocationBox({
  variants,
  readOnly,
  issues,
  m,
  onChange,
}: {
  variants: readonly VariantInput[]
  readOnly: boolean
  issues: IssueMap
  m: CampaignText
  onChange: (index: number, basisPoints: number) => void
}) {
  const format = useFormatters()
  const total = Math.min(allocationTotal(variants), 10000)
  const holdout = holdoutOf(variants)
  const percent = (basisPoints: number) => format.percent(basisPoints / 10000, 2)
  const problem = issues.get('definition.variants')
  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-line bg-raised p-4">
      <AllocationBar variants={variants} label={m.allocationBarLabel} />
      <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
        {variants.map((variant, index) => {
          const name = variantLabel(variant, index, m)
          return (
            <div
              key={variant.id ?? `new-${index}`}
              role="group"
              aria-label={name}
              className="flex items-center gap-2 text-[13px] text-ink"
            >
              <span
                aria-hidden="true"
                className={cx('size-2.5 rounded-sm', SWATCHES[index % SWATCHES.length])}
              />
              <span className="max-w-32 truncate">{name}</span>
              {readOnly ? (
                <span className="font-semibold">{percent(variant.allocation)}</span>
              ) : (
                <>
                  <AllocationField
                    variants={variants}
                    index={index}
                    m={m}
                    error={issues.get(`definition.variants.${index}.allocation`)}
                    onChange={(basisPoints) => {
                      onChange(index, basisPoints)
                    }}
                  />
                  <span aria-hidden="true" className="text-muted">
                    %
                  </span>
                </>
              )}
            </div>
          )
        })}
        <div className="flex items-center gap-2 text-[13px] text-ink">
          <span aria-hidden="true" className="size-2.5 rounded-sm bg-line-strong" />
          <span>{m.holdoutLabel}</span>
          <span className="font-semibold">{percent(holdout)}</span>
        </div>
        <p
          role="status"
          aria-live="polite"
          className={cx('ml-auto text-[13px]', problem ? 'font-semibold text-danger' : 'text-muted')}
        >
          {interpolate(m.allocationTotals, { total: percent(total), rest: percent(holdout) })}
        </p>
      </div>
      <p className="text-xs text-muted">{m.holdoutExplained}</p>
      {problem ? <p className="text-xs font-semibold text-danger">{problem}</p> : null}
    </div>
  )
}

function LayoutFields({
  layout,
  path,
  issues,
  readOnly,
  m,
  onChange,
}: {
  layout: Layout
  path: string
  issues: IssueMap
  readOnly: boolean
  m: CampaignText
  onChange: (layout: Layout) => void
}) {
  const lastExit = layout.backdrop && layout.closeButton !== layout.dismissOnBackdrop
  const exitError = hasFrameExit(layout) ? issues.get(`${path}.closeButton`) : m.issueModalExit
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-sm font-semibold text-ink">{m.layoutTitle}</legend>
      <SelectField<Position>
        label={m.position}
        value={layout.position}
        disabled={readOnly}
        options={positionSchema.options.map((position) => ({
          value: position,
          label: m[`position_${position}`],
        }))}
        onValueChange={(position) => {
          onChange(withLayout(layout, { position }))
        }}
      />
      <Checkbox
        label={m.backdrop}
        checked={layout.backdrop}
        disabled={readOnly}
        onChange={(backdrop) => {
          onChange(
            withLayout(
              layout,
              backdrop
                ? { backdrop, closeButton: layout.closeButton || !layout.dismissOnBackdrop }
                : { backdrop },
            ),
          )
        }}
      />
      {layout.backdrop ? (
        <Checkbox
          label={m.dismissOnBackdrop}
          checked={layout.dismissOnBackdrop}
          disabled={readOnly || (lastExit && layout.dismissOnBackdrop)}
          hint={lastExit && layout.dismissOnBackdrop ? m.modalExitHint : undefined}
          onChange={(dismissOnBackdrop) => {
            onChange(withLayout(layout, { dismissOnBackdrop }))
          }}
        />
      ) : null}
      <Checkbox
        label={m.closeButton}
        checked={layout.closeButton}
        disabled={readOnly || (lastExit && layout.closeButton)}
        hint={lastExit && layout.closeButton ? m.modalExitHint : undefined}
        onChange={(closeButton) => {
          onChange(withLayout(layout, { closeButton }))
        }}
      />
      {exitError ? <p className="text-xs font-semibold text-danger">{exitError}</p> : null}
    </fieldset>
  )
}

function TemplateRow({
  hasContent,
  m,
  onOpen,
}: {
  hasContent: boolean
  m: CampaignText
  onOpen: () => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-line px-3 py-2">
      <span className="text-muted">
        <Icon name="grid" size={16} />
      </span>
      <p className="min-w-0 flex-1 text-[13px] text-muted">{m.galleryRowHint}</p>
      <Button size="sm" onClick={onOpen}>
        {hasContent ? m.galleryOpenFilled : m.galleryOpenEmpty}
      </Button>
    </div>
  )
}

function ImageRow({ m, onOpen }: { m: CampaignText; onOpen: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-line px-3 py-2">
      <span className="text-muted">
        <Icon name="image" size={16} />
      </span>
      <p className="min-w-0 flex-1 text-[13px] text-muted">{m.imageRowHint}</p>
      <Button size="sm" onClick={onOpen}>
        {m.imageInsert}
      </Button>
    </div>
  )
}

type CodePane = 'html' | 'css' | 'layout'

function VariantFacts({ variant, m }: { variant: VariantInput; m: CampaignText }) {
  const layout = variant.content.layout
  return (
    <FactList
      facts={[
        [m.variantName, variant.name],
        [m.variantEnabled, variant.enabled ? m.valueYes : m.valueNo],
        [m.position, m[`position_${layout.position}`]],
        [m.backdrop, layout.backdrop ? m.valueYes : m.valueNo],
        [m.closeButton, layout.closeButton ? m.valueYes : m.valueNo],
        [m.accessibleLabel, variant.content.label ?? m.valueNone],
      ]}
    />
  )
}

function VariantEditor({
  variants,
  index,
  update,
  issues,
  readOnly,
  policy,
  m,
}: {
  variants: readonly VariantInput[]
  index: number
  update: DraftUpdater
  issues: IssueMap
  readOnly: boolean
  policy: ContentPolicy
  m: CampaignText
}) {
  const variant = variants[index]
  const [pane, setPane] = useState<CodePane>('html')
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const htmlEditor = useRef<CodeEditorHandle>(null)
  const settled = useDebouncedValue(variant?.content, PREVIEW_DEBOUNCE_MS)
  const removed = useMemo(() => (settled ? removalsOf(settled, policy) : []), [settled, policy])
  if (!variant) return null
  const path = `definition.variants.${index}`
  const displayName = variantLabel(variant, index, m)
  const hasContent =
    variant.content.html.trim() !== '' ||
    variant.content.css.trim() !== '' ||
    !isDefaultLayout(variant.content.layout)

  function change(mutate: (target: VariantInput) => void) {
    update((draft) => {
      const target = draft.definition.variants[index]
      if (target) mutate(target)
    })
  }

  return (
    <article aria-label={displayName} className="flex flex-col gap-4">
      {readOnly ? (
        <VariantFacts variant={variant} m={m} />
      ) : (
        <>
          {variants.length <= 1 ? null : (
            <div className="flex justify-end">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  update((draft) => {
                    draft.definition.variants.splice(index, 1)
                  })
                }}
              >
                {interpolate(m.removeVariant, { name: displayName })}
              </Button>
            </div>
          )}
          <div className="grid items-end gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
            <TextField
              label={m.variantName}
              value={variant.name}
              maxLength={60}
              required
              error={issues.get(`${path}.name`)}
              onChange={(event) => {
                const name = event.target.value
                change((target) => {
                  target.name = name
                })
              }}
            />
            <div className="pb-2">
              <Checkbox
                label={m.variantEnabled}
                checked={variant.enabled}
                onChange={(enabled) => {
                  change((target) => {
                    target.enabled = enabled
                  })
                }}
              />
            </div>
          </div>
          <TemplateRow
            hasContent={hasContent}
            m={m}
            onOpen={() => {
              setGalleryOpen(true)
            }}
          />
          {galleryOpen ? (
            <TemplateGallery
              name={displayName}
              hasContent={hasContent}
              policy={policy}
              onClose={() => {
                setGalleryOpen(false)
              }}
              onApply={(template) => {
                const content = starterContent(template, m)
                change((target) => {
                  target.content.html = content.html
                  target.content.css = content.css
                  target.content.layout = content.layout
                })
                setGalleryOpen(false)
              }}
            />
          ) : null}
          <ImageRow
            m={m}
            onOpen={() => {
              setPane('html')
              setPickerOpen(true)
            }}
          />
          {pickerOpen ? (
            <Suspense fallback={null}>
              <ImagePicker
                onInsert={(snippet) => htmlEditor.current?.insertAtCursor(snippet) ?? false}
                onClose={() => {
                  setPickerOpen(false)
                }}
              />
            </Suspense>
          ) : null}
        </>
      )}
      <div className="overflow-hidden rounded-[10px] border border-line-strong bg-surface">
        <div className="flex items-center gap-2 border-b border-line bg-raised px-3 py-2">
          <Segmented<CodePane>
            label={m.codeSwitch}
            value={pane}
            options={[
              { value: 'html', label: m.codeTab_html },
              { value: 'css', label: m.codeTab_css },
              ...(readOnly ? [] : [{ value: 'layout' as const, label: m.codeTab_layout }]),
            ]}
            onChange={setPane}
          />
        </div>
        <div hidden={pane !== 'html'}>
          <CodeEditor
            bare
            handle={htmlEditor}
            label={interpolate(m.htmlEditor, { name: displayName })}
            language="html"
            hint={m.htmlHint}
            value={variant.content.html}
            maxLength={MAX_RAW_HTML_UNITS}
            readOnly={readOnly}
            error={issues.get(`${path}.content.html`)}
            onChange={(html) => {
              change((target) => {
                target.content.html = html
              })
            }}
          />
        </div>
        <div hidden={pane !== 'css'}>
          <CodeEditor
            bare
            label={interpolate(m.cssEditor, { name: displayName })}
            language="css"
            value={variant.content.css}
            maxLength={MAX_RAW_CSS_UNITS}
            readOnly={readOnly}
            error={issues.get(`${path}.content.css`)}
            onChange={(css) => {
              change((target) => {
                target.content.css = css
              })
            }}
          />
        </div>
        {readOnly ? null : (
          <div hidden={pane !== 'layout'} className="flex min-h-60 flex-col gap-4 p-4">
            <LayoutFields
              layout={variant.content.layout}
              path={`${path}.content.layout`}
              issues={issues}
              readOnly={readOnly}
              m={m}
              onChange={(layout) => {
                change((target) => {
                  target.content.layout = layout
                })
              }}
            />
            <TextField
              label={m.accessibleLabel}
              hint={m.accessibleLabelHint}
              value={variant.content.label ?? ''}
              maxLength={120}
              error={issues.get(`${path}.content.label`)}
              onChange={(event) => {
                const label = event.target.value
                change((target) => {
                  if (label === '') delete target.content.label
                  else target.content.label = label
                })
              }}
            />
          </div>
        )}
        <RemovalStatus removed={removed} />
      </div>
    </article>
  )
}

export function VariantsSection({
  draft,
  update,
  issues,
  readOnly,
  policy,
  selected,
  onSelect,
}: VariantSectionProps) {
  const m = useMessages(campaignMessages)
  const variants = draft.definition.variants
  const active = Math.min(selected, variants.length - 1)

  return (
    <div className="flex flex-col gap-4">
      <AllocationBox
        variants={variants}
        readOnly={readOnly}
        issues={issues}
        m={m}
        onChange={(index, allocation) => {
          update((next) => {
            const target = next.definition.variants[index]
            if (target) target.allocation = allocation
          })
        }}
      />
      <Tabs
        label={m.variantTabs}
        selected={variants[active]?.id ?? `new-${active}`}
        onSelect={(id) => {
          const position = variants.findIndex((variant, index) => (variant.id ?? `new-${index}`) === id)
          if (position >= 0) onSelect(position)
        }}
        trailing={
          readOnly ? null : (
            <Button
              variant="ghost"
              size="sm"
              disabled={variants.length >= MAX_VARIANTS}
              onClick={() => {
                update((next) => {
                  const letter = LETTERS[next.definition.variants.length] ?? ''
                  next.definition.variants.push(
                    newVariant(
                      interpolate(m.newVariantName, { letter }),
                      holdoutOf(next.definition.variants),
                    ),
                  )
                })
                onSelect(variants.length)
              }}
            >
              <Icon name="plus" size={14} />
              {m.addVariant}
            </Button>
          )
        }
        tabs={variants.map((variant, index) => ({
          id: variant.id ?? `new-${index}`,
          label: (
            <>
              <span
                aria-hidden="true"
                className="inline-flex size-4 items-center justify-center rounded-sm bg-accent-soft text-[11px] font-semibold text-accent-strong"
              >
                {LETTERS[index] ?? ''}
              </span>
              {variantLabel(variant, index, m)}
            </>
          ),
          content: (
            <VariantEditor
              key={variant.id ?? `new-${index}`}
              variants={variants}
              index={index}
              update={update}
              issues={issues}
              readOnly={readOnly}
              policy={policy}
              m={m}
            />
          ),
        }))}
      />
      {readOnly ? null : variants.length >= MAX_VARIANTS ? (
        <p className="text-xs text-muted">{interpolate(m.variantsLimit, { max: MAX_VARIANTS })}</p>
      ) : null}
    </div>
  )
}
