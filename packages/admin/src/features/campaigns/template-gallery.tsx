import type { ContentPolicy, Layout } from '@ayumi-cx/core'
import { useMemo, useState } from 'react'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, ConfirmDialog, Dialog, cx } from '../../ui/index.js'
import { buildPreview } from './live-preview.js'
import { campaignMessages } from './messages.js'
import { STARTER_TEMPLATES, starterContent, type StarterTemplate } from './templates.js'

interface Sample {
  template: StarterTemplate
  layout: Layout
  document: string | null
}

function useSamples(policy: ContentPolicy): Sample[] {
  const m = useMessages(campaignMessages)
  return useMemo(
    () =>
      STARTER_TEMPLATES.map((template) => {
        const content = starterContent(template, m)
        return {
          template,
          layout: content.layout,
          document: buildPreview(content, new Map(), policy)?.document ?? null,
        }
      }),
    [m, policy],
  )
}

function SampleFrame({
  document,
  title,
  className,
  frameClassName,
  lazy,
}: {
  document: string | null
  title: string
  className: string
  frameClassName: string
  lazy: boolean
}) {
  return (
    <div className={cx('overflow-hidden rounded-lg border border-line-strong bg-surface', className)}>
      {document === null ? null : (
        <iframe
          title={title}
          sandbox=""
          referrerPolicy="no-referrer"
          loading={lazy ? 'lazy' : undefined}
          tabIndex={-1}
          srcDoc={document}
          className={cx('origin-top-left bg-surface', frameClassName)}
        />
      )}
    </div>
  )
}

export interface TemplateGalleryProps {
  name: string
  hasContent: boolean
  policy: ContentPolicy
  onApply: (template: StarterTemplate) => void
  onClose: () => void
  onStartBlank?: () => void
}

export function TemplateGallery({
  name,
  hasContent,
  policy,
  onApply,
  onClose,
  onStartBlank,
}: TemplateGalleryProps) {
  const m = useMessages(campaignMessages)
  const samples = useSamples(policy)
  const [chosen, setChosen] = useState<StarterTemplate>(STARTER_TEMPLATES[0])
  const [confirming, setConfirming] = useState(false)
  const current = samples.find((sample) => sample.template === chosen) ?? samples[0]

  function use() {
    if (hasContent) setConfirming(true)
    else onApply(chosen)
  }

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        size="lg"
        title={m.galleryTitle}
        description={m.galleryDescription}
        footer={
          <>
            {onStartBlank ? <Button onClick={onStartBlank}>{m.galleryStartBlank}</Button> : null}
            <Button variant="primary" onClick={use}>
              {m.galleryUse}
            </Button>
          </>
        }
      >
        <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_340px]">
          <div
            role="group"
            aria-label={m.galleryList}
            className="grid grid-cols-[repeat(auto-fill,156px)] justify-between gap-x-3 gap-y-4 max-md:justify-center md:max-h-[480px] md:overflow-y-auto md:p-1"
          >
            {samples.map((sample) => {
              const label = m[`starter_${sample.template}`]
              const selected = sample.template === chosen
              return (
                <div
                  key={sample.template}
                  className={cx(
                    'relative flex flex-col gap-1.5 rounded-xl p-1.5',
                    selected ? 'bg-raised ring-2 ring-accent' : 'ring-1 ring-line',
                  )}
                >
                  <div aria-hidden="true" className="pointer-events-none">
                    <SampleFrame
                      document={sample.document}
                      title={interpolate(m.gallerySample, { name: label })}
                      className="h-[200px] w-[144px]"
                      frameClassName="h-[500px] w-[360px] scale-[0.4]"
                      lazy
                    />
                  </div>
                  <p className="px-1 text-[13px] leading-5 font-semibold text-ink">{label}</p>
                  <p className="px-1 pb-1 text-xs leading-4 text-muted">
                    {m[`starterUse_${sample.template}`]}
                  </p>
                  <button
                    type="button"
                    aria-pressed={selected}
                    aria-label={label}
                    onClick={() => {
                      setChosen(sample.template)
                    }}
                    className="absolute inset-0 cursor-pointer rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  />
                </div>
              )
            })}
          </div>
          {current ? (
            <section aria-live="polite" className="flex flex-col gap-3 self-start md:sticky md:top-0">
              <div className="flex justify-center rounded-xl bg-subtle p-3">
                <SampleFrame
                  document={current.document}
                  title={interpolate(m.gallerySample, { name: m[`starter_${current.template}`] })}
                  className="h-[390px] w-[254px] rounded-2xl"
                  frameClassName="h-[600px] w-[390px] scale-[0.65]"
                  lazy={false}
                />
              </div>
              <div>
                <h3 className="text-[15px] leading-6 font-semibold text-ink">
                  {m[`starter_${current.template}`]}
                </h3>
                <p className="text-[13px] text-muted">{m[`starterUse_${current.template}`]}</p>
                <p className="mt-1 text-xs text-muted">
                  {interpolate(m.galleryPosition, { position: m[`position_${current.layout.position}`] })}
                  {' ・ '}
                  {current.layout.backdrop ? m.galleryModal : m.galleryInline}
                </p>
              </div>
              {hasContent ? (
                <p className="text-xs text-muted">{interpolate(m.templateReplaceBody, { name })}</p>
              ) : null}
            </section>
          ) : null}
        </div>
      </Dialog>
      <ConfirmDialog
        open={confirming}
        title={m.templateReplaceTitle}
        consequence={interpolate(m.templateReplaceBody, { name })}
        confirmLabel={m.templateReplace}
        onConfirm={() => {
          onApply(chosen)
          setConfirming(false)
        }}
        onCancel={() => {
          setConfirming(false)
        }}
      />
    </>
  )
}
