import { Fragment } from 'react'
import { interpolate, useMessages } from '../i18n/index.js'
import { cx } from './cx.js'
import { Icon } from './icon.js'
import { uiMessages } from './messages.js'

export interface Step {
  id: string
  label: string
  description?: string
}

export interface StepsProps {
  steps: readonly Step[]
  /** Index of the step in progress. A value equal to `steps.length` means every step is done. */
  current: number
  size?: 'sm' | 'md'
  title?: string
}

type StepState = 'done' | 'current' | 'upcoming'

function stateOf(index: number, current: number): StepState {
  if (index < current) return 'done'
  return index === current ? 'current' : 'upcoming'
}

function useProgressSentence(steps: readonly Step[], current: number, title?: string): string {
  const messages = useMessages(uiMessages)
  const heading = title ?? messages.stepsTitle
  const now = steps[current]
  if (!now) return interpolate(messages.stepsDone, { title: heading })
  const next = steps[current + 1]
  if (!next) return interpolate(messages.stepsNow, { title: heading, current: now.label })
  return interpolate(messages.stepsNext, { title: heading, current: now.label, next: next.label })
}

const SMALL_DOT: Record<StepState, string> = {
  done: 'bg-accent',
  current: 'bg-accent ring-[3px] ring-accent-soft',
  upcoming: 'bg-raised ring-1 ring-line-strong ring-inset',
}

function SmallSteps({ steps, current, title }: Omit<StepsProps, 'size'>) {
  const sentence = useProgressSentence(steps, current, title)
  return (
    <div role="img" aria-label={sentence} className="inline-flex items-center gap-2 text-[13px] leading-5">
      {steps.map((step, index) => {
        const state = stateOf(index, current)
        return (
          <Fragment key={step.id}>
            {index > 0 ? <span aria-hidden="true" className="h-px w-7 bg-line-strong" /> : null}
            <span aria-hidden="true" className="inline-flex items-center gap-1.5">
              <span className={cx('size-2.5 rounded-full', SMALL_DOT[state])} />
              <span className={state === 'current' ? 'font-semibold text-ink' : 'text-muted'}>
                {step.label}
              </span>
            </span>
          </Fragment>
        )
      })}
    </div>
  )
}

const MEDIUM_MARK: Record<StepState, string> = {
  done: 'bg-accent text-on-accent',
  current: 'bg-accent text-on-accent ring-[3px] ring-accent-soft',
  upcoming: 'bg-raised text-muted ring-1 ring-line-strong ring-inset',
}

function MediumSteps({ steps, current }: Omit<StepsProps, 'size' | 'title'>) {
  const messages = useMessages(uiMessages)
  return (
    <ol className="flex flex-col">
      {steps.map((step, index) => {
        const state = stateOf(index, current)
        const last = index === steps.length - 1
        return (
          <li
            key={step.id}
            aria-current={state === 'current' ? 'step' : undefined}
            data-step={state}
            className="flex gap-3"
          >
            <div className="flex flex-col items-center">
              <span
                className={cx(
                  'inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold',
                  MEDIUM_MARK[state],
                )}
              >
                {state === 'done' ? <Icon name="check" size={14} /> : index + 1}
              </span>
              {last ? null : (
                <span
                  aria-hidden="true"
                  className={cx('my-1 w-0.5 flex-1', index < current ? 'bg-accent' : 'bg-line')}
                />
              )}
            </div>
            <div className={cx('min-w-0 pt-1', last ? '' : 'pb-4')}>
              <p
                className={cx(
                  'text-sm leading-5',
                  state === 'upcoming' ? 'text-muted' : 'font-semibold text-ink',
                )}
              >
                {step.label}
                {state === 'done' ? <span className="sr-only"> ({messages.stepDone})</span> : null}
              </p>
              {step.description ? (
                <p className="mt-0.5 text-[13px] leading-5 text-muted">{step.description}</p>
              ) : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

export function Steps({ size = 'sm', ...props }: StepsProps) {
  return size === 'md' ? <MediumSteps {...props} /> : <SmallSteps {...props} />
}

const ART_DOTS = [
  { x: 46, y: 104 },
  { x: 116, y: 76 },
  { x: 188, y: 48 },
] as const

const ART_PIECES = ['M12 104H46', 'M46 104H80V76H116', 'M116 76H152V48H188', 'M188 48H224V24H258'] as const

const DOT_DELAY = ['ay-steps-dot-1', 'ay-steps-dot-2', 'ay-steps-dot-3', 'ay-steps-dot-3'] as const

export interface StepsArtProps {
  /** How many of the three dots and the final check are filled, counted from zero (0 fills only the first dot). */
  reached: 0 | 1 | 2 | 3
  label?: string
  animate?: boolean
  className?: string
}

export function StepsArt({ reached, label, animate = false, className }: StepsArtProps) {
  const labelled = label !== undefined
  return (
    <svg
      viewBox="0 0 320 120"
      role={labelled ? 'img' : undefined}
      aria-label={labelled ? label : undefined}
      aria-hidden={labelled ? undefined : 'true'}
      focusable="false"
      fill="none"
      strokeWidth={3}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx('h-30 w-80 max-w-full', className)}
    >
      {ART_PIECES.map((d, index) =>
        index <= reached ? (
          <path key={d} d={d} pathLength={1} className={cx('stroke-accent', animate && 'ay-steps-draw')} />
        ) : (
          <path key={d} d={d} className="stroke-line-strong [stroke-dasharray:1_7]" />
        ),
      )}
      {ART_DOTS.map((dot, index) => (
        <circle
          key={dot.x}
          cx={dot.x}
          cy={dot.y}
          r={6}
          className={cx(
            index <= reached ? 'fill-accent stroke-accent' : 'fill-raised stroke-line-strong',
            animate && 'ay-steps-dot',
            animate && DOT_DELAY[index],
          )}
        />
      ))}
      <g className={cx(animate && 'ay-steps-dot', animate && DOT_DELAY[3])}>
        <circle
          cx={272}
          cy={24}
          r={14}
          className={reached >= 3 ? 'fill-accent stroke-accent' : 'fill-raised stroke-line-strong'}
        />
        <path d="M265 24.5l5 5 9-10" className={reached >= 3 ? 'stroke-on-accent' : 'stroke-line-strong'} />
      </g>
    </svg>
  )
}
